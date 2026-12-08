import 'server-only';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import ZKLib from 'node-zklib';
import { connectAndAuthenticateZKDevice, describeZKError } from '@/lib/zk-comm-auth';
import { resolvePowerShellExe, resolveScriptPath } from '@/lib/zkemkeeper-bridge';
import { withDeviceLock } from './device-lock';
import type { DeviceInfo, DeviceLog, DeviceProtocol, DeviceTemplate, DeviceUser, InspectResult } from './types';

// ZK protocol commands (same values node-zklib / pyzk / the official SDK use).
const CMD_DB_RRQ = 7;
const CMD_OPTIONS_RRQ = 11;
const CMD_GET_FREE_SIZES = 50;
const CMD_GET_TIME = 201;
const CMD_GET_VERSION = 1100;

// pack('<bhii', 1, command, fct, ext)
const readRequest = (command: number, fct: number) => {
  const b = Buffer.alloc(11);
  b.writeInt8(1, 0);
  b.writeInt16LE(command, 1);
  b.writeInt32LE(fct, 3);
  b.writeInt32LE(0, 7);
  return b;
};
const REQ_USERS = readRequest(9, 5);
const REQ_ATTLOG = readRequest(13, 0);
const REQ_FINGER_TEMPLATES = readRequest(CMD_DB_RRQ, 2);

interface ZkLowLevel {
  freeData(): Promise<Buffer>;
  readWithBuffer(req: Buffer): Promise<{ data: Buffer; err: unknown }>;
}

interface ZkInstance {
  connectionType: 'tcp' | 'udp' | null;
  zklibTcp: ZkLowLevel & { createSocket(): Promise<void>; connect(): Promise<void> };
  zklibUdp: ZkLowLevel & { createSocket(): Promise<void>; connect(): Promise<void> };
  createSocket(): Promise<void>;
  executeCmd(command: number, data?: string | Buffer): Promise<Buffer>;
  disconnect(): Promise<void>;
}

const VERIFY_MODES: Record<number, string> = {
  0: 'Password', 1: 'Fingerprint', 2: 'Card', 3: 'Password', 4: 'Card', 5: 'Fingerprint/Card',
  6: 'Fingerprint/Password', 7: 'Card/Password', 8: 'Card+Fingerprint', 9: 'Fingerprint+Password',
  10: 'Card+Password', 11: 'Card+Fingerprint+Password', 15: 'Face', 16: 'Face+Fingerprint',
  17: 'Face+Password', 18: 'Face+Card', 25: 'Palm',
};
const PUNCH_TYPES: Record<number, string> = {
  0: 'Check-In', 1: 'Check-Out', 2: 'Break-Out', 3: 'Break-In', 4: 'OT-In', 5: 'OT-Out',
};

export const verifyLabel = (v: number | null | undefined) => (v === null || v === undefined ? null : VERIFY_MODES[v] ?? `Mode ${v}`);
export const punchLabel = (p: number | null | undefined) => (p === null || p === undefined || p === 255 ? null : PUNCH_TYPES[p] ?? `State ${p}`);

const pad = (n: number, l = 2) => String(n).padStart(l, '0');

// ZK packed timestamp → "YYYY-MM-DD HH:mm:ss" (device local time, no TZ conversion)
function decodeZkTime(t: number): string {
  const second = t % 60; t = Math.floor(t / 60);
  const minute = t % 60; t = Math.floor(t / 60);
  const hour = t % 24; t = Math.floor(t / 24);
  const day = (t % 31) + 1; t = Math.floor(t / 31);
  const month = (t % 12) + 1; t = Math.floor(t / 12);
  const year = t + 2000;
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

const cstr = (b: Buffer, start: number, end: number) => b.subarray(start, end).toString('utf8').split('\0')[0].trim();

// ZK protocol privilege byte: bit 0 = disabled, rest = role
function zkPrivilege(p: number): { label: string; enabled: boolean } {
  const role = p & 0xfe;
  const label = role >= 14 ? 'Super Admin' : role >= 6 ? 'Admin' : role >= 2 ? 'Enroller' : 'User';
  return { label, enabled: (p & 1) === 0 };
}

function decodeUsers(data: Buffer, expectedCount: number | null): DeviceUser[] {
  if (!Buffer.isBuffer(data) || data.length < 4) return [];
  const body = data.subarray(4);
  const size = expectedCount && body.length / expectedCount === 28 ? 28 : 72;
  const users: DeviceUser[] = [];
  for (let off = 0; off + size <= body.length; off += size) {
    const b = body.subarray(off, off + size);
    if (size === 28) {
      const priv = zkPrivilege(b[2]);
      const card = b.readUInt32LE(16);
      users.push({
        uid: b.readUInt16LE(0), userId: String(b.readUInt32LE(24)), name: cstr(b, 8, 16),
        cardNo: card ? String(card) : null, hasPassword: cstr(b, 3, 8).length > 0,
        hasFingerprint: null, fingerprintCount: null, hasFace: null, privilege: priv.label, enabled: priv.enabled,
      });
    } else {
      const priv = zkPrivilege(b[2]);
      const card = b.readUInt32LE(35);
      users.push({
        uid: b.readUInt16LE(0), userId: cstr(b, 48, 72), name: cstr(b, 11, 35),
        cardNo: card ? String(card) : null, hasPassword: cstr(b, 3, 11).length > 0,
        hasFingerprint: null, fingerprintCount: null, hasFace: null, privilege: priv.label, enabled: priv.enabled,
      });
    }
  }
  return users;
}

function decodeLogs(data: Buffer, expectedCount: number | null, uidToUserId: Map<number, string>): DeviceLog[] {
  if (!Buffer.isBuffer(data) || data.length < 4) return [];
  const body = data.subarray(4);
  let size = 40;
  if (expectedCount && expectedCount > 0 && body.length > 0) {
    const ratio = Math.round(body.length / expectedCount);
    if (ratio === 8 || ratio === 16 || ratio === 40) size = ratio;
  } else if (body.length % 8 === 0 && body.length % 40 !== 0) {
    size = 8;
  } else if (body.length % 16 === 0 && body.length % 40 !== 0) {
    size = 16;
  }
  const logs: DeviceLog[] = [];
  for (let off = 0; off + size <= body.length; off += size) {
    const b = body.subarray(off, off + size);
    let userId: string;
    let time: number;
    let verify: number;
    let punch: number;
    if (size === 8) {
      const uid = b.readUInt16LE(0);
      userId = uidToUserId.get(uid) ?? String(uid);
      verify = b[2]; time = b.readUInt32LE(3); punch = b[7];
    } else if (size === 16) {
      userId = String(b.readUInt32LE(0)); time = b.readUInt32LE(4); verify = b[8]; punch = b[9];
    } else {
      userId = cstr(b, 2, 26) || (uidToUserId.get(b.readUInt16LE(0)) ?? ''); verify = b[26]; time = b.readUInt32LE(27); punch = b[31];
    }
    logs.push({ userId, time: decodeZkTime(time), verify: verifyLabel(verify), punch: punchLabel(punch), raw: b.toString('hex') });
  }
  return logs;
}

// Fingerprint template table: [size H][uid H][fid b][valid b][template...]
function decodeFingerprintOwners(data: Buffer): Map<number, number> {
  const owners = new Map<number, number>();
  if (!Buffer.isBuffer(data) || data.length < 4) return owners;
  let body = data.subarray(4);
  while (body.length >= 6) {
    const size = body.readUInt16LE(0);
    if (size < 6 || size > body.length) break;
    const uid = body.readUInt16LE(2);
    owners.set(uid, (owners.get(uid) ?? 0) + 1);
    body = body.subarray(size);
  }
  return owners;
}

function decodeFingerprintTemplates(data: Buffer, uidToUserId: Map<number, string>): DeviceTemplate[] {
  const templates: DeviceTemplate[] = [];
  if (!Buffer.isBuffer(data) || data.length < 4) return templates;
  let body = data.subarray(4);
  while (body.length >= 6) {
    const size = body.readUInt16LE(0);
    if (size < 6 || size > 2048 || size > body.length) break;
    const uid = body.readUInt16LE(2);
    const fid = body[4];
    const valid = body[5] === 1;
    const rawData = body.subarray(6, size);
    const userId = uidToUserId.get(uid) ?? String(uid);
    templates.push({
      uid,
      userId,
      fingerIndex: fid,
      templateData: rawData.toString('base64'),
      templateLength: rawData.length,
      valid,
    });
    body = body.subarray(size);
  }
  return templates;
}

const payload = (reply: Buffer) => reply.subarray(8);

async function execCmdFast(zk: ZkInstance, cmd: number, data: string | Buffer = '', timeoutMs = 2500): Promise<Buffer> {
  return Promise.race([
    zk.executeCmd(cmd, data),
    new Promise<Buffer>((_, reject) => setTimeout(() => reject(new Error('CMD_TIMEOUT')), timeoutMs)),
  ]);
}

async function readOption(zk: ZkInstance, key: string, timeoutMs = 2000): Promise<string | null> {
  try {
    const reply = await execCmdFast(zk, CMD_OPTIONS_RRQ, `${key}\0`, timeoutMs);
    const text = payload(reply).toString('utf8').split('\0')[0];
    const idx = text.indexOf('=');
    const value = idx >= 0 ? text.slice(idx + 1).trim() : '';
    return value || null;
  } catch {
    return null;
  }
}

async function readRecentAttLogs(zk: ZkInstance, maxRecords = 800, timeoutMs = 8000, totalCapacityLogs: number | null = null): Promise<Buffer | null> {
  if (zk.connectionType !== 'tcp' || !zk.zklibTcp) return null;
  const tcp: any = zk.zklibTcp;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const zklibUtils = require('node-zklib/utils');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { COMMANDS, REQUEST_DATA } = require('node-zklib/constants');

    tcp.replyId++;
    const reqBuf = zklibUtils.createTCPHeader(
      COMMANDS.CMD_DATA_WRRQ,
      tcp.sessionId,
      tcp.replyId,
      REQUEST_DATA.GET_ATTENDANCE_LOGS
    );
    const reply = await tcp.requestData(reqBuf);
    const header = zklibUtils.decodeTCPHeader(reply.subarray(0, 16));
    if (header.commandId !== COMMANDS.CMD_ACK_OK && header.commandId !== COMMANDS.CMD_PREPARE_DATA) {
      return null;
    }
    const size = reply.subarray(16).readUIntLE(1, 4);
    if (size <= 4) return Buffer.alloc(4);

    const dataPayloadTotal = size - 4;
    const candidateSize = (totalCapacityLogs && dataPayloadTotal > 0)
      ? Math.round(dataPayloadTotal / totalCapacityLogs)
      : (dataPayloadTotal % 40 === 0 ? 40 : dataPayloadTotal % 8 === 0 ? 8 : 40);
    const RECORD_SIZE = (candidateSize === 8 || candidateSize === 16 || candidateSize === 40) ? candidateSize : 40;
    const totalRecords = Math.floor(dataPayloadTotal / RECORD_SIZE);
    const fetchCount = Math.min(totalRecords, maxRecords);
    const bytesToFetch = fetchCount * RECORD_SIZE;
    const reqStart = 4 + (dataPayloadTotal - bytesToFetch);

    return await new Promise<Buffer>((resolve, reject) => {
      let totalBuffer = Buffer.from([]);
      let realTotalBuffer = Buffer.from([]);
      const timer = setTimeout(() => {
        tcp.socket?.removeListener('data', handleData);
        reject(new Error('TIMEOUT reading inspect chunk'));
      }, timeoutMs);

      const handleData = (data: Buffer) => {
        if (zklibUtils.checkNotEventTCP(data)) return;
        totalBuffer = Buffer.concat([totalBuffer, data]);
        const packetLength = totalBuffer.readUIntLE(4, 2);
        if (totalBuffer.length >= 8 + packetLength) {
          realTotalBuffer = Buffer.concat([realTotalBuffer, totalBuffer.subarray(16, 8 + packetLength)]);
          totalBuffer = totalBuffer.subarray(8 + packetLength);
          if (realTotalBuffer.length >= bytesToFetch + 8) {
            clearTimeout(timer);
            tcp.socket?.removeListener('data', handleData);
            const chunkPayload = realTotalBuffer.subarray(8);
            const hdr = Buffer.alloc(4);
            hdr.writeUInt32LE(fetchCount, 0);
            resolve(Buffer.concat([hdr, chunkPayload]));
          }
        }
      };

      tcp.socket?.on('data', handleData);
      tcp.sendChunkRequest(reqStart, bytesToFetch);
    });
  } catch (err) {
    console.warn('[ZK Inspector] Fast tail log read failed, falling back to full read:', err);
    return null;
  } finally {
    await tcp.freeData().catch(() => undefined);
  }
}

async function readBuffer(zk: ZkInstance, req: Buffer, timeoutMs = 12000, maxAttempts = 1): Promise<Buffer | null> {
  const low = zk.connectionType === 'udp' ? zk.zklibUdp : zk.zklibTcp;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await low.freeData().catch(() => undefined);
      const res = await Promise.race([
        low.readWithBuffer(req),
        new Promise<{ data: Buffer; err: unknown }>((_, reject) =>
          setTimeout(() => reject(new Error('READ_BUFFER_TIMEOUT')), timeoutMs)
        ),
      ]);
      await low.freeData().catch(() => undefined);
      if (res?.data && res.data.length > 4) return res.data;
      if (res?.data && !res.err) return res.data;
    } catch {
      /* continue or fail fast */
    }
  }
  return null;
}

function emptyInfo(ip: string, port: number, protocol: DeviceProtocol, transport: DeviceInfo['transport']): DeviceInfo {
  return {
    ip, port, protocol, transport, mac: null, manufacturer: null, model: null, deviceName: null,
    serialNumber: null, firmware: null, platform: null, fpAlgorithm: null, deviceTime: null, authenticated: false,
    capacity: { users: null, userCapacity: null, fingerprints: null, fingerprintCapacity: null, faces: null, faceCapacity: null, cards: null, logs: null, logCapacity: null },
  };
}

function guessManufacturer(name: string | null, platform: string | null): string {
  const s = `${name ?? ''} ${platform ?? ''}`.toLowerCase();
  if (s.includes('essl')) return 'eSSL';
  if (s.includes('realtime')) return 'Realtime';
  if (s.includes('identix')) return 'Identix';
  return 'ZKTeco (ZK protocol)';
}

async function openZk(ip: string, port: number, commKey: number, protocol: DeviceProtocol, timeoutMs: number): Promise<ZkInstance> {
  const inport = 40000 + Math.floor(Math.random() * 20000);
  const zk = new ZKLib(ip, port, timeoutMs, inport) as unknown as ZkInstance;
  try {
    if (protocol === 'zk-udp') {
      await zk.zklibUdp.createSocket();
      await zk.zklibUdp.connect();
      zk.connectionType = 'udp';
    } else if (commKey) {
      const diag = await connectAndAuthenticateZKDevice(zk, commKey);
      if (diag.authOk === false) throw new Error('AUTH_FAILED: device rejected the comm key');
    } else {
      await zk.createSocket();
    }
    return zk;
  } catch (err) {
    // A half-open session blocks the device for every later connection attempt.
    await zk.disconnect().catch(() => undefined);
    throw err;
  }
}

const NOT_RESPONDING = 'Device accepted the connection but is not answering commands (busy with another session, or wrong comm key)';

async function inspectViaZk(ip: string, port: number, commKey: number, protocol: DeviceProtocol, timeoutMs: number, infoOnly: boolean, fullLogs = false): Promise<InspectResult> {
  const started = Date.now();
  const warnings: string[] = [];
  const zk = await openZk(ip, port, commKey, protocol, timeoutMs);
  try {
    const info = emptyInfo(ip, port, protocol, zk.connectionType === 'udp' ? 'udp' : 'tcp');
    info.authenticated = true;

    const [deviceName, serial, platform, mac, fpAlg] = [
      await readOption(zk, '~DeviceName'), await readOption(zk, '~SerialNumber'), await readOption(zk, '~Platform'),
      await readOption(zk, 'MAC'), await readOption(zk, '~ZKFPVersion'),
    ];
    info.deviceName = deviceName;
    info.model = deviceName;
    info.serialNumber = serial;
    info.platform = platform;
    info.mac = mac ? mac.toUpperCase() : null;
    info.fpAlgorithm = fpAlg;
    info.manufacturer = guessManufacturer(deviceName, platform);

    try {
      info.firmware = payload(await execCmdFast(zk, CMD_GET_VERSION, '', 2000)).toString('utf8').split('\0')[0].trim() || null;
    } catch { warnings.push('Firmware version not reported'); }

    try {
      const t = payload(await execCmdFast(zk, CMD_GET_TIME, '', 2000));
      if (t.length >= 4) info.deviceTime = decodeZkTime(t.readUInt32LE(0));
    } catch { warnings.push('Device time not reported'); }

    try {
      const p = payload(await execCmdFast(zk, CMD_GET_FREE_SIZES, '', 2000));
      const int = (i: number) => (p.length >= (i + 1) * 4 ? p.readInt32LE(i * 4) : null);
      info.capacity = {
        users: int(4), fingerprints: int(6), logs: int(8), cards: int(12),
        fingerprintCapacity: int(14), userCapacity: int(15), logCapacity: int(16),
        faces: p.length >= 84 ? p.readInt32LE(80) : null, faceCapacity: p.length >= 92 ? p.readInt32LE(88) : null,
      };
    } catch { warnings.push('Capacity information not reported'); }

    if (!info.serialNumber && !info.firmware && info.capacity.users === null) throw new Error(NOT_RESPONDING);
    if (infoOnly) return { device: info, users: [], logs: [], warnings, durationMs: Date.now() - started };

    const userBuf = await readBuffer(zk, REQ_USERS, 6000, 1);
    const users = userBuf ? decodeUsers(userBuf, info.capacity.users) : [];
    if (!userBuf) warnings.push('Could not read user table');

    const uidMap = new Map(users.map((u) => [u.uid, u.userId]));

    // Fingerprint templates: older firmware (like X2008 / Ver 6.60) does not support bulk template dump over TCP.
    // Skip if 0 enrolled fingerprints, or abort quickly (max 1500ms, 1 attempt) to prevent blocking the inspect UI.
    const hasFp = (info.capacity.fingerprints ?? 0) > 0;
    const fpBuf = hasFp ? await readBuffer(zk, REQ_FINGER_TEMPLATES, 1500, 1) : null;
    let templates: DeviceTemplate[] = [];
    if (fpBuf) {
      const owners = decodeFingerprintOwners(fpBuf);
      users.forEach((u) => {
        const c = owners.get(u.uid) ?? 0;
        u.fingerprintCount = c;
        u.hasFingerprint = c > 0;
      });
      templates = decodeFingerprintTemplates(fpBuf, uidMap);
    } else {
      warnings.push('Fingerprint template table not available — fingerprint status unknown');
    }
    // Per-user face data is not exposed by the ZK TCP protocol; device-level face count is in capacity.

    const maxLogs = fullLogs ? (info.capacity.logs || 100000) : 800;
    const logTimeout = fullLogs ? Math.max(timeoutMs - (Date.now() - started), 45000) : 8000;
    let logBuf: Buffer | null = await readRecentAttLogs(zk, maxLogs, logTimeout, info.capacity.logs);
    if (!logBuf) {
      const fallbackTimeout = Math.max(
        fullLogs ? 45000 : 35000,
        Math.min(60000, ((info.capacity.logs || 1000) / 1000) * 4000)
      );
      logBuf = await readBuffer(zk, REQ_ATTLOG, fallbackTimeout, 1);
    }
    const logs = logBuf ? decodeLogs(logBuf, info.capacity.logs, uidMap) : [];
    if (!logBuf) warnings.push('Could not read attendance log table');
    if (!userBuf && !logBuf) throw new Error(`${NOT_RESPONDING} — user and log tables could not be read`);

    return { device: info, users, logs, templates, warnings, durationMs: Date.now() - started };
  } finally {
    await zk.disconnect().catch(() => undefined);
  }
}

interface SdkUser { userId: string; name: string; hasPassword: boolean; privilege: number; enabled: boolean; cardNo: string; fingerprints: number; hasFace: boolean }
interface SdkLog { userId: string; time: string; verify: number; punch: number; workCode: number }
interface SdkResult {
  success: boolean;
  message: string;
  device?: Record<string, string | number>;
  users?: SdkUser[];
  logs?: SdkLog[];
}

const SDK_PRIVILEGES = ['User', 'Enroller', 'Admin', 'Super Admin'];

function runSdkScript(ip: string, port: number, commKey: number, timeoutMs: number, infoOnly: boolean): Promise<SdkResult> {
  return new Promise((resolve, reject) => {
    const scriptPath = resolveScriptPath('inspect-device.ps1');
    if (!fs.existsSync(scriptPath)) return reject(new Error(`SDK inspect script not found at ${scriptPath}`));
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Ip', ip, '-Port', String(port), '-CommKey', String(commKey || 0), ...(infoOnly ? ['-InfoOnly'] : [])];
    const sdkDir = path.join(path.dirname(scriptPath), 'sdk');
    const child = spawn(resolvePowerShellExe(), args, {
      windowsHide: true,
      ...(fs.existsSync(sdkDir) ? { cwd: sdkDir } : {}),
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`SDK timed out after ${timeoutMs}ms`)); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', () => {
      clearTimeout(timer);
      const line = stdout.split('\n').map((l) => l.trim()).filter(Boolean).pop() || '';
      try { resolve(JSON.parse(line)); } catch { reject(new Error(`SDK output unreadable: ${stderr.slice(0, 300) || stdout.slice(0, 300)}`)); }
    });
  });
}

async function inspectViaSdk(ip: string, port: number, commKey: number, timeoutMs: number, infoOnly: boolean): Promise<InspectResult> {
  const started = Date.now();
  const res = await runSdkScript(ip, port, commKey, timeoutMs, infoOnly);
  if (!res.success) throw new Error(res.message || 'SDK connection failed');
  const d = res.device ?? {};
  const num = (k: string) => (d[k] === undefined ? null : Number(d[k]));
  const str = (k: string) => (d[k] ? String(d[k]) : null);
  const info = emptyInfo(ip, port, 'zk-sdk', 'sdk');
  info.authenticated = true;
  info.serialNumber = str('serialNumber');
  info.firmware = str('firmware');
  info.model = str('model');
  info.deviceName = str('model');
  info.platform = str('platform');
  info.mac = str('mac')?.toUpperCase() ?? null;
  info.deviceTime = str('deviceTime');
  info.manufacturer = guessManufacturer(info.model, info.platform);
  info.capacity = {
    users: num('s2'), fingerprints: num('s3'), logs: num('s6'), fingerprintCapacity: num('s7'),
    userCapacity: num('s8'), logCapacity: num('s9'), faces: num('s21'), faceCapacity: num('s22'), cards: null,
  };
  const users: DeviceUser[] = (res.users ?? []).map((u, i) => ({
    uid: i + 1, userId: String(u.userId ?? ''), name: String(u.name ?? '').trim(),
    cardNo: u.cardNo && u.cardNo !== '0' ? String(u.cardNo) : null, hasPassword: !!u.hasPassword,
    hasFingerprint: Number(u.fingerprints) > 0, fingerprintCount: Number(u.fingerprints) || 0, hasFace: !!u.hasFace,
    privilege: SDK_PRIVILEGES[Number(u.privilege)] ?? `Level ${u.privilege}`, enabled: !!u.enabled,
  }));
  const logs: DeviceLog[] = (res.logs ?? []).map((l) => ({
    userId: String(l.userId ?? ''), time: String(l.time ?? ''), verify: verifyLabel(l.verify), punch: punchLabel(l.punch),
    raw: `verify=${l.verify};inout=${l.punch};workcode=${l.workCode}`,
  }));
  return { device: info, users, logs, warnings: [], durationMs: Date.now() - started };
}

export interface InspectOptions {
  ip: string;
  port: number;
  commKey?: number;
  protocol?: DeviceProtocol;
  timeoutMs?: number;
  infoOnly?: boolean;
  fullLogs?: boolean;
}

/**
 * Read-only inspection of a ZK-protocol device. Never clears or writes data.
 * auto: ZK TCP (UDP when TCP is refused) → zkemkeeper SDK fallback.
 */
export function inspectDevice(opts: InspectOptions): Promise<InspectResult> {
  return withDeviceLock(`${opts.ip}:${opts.port}`, () => inspectUnlocked(opts));
}

async function inspectUnlocked(opts: InspectOptions): Promise<InspectResult> {
  const { ip, port, commKey = 0, protocol = 'auto', timeoutMs = 10000, infoOnly = false, fullLogs = false } = opts;
  if (protocol === 'zk-sdk') return inspectViaSdk(ip, port, commKey, Math.max(timeoutMs, 30000) * (infoOnly ? 1 : 6), infoOnly);
  try {
    return await inspectViaZk(ip, port, commKey, protocol, timeoutMs, infoOnly, fullLogs);
  } catch (err) {
    const message = describeZKError(err);
    if (protocol !== 'auto') throw new Error(message);
    try {
      const res = await inspectViaSdk(ip, port, commKey, Math.max(timeoutMs, 30000) * (infoOnly ? 1 : 6), infoOnly);
      res.warnings.unshift(`ZK TCP/UDP failed (${message}); data read via zkemkeeper SDK`);
      return res;
    } catch (sdkErr) {
      throw new Error(`${message} | SDK fallback: ${describeZKError(sdkErr)}`);
    }
  }
}
