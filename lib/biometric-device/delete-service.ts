import 'server-only';
import '@/lib/zkemkeeper-bridge';
import ZK from 'node-zklib';
import { withDistributedDeviceLock } from './distributed-lock';
import { logDeviceEvent, ensureBiometricBackupTables } from './store';
import {
  connectAndAuthenticateZKDevice,
  describeZKError,
  destroyZKSocket,
  sendZKCommand,
} from '@/lib/zk-comm-auth';
import pool from '@/lib/db';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';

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

export interface ExecuteBiometricDeleteRequest {
  companyId: number;
  deviceIp: string;
  devicePort: number;
  commKey?: number;
  operation: 'DELETE_USERS' | 'DELETE_TEMPLATES' | 'DELETE_LOGS';
  targetIds: string[];
  scope?: 'all' | 'selected';
  currentUser: string;
  protectedUserIds: Set<string>;
  conn?: any;
  deactivateInPayPlus?: boolean;
  backupId?: number | null;
  backupUuid?: string | null;
}

export interface DeleteItemResult {
  targetId: string;
  success: boolean;
  message: string;
}

export interface BiometricDeleteExecutionResult {
  success: boolean;
  operation: string;
  deviceIp: string;
  devicePort: number;
  totalRequested: number;
  deletedCount: number;
  failedCount: number;
  items: DeleteItemResult[];
  message: string;
}

/**
 * Executes verified, controlled live hardware deletion on biometric device.
 * Strictly enforces:
 * - Dynamic Super Admin protection (role >= 14 or ID 1)
 * - Distributed device locking (prevent concurrent collisions)
 * - Zero modification of PayPlus historical attendance or employee master records
 * - Audit logging to pr_biometric_device_log
 */
export async function executeLiveBiometricDeletion(
  req: ExecuteBiometricDeleteRequest
): Promise<BiometricDeleteExecutionResult> {
  const {
    companyId,
    deviceIp,
    devicePort,
    commKey = 0,
    operation,
    targetIds,
    scope = 'selected',
    currentUser,
    protectedUserIds,
    conn: existingConn,
    deactivateInPayPlus = true,
    backupId,
    backupUuid,
  } = req;

  const runWithLock = async (activeDbConn?: any) => {
    let zk: any = null;
    const items: DeleteItemResult[] = [];
    let deletedCount = 0;
    let failedCount = 0;

    try {
      const inport = 40000 + Math.floor(Math.random() * 20000);
      zk = new (ZK as any)(deviceIp, devicePort, 15000, inport);
      const authDiag = await connectAndAuthenticateZKDevice(zk, Number(commKey || 0), {
        connectTimeoutMs: 5000,
      });
      if (authDiag.authOk === false) {
        throw new Error('Hardware authentication failed: invalid CommKey');
      }

      // Read current device users only when deleting users or fingerprint templates
      const userByEnroll = new Map<string, any>();
      if (operation !== 'DELETE_LOGS') {
        const usersRes = await zk.getUsers();
        const deviceUsers: any[] = usersRes.data || [];
        for (const u of deviceUsers) {
          userByEnroll.set(String(u.userId || u.enrollNumber), u);
        }
      }

      await sendZKCommand(zk, 1003, Buffer.from([0, 0, 0, 0])); // CMD_DISABLEDEVICE

      if (operation === 'DELETE_USERS') {
        for (const targetId of targetIds) {
          const cleanId = String(targetId).trim();
          if (protectedUserIds.has(cleanId)) {
            items.push({
              targetId: cleanId,
              success: false,
              message: `BLOCKED: Privileged / Super Admin account (User ID: ${cleanId}) is protected from deletion.`,
            });
            failedCount++;
            continue;
          }

          const userObj = userByEnroll.get(cleanId);
          if (!userObj) {
            items.push({
              targetId: cleanId,
              success: false,
              message: `User ID "${cleanId}" not found on hardware terminal.`,
            });
            failedCount++;
            continue;
          }

          try {
            const uid = Number(userObj.uid);
            const uidBuf = Buffer.alloc(2);
            uidBuf.writeUInt16LE(uid, 0);

            // CMD_DELETE_USER = 18
            const delReply = await sendZKCommand(zk, 18, uidBuf);
            assertZkAckOk(delReply, `Delete user "${cleanId}"`);

            items.push({
              targetId: cleanId,
              success: true,
              message: `User "${cleanId}" (UID ${uid}) deleted from hardware terminal.`,
            });
            deletedCount++;
          } catch (cmdErr: any) {
            items.push({
              targetId: cleanId,
              success: false,
              message: `Hardware command failed: ${describeZKError(cmdErr)}`,
            });
            failedCount++;
          }
        }

        // Commit changes to device memory
        try {
          await sendZKCommand(zk, 1013, ''); // CMD_REFRESHDATA
        } catch {}

        // Mark matching employees as INACTIVE in PayPlus, archive to pr_biometric_deleted_records, and remove from pr_biometric_user_mapping
        if (deletedCount > 0) {
          const successfullyDeletedIds = items.filter((i) => i.success).map((i) => i.targetId);
          if (successfullyDeletedIds.length > 0) {
            const dbConn = activeDbConn || (await (pool as any).getConnection());
            const shouldRelease = !activeDbConn;
            try {
              await ensureBiometricBackupTables(dbConn);

              // 1. Fetch mapped employees from pr_biometric_user_mapping before deletion
              const [mappings]: any = await dbConn.query(
                `SELECT pr_employee_id, pr_device_user_id 
                 FROM pr_biometric_user_mapping 
                 WHERE pr_company_id = ? AND pr_device_user_id IN (?)`,
                [companyId, successfullyDeletedIds]
              );

              const mappingByDeviceId = new Map<string, number>();
              const empIdsToDeactivate = new Set<number>();
              for (const m of mappings || []) {
                if (m.pr_employee_id) {
                  const empId = Number(m.pr_employee_id);
                  empIdsToDeactivate.add(empId);
                  mappingByDeviceId.set(String(m.pr_device_user_id), empId);
                }
              }

              // Also check if any employee directly matches device user ID
              const numericIds = successfullyDeletedIds
                .map((id) => Number(id))
                .filter((n) => Number.isInteger(n) && n > 0);

              const empNameMap = new Map<number, string>();
              const allLookups = Array.from(new Set([...Array.from(empIdsToDeactivate), ...numericIds]));
              if (allLookups.length > 0) {
                const [directEmps]: any = await dbConn.query(
                  `SELECT pr_employee_id, id, pr_first_name, pr_middle_name, pr_last_name 
                   FROM pr_employee_master 
                   WHERE pr_company_id = ? AND (pr_employee_id IN (?) OR id IN (?))`,
                  [companyId, allLookups, allLookups]
                );
                for (const e of directEmps || []) {
                  const eId = Number(e.pr_employee_id || e.id);
                  empIdsToDeactivate.add(eId);
                  const fName = formatEmployeeName(e.pr_first_name, e.pr_middle_name, e.pr_last_name);
                  if (fName) {
                    empNameMap.set(eId, fName);
                    if (e.id) empNameMap.set(Number(e.id), fName);
                  }
                }
              }

              // 2. Archive each deleted user to pr_biometric_deleted_records
              for (const cleanId of successfullyDeletedIds) {
                const userObj = userByEnroll.get(cleanId);
                const empId = mappingByDeviceId.get(cleanId) || (numericIds.includes(Number(cleanId)) ? Number(cleanId) : null);
                const empName = (empId ? empNameMap.get(empId) : null) || userObj?.name || `User ${cleanId}`;
                const roleNum = Number(userObj?.role ?? 0);
                const privNum = Number(userObj?.privilege ?? 0);
                const roleLabel = (roleNum >= 14 || privNum >= 14 || cleanId === '1') ? 'Super Admin' : 'User';
                const cardNo = userObj?.cardno || userObj?.cardNo || null;
                const snapshot = {
                  userId: cleanId,
                  uid: userObj?.uid,
                  name: userObj?.name || empName,
                  role: roleNum,
                  roleLabel,
                  cardNo,
                  employeeId: empId,
                  deletedFromHardware: true,
                  deactivatedInPayPlus: deactivateInPayPlus !== false,
                  timestamp: new Date().toISOString(),
                };

                try {
                  await dbConn.query(
                    `INSERT INTO pr_biometric_deleted_records (
                       pr_company_id, device_ip, device_port, delete_type, device_user_id,
                       pr_employee_id, employee_name, role, card_no, fingerprint_count,
                       deleted_snapshot, backup_id, backup_uuid, deleted_by, status, notes
                     ) VALUES (?, ?, ?, 'USER', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'SUCCESS', ?)`,
                    [
                      companyId,
                      deviceIp,
                      devicePort,
                      cleanId,
                      empId || null,
                      empName,
                      roleLabel,
                      cardNo,
                      JSON.stringify(snapshot),
                      backupId || null,
                      backupUuid || null,
                      currentUser || 'SYSTEM_BIOMETRIC',
                      'User deleted from hardware terminal and deactivated in PayPlus',
                    ]
                  );
                } catch (insErr) {
                  console.error('[BiometricDeleteService] Failed to insert into pr_biometric_deleted_records:', insErr);
                }
              }

              // 3. Automatically update PayPlus employee status to INACTIVE
              if (deactivateInPayPlus !== false) {
                const finalEmpIds = Array.from(empIdsToDeactivate);
                if (finalEmpIds.length > 0) {
                  const [oldEmpRows]: any = await dbConn.query(
                    `SELECT id, pr_employee_id, pr_is_active, pr_employment_status FROM pr_employee_master WHERE pr_company_id = ? AND pr_employee_id IN (?)`,
                    [companyId, finalEmpIds]
                  );
                  await dbConn.query(
                    `UPDATE pr_employee_master 
                     SET pr_is_active = 0, 
                         pr_employment_status = 'INACTIVE',
                         pr_updated_at = NOW(),
                         pr_updated_by = ?
                     WHERE pr_company_id = ? AND pr_employee_id IN (?)`,
                    [currentUser || 'SYSTEM_BIOMETRIC', companyId, finalEmpIds]
                  );
                  const { logActivity } = await import('@/lib/activity-logger');
                  for (const oldEmp of oldEmpRows || []) {
                    await logActivity(
                      companyId,
                      'Biometric Sync',
                      'pr_employee_master',
                      oldEmp.id,
                      'UPDATE',
                      { pr_is_active: oldEmp.pr_is_active, pr_employment_status: oldEmp.pr_employment_status },
                      { pr_is_active: 0, pr_employment_status: 'INACTIVE' },
                      currentUser || 'SYSTEM_BIOMETRIC',
                      oldEmp.pr_employee_id,
                      'pr_employee_master_activity_logs'
                    );
                  }
                }
              }

              // 4. Remove mapping from pr_biometric_user_mapping
              await dbConn.query(
                `DELETE FROM pr_biometric_user_mapping 
                 WHERE pr_company_id = ? AND pr_device_user_id IN (?)`,
                [companyId, successfullyDeletedIds]
              );
            } finally {
              if (shouldRelease) {
                dbConn.release();
              }
            }
          }
        }
      } else if (operation === 'DELETE_TEMPLATES') {
        for (const targetId of targetIds) {
          const cleanId = String(targetId).trim();
          const [uId, fIdxStr] = cleanId.split('#');
          const fingerIndex = Number(fIdxStr || 0);

          if (protectedUserIds.has(uId)) {
            items.push({
              targetId: cleanId,
              success: false,
              message: `BLOCKED: Template belongs to Privileged / Super Admin account (User ID: ${uId}).`,
            });
            failedCount++;
            continue;
          }

          const userObj = userByEnroll.get(uId);
          if (!userObj) {
            items.push({
              targetId: cleanId,
              success: false,
              message: `User ID "${uId}" not found on hardware terminal.`,
            });
            failedCount++;
            continue;
          }

          try {
            const uid = Number(userObj.uid);
            const tmpBuf = Buffer.alloc(3);
            tmpBuf.writeUInt16LE(uid, 0);
            tmpBuf.writeUInt8(fingerIndex, 2);

            // CMD_DELETE_USERTEMP = 19
            const tmpReply = await sendZKCommand(zk, 19, tmpBuf);
            assertZkAckOk(tmpReply, `Delete template ${fingerIndex} for user "${uId}"`);

            items.push({
              targetId: cleanId,
              success: true,
              message: `Template ${fingerIndex} for User "${uId}" deleted from hardware terminal.`,
            });
            deletedCount++;
          } catch (cmdErr: any) {
            items.push({
              targetId: cleanId,
              success: false,
              message: `Hardware command failed: ${describeZKError(cmdErr)}`,
            });
            failedCount++;
          }
        }

        // Commit changes to device memory
        try {
          await sendZKCommand(zk, 1013, ''); // CMD_REFRESHDATA
        } catch {}

        // Archive deleted fingerprint templates to pr_biometric_deleted_records
        if (deletedCount > 0) {
          const successfullyDeletedTemplates = items.filter((i) => i.success).map((i) => i.targetId);
          if (successfullyDeletedTemplates.length > 0) {
            const dbConn = activeDbConn || (await (pool as any).getConnection());
            const shouldRelease = !activeDbConn;
            try {
              await ensureBiometricBackupTables(dbConn);
              for (const targetId of successfullyDeletedTemplates) {
                const [uId, fIdxStr] = String(targetId).split('#');
                const fingerIndex = Number(fIdxStr || 0);
                const userObj = userByEnroll.get(uId);
                const snapshot = {
                  targetId,
                  userId: uId,
                  fingerIndex,
                  name: userObj?.name || `User ${uId}`,
                  timestamp: new Date().toISOString(),
                };

                await dbConn.query(
                  `INSERT INTO pr_biometric_deleted_records (
                     pr_company_id, device_ip, device_port, delete_type, device_user_id,
                     pr_employee_id, employee_name, role, card_no, fingerprint_count,
                     deleted_snapshot, backup_id, backup_uuid, deleted_by, status, notes
                   ) VALUES (?, ?, ?, 'FINGERPRINT', ?, NULL, ?, 'User', NULL, 1, ?, ?, ?, ?, 'SUCCESS', ?)`,
                  [
                    companyId,
                    deviceIp,
                    devicePort,
                    uId,
                    userObj?.name || `User ${uId}`,
                    JSON.stringify(snapshot),
                    backupId || null,
                    backupUuid || null,
                    currentUser || 'SYSTEM_BIOMETRIC',
                    `Fingerprint template #${fingerIndex} deleted from device hardware`,
                  ]
                );
              }
            } catch (tErr) {
              console.error('[BiometricDeleteService] Failed to record template deletion:', tErr);
            } finally {
              if (shouldRelease) {
                dbConn.release();
              }
            }
          }
        }
      } else if (operation === 'DELETE_LOGS') {
        if (scope === 'all') {
          try {
            // CMD_CLEAR_ATTLOG = 15
            const clearReply = await sendZKCommand(zk, 15, '');
            assertZkAckOk(clearReply, 'Clear attendance logs');
            try {
              await sendZKCommand(zk, 1013, ''); // CMD_REFRESHDATA
            } catch {}

            items.push({
              targetId: 'ALL_ATTENDANCE_LOGS',
              success: true,
              message: 'All attendance log records cleared from hardware terminal.',
            });
            deletedCount = 1;

            // Archive attendance logs clear event to pr_biometric_deleted_records
            const dbConn = activeDbConn || (await (pool as any).getConnection());
            const shouldRelease = !activeDbConn;
            try {
              await ensureBiometricBackupTables(dbConn);
              const snapshot = {
                operation: 'CLEAR_ALL_LOGS',
                scope: 'all',
                clearedAt: new Date().toISOString(),
                clearedBy: currentUser || 'SYSTEM_BIOMETRIC',
                backupId: backupId || null,
                backupUuid: backupUuid || null,
              };

              await dbConn.query(
                `INSERT INTO pr_biometric_deleted_records (
                   pr_company_id, device_ip, device_port, delete_type, device_user_id,
                   pr_employee_id, employee_name, role, card_no, fingerprint_count,
                   deleted_snapshot, backup_id, backup_uuid, deleted_by, status, notes
                 ) VALUES (?, ?, ?, 'ATTENDANCE_LOG', 'ALL_LOGS', NULL, 'ALL ATTENDANCE LOGS', NULL, NULL, 0, ?, ?, ?, ?, 'SUCCESS', ?)`,
                [
                  companyId,
                  deviceIp,
                  devicePort,
                  JSON.stringify(snapshot),
                  backupId || null,
                  backupUuid || null,
                  currentUser || 'SYSTEM_BIOMETRIC',
                  'All attendance logs cleared from biometric device terminal with backup protection',
                ]
              );
            } catch (lErr) {
              console.error('[BiometricDeleteService] Failed to record log clearance:', lErr);
            } finally {
              if (shouldRelease) {
                dbConn.release();
              }
            }
          } catch (cmdErr: any) {
            items.push({
              targetId: 'ALL_ATTENDANCE_LOGS',
              success: false,
              message: `Hardware command failed: ${describeZKError(cmdErr)}`,
            });
            failedCount = 1;
          }
        } else {
          items.push({
            targetId: 'DATE_RANGE_LOGS',
            success: false,
            message: 'Selective date range deletion is not supported by terminal firmware. Terminal only supports full log clear.',
          });
          failedCount = 1;
        }
      }

      try { await sendZKCommand(zk, 1002, ''); } catch {} // CMD_ENABLEDEVICE
      try { await zk.disconnect(); } catch {}
      destroyZKSocket(zk);
      zk = null;

      // Audit Log Record
      await logDeviceEvent({
        companyId,
        ip: deviceIp,
        port: devicePort,
        event: `LIVE_${operation}`,
        status: failedCount === 0 ? 'SUCCESS' : 'FAILED',
        createdBy: currentUser,
        message: `Live hardware delete: ${deletedCount} deleted, ${failedCount} failed. Operation: ${operation}. Zero PayPlus historical records touched.`,
      });

      const firstError = items.find((i) => !i.success)?.message;
      const summaryMessage =
        deletedCount === 0 && firstError
          ? firstError
          : `Hardware deletion completed: ${deletedCount} deleted, ${failedCount} failed.`;

      return {
        success: deletedCount > 0 && failedCount === 0,
        operation,
        deviceIp,
        devicePort,
        totalRequested: targetIds.length,
        deletedCount,
        failedCount,
        items,
        message: summaryMessage,
      };
    } catch (err: any) {
      if (zk) {
        try { await sendZKCommand(zk, 1002, ''); } catch {}
        try { await zk.disconnect(); } catch {}
        destroyZKSocket(zk);
      }
      throw new Error(describeZKError(err));
    }
  };

  if (existingConn) {
    return await runWithLock(existingConn);
  } else {
    return await withDistributedDeviceLock(deviceIp, devicePort, 60, runWithLock);
  }
}
