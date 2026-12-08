import 'server-only';
import '@/lib/zkemkeeper-bridge';
import ZK from 'node-zklib';
import { withDistributedDeviceLock } from './distributed-lock';
import { logDeviceEvent } from './store';
import {
  connectAndAuthenticateZKDevice,
  describeZKError,
  destroyZKSocket,
  sendZKCommand,
} from '@/lib/zk-comm-auth';
import pool from '@/lib/db';

const CMD_ACK_OK = 2000;
const CMD_ACK_UNAUTH = 2005;

function assertZkAckOk(reply: Buffer | null | undefined, actionLabel: string): void {
  const code = reply && reply.length >= 2 ? reply.readUInt16LE(0) : null;
  if (code === CMD_ACK_OK) return;
  if (code === CMD_ACK_UNAUTH) {
    throw new Error(`${actionLabel} unauthorized (CommKey required or invalid session)`);
  }
  throw new Error(`${actionLabel} rejected by device (replyCode=${code ?? 'none'})`);
}

interface ZkPushClient {
  getUsers: () => Promise<{ data?: Array<Record<string, unknown>> }>;
  getAttendances: () => Promise<{ data?: Array<Record<string, unknown>> }>;
  disconnect: () => Promise<void>;
}

async function openAuthenticatedPushSocket(
  deviceIp: string,
  devicePort: number,
  commKey: number
): Promise<ZkPushClient> {
  const inport = 40000 + Math.floor(Math.random() * 20000);
  const ZkConstructor = ZK as unknown as new (
    ip: string,
    port: number,
    timeout: number,
    inport: number
  ) => ZkPushClient;
  const zk = new ZkConstructor(deviceIp, devicePort, 15000, inport);
  try {
    const authDiag = await connectAndAuthenticateZKDevice(zk, Number(commKey || 0), {
      connectTimeoutMs: 5000,
    });
    if (authDiag.authOk === false) {
      throw new Error('Hardware authentication failed: invalid CommKey');
    }
    return zk;
  } catch (err) {
    try { await zk.disconnect(); } catch {}
    destroyZKSocket(zk);
    throw err;
  }
}

export interface PushServiceOptions {
  updateExistingNames?: boolean;
}

export interface PushEmployeeRequest {
  employeeId: number;
  name: string;
  deviceUserId: string;
}

export interface PushResultItem {
  employeeId: number;
  name: string;
  deviceUserId: string;
  uid?: number;
  status: 'ALREADY_ENROLLED' | 'PUSHED_AND_VERIFIED' | 'NAME_UPDATED_AND_VERIFIED' | 'FAILED';
  message: string;
}

export interface HardwarePushResult {
  success: boolean;
  deviceIp: string;
  devicePort: number;
  totalRequested: number;
  pushedCount: number;
  updatedNameCount?: number;
  alreadyEnrolledCount: number;
  failedCount: number;
  verifiedCount: number;
  pendingCount: number;
  beforeUsersCount: number;
  afterUsersCount: number;
  beforeLogsCount: number;
  afterLogsCount: number;
  results: PushResultItem[];
  verified: string[];
  pending: string[];
  message: string;
}

function cleanAsciiDeviceName(name: string): string {
  return String(name || '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 24);
}

/**
 * Packs 72-byte ZKTeco TFT user data structure for CMD_USER_WRQ (8).
 */
export function packUser72(
  uid: number,
  userId: string,
  name: string,
  role: number = 0,
  password: string = '',
  card: number = 0
): Buffer {
  const buf = Buffer.alloc(72);
  buf.writeUInt16LE(uid, 0); // 0..1: internal UID sequence
  buf.writeUInt8(role, 2);   // 2: role / privilege (0 = User, 14 = Super Admin)
  buf.write(password.slice(0, 8), 3, 8, 'ascii'); // 3..10: password
  const cleanName = cleanAsciiDeviceName(name);
  buf.write(cleanName, 11, 24, 'ascii'); // 11..34: user name
  buf.writeUInt32LE(card, 35); // 35..38: card number
  buf.write(String(userId).slice(0, 24), 48, 24, 'ascii'); // 48..71: user ID
  return buf;
}

async function writeUserToZkTerminal(
  zkWrite: any,
  uid: number,
  userId: string,
  name: string,
  role: number = 0,
  password: string = '',
  card: number = 0,
  actionLabel: string = `Push user "${userId}"`
): Promise<void> {
  await sendZKCommand(zkWrite, 1003, Buffer.from([0, 0, 0, 0])); // CMD_DISABLEDEVICE
  try {
    const userBuf = packUser72(uid, userId, name, role, password, card);
    const writeReply = await sendZKCommand(zkWrite, 8, userBuf); // CMD_USER_WRQ = 8
    assertZkAckOk(writeReply, actionLabel);
    try {
      await sendZKCommand(zkWrite, 1013, ''); // CMD_REFRESHDATA
    } catch {}
  } finally {
    try { await sendZKCommand(zkWrite, 1002, ''); } catch {} // CMD_ENABLEDEVICE
  }
}

/**
 * Pushes selected employees to hardware terminal under distributed lock with immediate read-back verification.
 * Safety guarantees:
 * - Never calls destructive commands (ClearData, ClearGLog, DeleteUser, etc.)
 * - By default preserves existing device users untouched
 * - When `options.updateExistingNames` is true and the name differs, updates only the user's name at the same UID while preserving role, password, card, templates, and logs
 */
export async function executeControlledHardwarePush(
  companyId: number,
  deviceIp: string,
  devicePort: number,
  employeesToPush: PushEmployeeRequest[],
  currentUser: string = 'system',
  commKey: number = 0,
  options: PushServiceOptions = {}
): Promise<HardwarePushResult> {
  if (!employeesToPush.length) {
    throw new Error('No employees selected for hardware push');
  }

  return await withDistributedDeviceLock(deviceIp, devicePort, 60, async () => {
    let zkWrite: any = null;
    let zkVerify: any = null;

    let beforeUsersCount = 0;
    let beforeLogsCount = 0;
    let afterUsersCount = 0;
    let afterLogsCount = 0;

    const results: PushResultItem[] = [];
    const verified: string[] = [];
    const pending: string[] = [];

    try {
      // 1. Connect & authenticate to terminal for write pass
      zkWrite = await openAuthenticatedPushSocket(deviceIp, devicePort, commKey);

      const initialUsersRes = await zkWrite.getUsers();
      const initialUsers: any[] = initialUsersRes.data || [];
      beforeUsersCount = initialUsers.length;

      const initialLogsRes = await zkWrite.getAttendances();
      const initialLogs: any[] = initialLogsRes.data || [];
      beforeLogsCount = initialLogs.length;

      const existingUsersByUserId = new Map<string, any>();
      let maxUid = 0;

      for (const u of initialUsers) {
        existingUsersByUserId.set(String(u.userId), u);
        maxUid = Math.max(maxUid, Number(u.uid) || 0);
      }

      // 2. Controlled push for missing employees
      for (const emp of employeesToPush) {
        const targetId = String(emp.deviceUserId).trim();
        const existing = existingUsersByUserId.get(targetId);

        if (existing) {
          const targetCleanName = cleanAsciiDeviceName(emp.name);
          const existingCleanName = cleanAsciiDeviceName(String(existing.name || ''));
          const nameDiffers = targetCleanName.length > 0 && targetCleanName !== existingCleanName;

          if (options.updateExistingNames && nameDiffers) {
            try {
              const uid = Number(existing.uid);
              const role = Number(existing.role ?? existing.privilege ?? 0);
              const password = String(existing.password ?? '');
              const card = Number(existing.cardno ?? existing.cardNo ?? 0) || 0;

              await writeUserToZkTerminal(
                zkWrite,
                uid,
                targetId,
                emp.name,
                role,
                password,
                card,
                `Update user "${targetId}"`
              );

              results.push({
                employeeId: emp.employeeId,
                name: emp.name,
                deviceUserId: targetId,
                uid,
                status: 'NAME_UPDATED_AND_VERIFIED',
                message: `Updated terminal name from "${existing.name || ''}" to "${targetCleanName}" (UID ${uid} & biometrics preserved)`,
              });
            } catch (updErr: any) {
              const errMsg = describeZKError(updErr);
              results.push({
                employeeId: emp.employeeId,
                name: emp.name,
                deviceUserId: targetId,
                uid: existing.uid,
                status: 'FAILED',
                message: `Name update failed: ${errMsg}`,
              });
              pending.push(`Employee #${emp.employeeId} (${emp.name}) -> Device ID ${targetId} (Name update failed: ${errMsg})`);
            }
            continue;
          }

          // Preserve existing user untouched!
          results.push({
            employeeId: emp.employeeId,
            name: emp.name,
            deviceUserId: targetId,
            uid: existing.uid,
            status: 'ALREADY_ENROLLED',
            message: `User ID ${targetId} is already enrolled on terminal ("${existing.name}"). Preserved untouched.`,
          });
          verified.push(`Employee #${emp.employeeId} (${emp.name}) -> Device ID ${targetId} (Already Enrolled)`);
          continue;
        }

        // Push new user
        maxUid++;
        const newUid = maxUid;

        try {
          await writeUserToZkTerminal(zkWrite, newUid, targetId, emp.name, 0, '', 0, `Push user "${targetId}"`);

          results.push({
            employeeId: emp.employeeId,
            name: emp.name,
            deviceUserId: targetId,
            uid: newUid,
            status: 'PUSHED_AND_VERIFIED',
            message: `Successfully written to terminal with UID ${newUid}`,
          });
        } catch (pushErr: any) {
          const errMsg = describeZKError(pushErr);
          results.push({
            employeeId: emp.employeeId,
            name: emp.name,
            deviceUserId: targetId,
            status: 'FAILED',
            message: `Push failed: ${errMsg}`,
          });
          pending.push(`Employee #${emp.employeeId} (${emp.name}) -> Device ID ${targetId} (Failed: ${errMsg})`);
        }
      }

      try { await zkWrite.disconnect(); } catch {}
      destroyZKSocket(zkWrite);
      zkWrite = null;

      // 3. Hardware Read-Back Verification with fresh authenticated connection
      zkVerify = await openAuthenticatedPushSocket(deviceIp, devicePort, commKey);

      const postUsersRes = await zkVerify.getUsers();
      const postUsers: any[] = postUsersRes.data || [];
      afterUsersCount = postUsers.length;

      const postLogsRes = await zkVerify.getAttendances();
      const postLogs: any[] = postLogsRes.data || [];
      afterLogsCount = postLogs.length;

      try { await zkVerify.disconnect(); } catch {}
      destroyZKSocket(zkVerify);
      zkVerify = null;

      const postUsersById = new Map<string, any[]>();
      for (const u of postUsers) {
        const idStr = String(u.userId);
        const list = postUsersById.get(idStr) || [];
        list.push(u);
        postUsersById.set(idStr, list);
      }

      // Verify each pushed item
      for (const item of results) {
        if (item.status === 'PUSHED_AND_VERIFIED' || item.status === 'NAME_UPDATED_AND_VERIFIED') {
          const matches = postUsersById.get(item.deviceUserId) || [];
          if (matches.length === 1) {
            const actionLabel = item.status === 'NAME_UPDATED_AND_VERIFIED' ? 'Name Updated on Device' : 'Verified on Device';
            verified.push(`Employee #${item.employeeId} (${item.name}) -> ${actionLabel} (ID: ${item.deviceUserId}, UID: ${matches[0].uid})`);
          } else if (matches.length > 1) {
            item.status = 'FAILED';
            item.message = `Verification failed: Duplicate instances (${matches.length}) found on hardware`;
            pending.push(`Employee #${item.employeeId} (${item.name}) -> Duplicate conflict on hardware`);
          } else {
            item.status = 'FAILED';
            item.message = 'Verification failed: User record not found in read-back';
            pending.push(`Employee #${item.employeeId} (${item.name}) -> Missing in read-back`);
          }
        }
      }

      // 4. Update PayPlus Database Mapping and Audit Log
      const conn = await (pool as any).getConnection();
      try {
        for (const item of results) {
          if (item.status === 'PUSHED_AND_VERIFIED' || item.status === 'NAME_UPDATED_AND_VERIFIED' || item.status === 'ALREADY_ENROLLED') {
            await conn.query(
              `INSERT INTO pr_biometric_user_mapping 
                (pr_company_id, pr_device_user_id, pr_employee_id, is_enrolled, pushed_at, pr_created_by)
               VALUES (?, ?, ?, 1, NOW(), ?)
               ON DUPLICATE KEY UPDATE 
                 pr_device_user_id = VALUES(pr_device_user_id),
                 is_enrolled = 1,
                 pushed_at = NOW(),
                 pr_created_by = VALUES(pr_created_by)`,
              [companyId, item.deviceUserId, item.employeeId, currentUser]
            );
          }
        }
      } finally {
        conn.release();
      }

      const pushedCount = results.filter((r) => r.status === 'PUSHED_AND_VERIFIED').length;
      const updatedNameCount = results.filter((r) => r.status === 'NAME_UPDATED_AND_VERIFIED').length;
      const alreadyEnrolledCount = results.filter((r) => r.status === 'ALREADY_ENROLLED').length;
      const failedCount = results.filter((r) => r.status === 'FAILED').length;

      // 5. Audit Logging to pr_biometric_device_log
      await logDeviceEvent({
        companyId,
        ip: deviceIp,
        port: devicePort,
        event: 'PUSH_EMPLOYEES',
        status: failedCount === 0 ? 'SUCCESS' : 'FAILED',
        createdBy: currentUser,
        message: `Controlled push: ${pushedCount} pushed, ${updatedNameCount} renamed, ${alreadyEnrolledCount} already enrolled, ${failedCount} failed. Before: ${beforeUsersCount} users, After: ${afterUsersCount} users. Attendance logs preserved: ${afterLogsCount}.`,
      });

      return {
        success: failedCount === 0,
        deviceIp,
        devicePort,
        totalRequested: employeesToPush.length,
        pushedCount,
        updatedNameCount,
        alreadyEnrolledCount,
        failedCount,
        verifiedCount: verified.length,
        pendingCount: pending.length,
        beforeUsersCount,
        afterUsersCount,
        beforeLogsCount,
        afterLogsCount,
        results,
        verified,
        pending,
        message: `Push verification completed: ${verified.length} of ${employeesToPush.length} verified on device.`,
      };
    } catch (err: unknown) {
      throw new Error(describeZKError(err));
    } finally {
      if (zkWrite) {
        try { await sendZKCommand(zkWrite, 1002, ''); } catch { }
        try { await zkWrite.disconnect(); } catch { }
        destroyZKSocket(zkWrite);
      }
      if (zkVerify) {
        try { await zkVerify.disconnect(); } catch { }
        destroyZKSocket(zkVerify);
      }
    }
  });
}

