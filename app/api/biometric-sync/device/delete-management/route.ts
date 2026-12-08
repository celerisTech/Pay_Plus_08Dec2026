import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { verifyPassword } from '@/app/api/utils/bcrypt';
import { decryptBackupPayload } from '@/lib/biometric-device/encryption';
import { logDeviceEvent, ensureBiometricBackupTables } from '@/lib/biometric-device/store';
import { withDistributedDeviceLock } from '@/lib/biometric-device/distributed-lock';
import { executeLiveBiometricDeletion } from '@/lib/biometric-device/delete-service';
import {
  connectAndAuthenticateZKDevice,
  describeZKError,
  destroyZKSocket,
  sendZKCommand,
} from '@/lib/zk-comm-auth';
import ZK from 'node-zklib';
import '@/lib/zkemkeeper-bridge';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';

export const dynamic = 'force-dynamic';

interface BackupRow {
  id: number;
  backup_uuid?: string | null;
  pr_company_id: number;
  device_ip: string;
  total_users: number;
  total_logs: number;
  total_templates: number;
  backup_payload: string;
  checksum: string;
  key_version?: string;
  backup_status: string;
  created_at: string;
}

/**
 * GET /api/biometric-sync/device/delete-management?companyId=...&deviceIp=...&devicePort=...
 * Retrieves current device users, fingerprint templates, attendance log counts,
 * and performs strict AES-256-GCM / SHA-256 backup verification.
 */
export async function GET(req: Request) {
  try {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
      return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const hasViewPerm = await checkPermission(user, 'BIOMETRIC', 'view');
    if (!hasViewPerm) {
      return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const rawCompId = searchParams.get('companyId');
    let companyId = rawCompId && !isNaN(Number(rawCompId)) && Number(rawCompId) > 0 
      ? Number(rawCompId) 
      : Number(user.companyId || user.pr_company_id || 0);
    const deviceIp = searchParams.get('deviceIp') || '192.168.1.201';
    const rawPort = searchParams.get('devicePort');
    const devicePort = rawPort && !isNaN(Number(rawPort)) && Number(rawPort) > 0 
      ? Number(rawPort) 
      : 4370;
    const commKey = Number(searchParams.get('commKey') || 0);

    const conn = await (pool as any).getConnection();
    let backupProtection = {
      verified: false,
      backupId: null as number | null,
      backupUuid: null as string | null,
      checksum: null as string | null,
      createdAt: null as string | null,
      totalUsers: 0,
      totalTemplates: 0,
      totalLogs: 0,
      warning: null as string | null,
    };

    let decryptedBackupData: any = null;
    const masterNameByDeviceUserId = new Map<string, string>();

    try {
      await ensureBiometricBackupTables(conn);

      if (!companyId || companyId <= 0) {
        const [compRows] = (await conn.query(
          'SELECT pr_company_id FROM pr_company_master ORDER BY pr_company_id ASC LIMIT 1'
        )) as [Array<{ pr_company_id: number }>, unknown];
        if (compRows && compRows.length > 0 && Number(compRows[0].pr_company_id) > 0) {
          companyId = Number(compRows[0].pr_company_id);
        }
      }

      // Fetch Employee Master names so renamed employees display their canonical PayPlus name
      try {
        const [[empRows], [mapRows]]: any = await Promise.all([
          conn.query(
            `SELECT id, pr_employee_id, pr_first_name, pr_middle_name, pr_last_name
             FROM pr_employee_master
             WHERE pr_company_id = ?`,
            [companyId]
          ),
          conn.query(
            `SELECT pr_device_user_id, pr_employee_id
             FROM pr_biometric_user_mapping
             WHERE pr_company_id = ?`,
            [companyId]
          ),
        ]);
        const nameByEmpId = new Map<string, string>();
        for (const emp of empRows || []) {
          const fullName = formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name);
          if (!fullName) continue;
          if (emp.pr_employee_id != null) {
            const bizStr = String(emp.pr_employee_id);
            nameByEmpId.set(bizStr, fullName);
            masterNameByDeviceUserId.set(bizStr, fullName);
          }
          if (emp.id != null) {
            nameByEmpId.set(String(emp.id), fullName);
          }
        }
        for (const m of mapRows || []) {
          const mappedName = nameByEmpId.get(String(m.pr_employee_id));
          if (mappedName && m.pr_device_user_id != null) {
            masterNameByDeviceUserId.set(String(m.pr_device_user_id), mappedName);
          }
        }
      } catch {}

      // 1. Verify Backup Protection (Retrieve & Decrypt Backup with Trusted Context)
      const [backups]: any = await conn.query(
        `SELECT id, backup_uuid, pr_company_id, device_ip, device_port, total_users, total_logs, total_templates, 
                backup_payload, checksum, key_version, backup_status, created_at 
         FROM pr_biometric_device_backups 
         WHERE pr_company_id = ? AND device_ip = ? AND COALESCE(device_port, 4370) = ?
         ORDER BY id DESC LIMIT 1`,
        [companyId, deviceIp, devicePort]
      );

      if (backups && backups.length > 0) {
        const b = backups[0] as BackupRow;
        if (b.backup_status === 'NOT_VERIFIED' || b.backup_status === 'FAILED') {
          backupProtection = {
            verified: false,
            backupId: b.id,
            backupUuid: b.backup_uuid || null,
            checksum: b.checksum,
            createdAt: b.created_at,
            totalUsers: b.total_users,
            totalTemplates: b.total_templates,
            totalLogs: b.total_logs,
            warning: `Latest backup #${b.id} is marked ${b.backup_status}. A complete, verified backup is strictly required prior to any deletion operation.`,
          };
        } else {
          try {
            decryptedBackupData = decryptBackupPayload(b.backup_payload, b.checksum, {
              backupUuid: b.backup_uuid,
              backupId: b.id,
              companyId: b.pr_company_id,
              deviceIp: b.device_ip,
              keyVersion: b.key_version,
            });
            backupProtection = {
              verified: true,
              backupId: b.id,
              backupUuid: b.backup_uuid || null,
              checksum: b.checksum,
              createdAt: b.created_at,
              totalUsers: decryptedBackupData.users?.length || b.total_users,
              totalTemplates: decryptedBackupData.templates?.length || b.total_templates,
              totalLogs: decryptedBackupData.logs?.length || decryptedBackupData.logsSummary?.totalLogs || b.total_logs,
              warning: null,
            };
          } catch (decErr: any) {
            backupProtection.warning = `Backup decryption verification failed: ${decErr.message}`;
          }
        }
      } else {
        backupProtection.warning = 'No backup found for this company and device IP. A verified backup is strictly required before any deletion.';
      }
    } finally {
      conn.release();
    }

    // 2. High-Speed Resolution: Initialize instantly from verified backup (<20ms)
    let liveUsers: any[] = decryptedBackupData?.users || [];
    const liveLogs: any[] = decryptedBackupData?.logs || [];
    let liveLogCount: number | null = null;

    interface ZkClientLike {
      getUsers: () => Promise<{ data?: typeof liveUsers }>;
      disconnect: () => Promise<void>;
    }

    // Quick non-blocking live check for user roster & log count (reads only users/free-sizes in ~200ms)
    // Never downloads 9,604 logs over TCP on page load!
    let zk: ZkClientLike | null = null;
    try {
      const inport = 40000 + Math.floor(Math.random() * 20000);
      const ZkConstructor = ZK as unknown as new (ip: string, port: number, timeout: number, inport: number) => ZkClientLike;
      const client = new ZkConstructor(deviceIp, devicePort, 2000, inport);
      zk = client;
      const authDiag = await connectAndAuthenticateZKDevice(client, commKey, { connectTimeoutMs: 2500 });
      if (authDiag.authOk !== false) {
        const usersRes = await client.getUsers();
        if (usersRes?.data && Array.isArray(usersRes.data) && usersRes.data.length > 0) {
          liveUsers = usersRes.data;
        }
        try {
          const infoBuf = await sendZKCommand(client, 50, '', { timeoutMs: 2500 });
          if (infoBuf && infoBuf.length >= 44) {
            const count = infoBuf.readUIntLE(40, 4);
            if (count >= 0) {
              liveLogCount = count;
            }
          }
        } catch {
          // Fallback to backup log count if CMD_GET_FREE_SIZES fails
        }
      }
    } catch {
      // If hardware socket is busy/slow, seamlessly serve the verified backup roster
    } finally {
      if (zk) {
        try { await zk.disconnect(); } catch { }
        destroyZKSocket(zk);
      }
    }

    // Lookup of template enrollment per user
    const liveUserSet = new Set<string>();
    const liveUserNameMap = new Map<string, string>();
    const userSuperAdminMap = new Map<string, boolean>();
    for (const u of liveUsers) {
      const uId = String(u.userId || u.enrollNumber);
      liveUserSet.add(uId);
      if (u.name) liveUserNameMap.set(uId, u.name);
      const roleNum = Number(u.role ?? 0);
      const privNum = Number(u.privilege ?? 0);
      const isSuper = roleNum >= 14 || privNum >= 14 || uId === '1';
      userSuperAdminMap.set(uId, isSuper);
    }

    const templateList: Array<{
      userId: string;
      name: string;
      masterName?: string | null;
      fingerIndex: number;
      templateSize?: number;
      algorithm: string;
      isSuperAdmin: boolean;
    }> = [];

    const userHasTemplate = new Set<string>();

    if (decryptedBackupData?.templates) {
      for (const t of decryptedBackupData.templates) {
        const uId = String(t.userId || t.enrollNumber);

        // If the user was deleted from the device, their template on the terminal is already deleted
        if (liveUsers.length > 0 && !liveUserSet.has(uId)) {
          continue;
        }

        userHasTemplate.add(uId);
        const isSuperAdmin = userSuperAdminMap.get(uId) ?? (uId === '1');
        // STRICT PRIVACY RULE: Never expose raw templateData!
        templateList.push({
          userId: uId,
          name: liveUserNameMap.get(uId) || t.name || `User ${uId}`,
          masterName: masterNameByDeviceUserId.get(uId) || masterNameByDeviceUserId.get(uId.replace(/^0+/, '') || '0') || null,
          fingerIndex: Number(t.fingerIndex ?? 0),
          templateSize: Number(t.templateSize ?? 1152),
          algorithm: 'Biokey VX10.0',
          isSuperAdmin,
        });
      }
    }

    // Format Device Users Roster with Super Admin protection flag
    const usersRoster = liveUsers.map((u: any, idx: number) => {
      const uId = String(u.userId || u.enrollNumber);
      const roleNum = Number(u.role ?? 0);
      const privNum = Number(u.privilege ?? 0);
      const isSuperAdmin = roleNum >= 14 || privNum >= 14 || uId === '1';

      return {
        uid: Number(u.uid ?? idx + 1),
        userId: uId,
        name: u.name || `User ${uId}`,
        masterName: masterNameByDeviceUserId.get(uId) || masterNameByDeviceUserId.get(uId.replace(/^0+/, '') || '0') || null,
        role: roleNum,
        roleLabel: isSuperAdmin ? 'Super Admin' : 'User',
        isSuperAdmin,
        hasFingerprint: userHasTemplate.has(uId),
        cardNo: u.cardno || u.cardNo || null,
      };
    });

    // Format Attendance Logs Summary
    let earliestLogDate: string | null = null;
    let latestLogDate: string | null = null;
    const dateCounts: Record<string, number> = {};

    if (liveLogs.length > 0) {
      for (const l of liveLogs) {
        const rawTime = l.recordTime || l.time;
        if (!rawTime) continue;
        const dStr = String(rawTime).slice(0, 10);
        dateCounts[dStr] = (dateCounts[dStr] || 0) + 1;
      }

      const sortedDates = Object.keys(dateCounts).sort();
      if (sortedDates.length > 0) {
        earliestLogDate = sortedDates[0];
        latestLogDate = sortedDates[sortedDates.length - 1];
      }
    }

    return NextResponse.json({
      success: true,
      companyId,
      deviceIp,
      devicePort,
      backupProtection,
      users: usersRoster,
      templates: templateList,
      logsInfo: {
        totalLogs: liveLogCount !== null ? liveLogCount : liveLogs.length,
        earliestLogDate,
        latestLogDate,
        dateCounts,
      },
    });
  } catch (err: any) {
    console.error('[DeleteManagementGETError]', err);
    return NextResponse.json({ success: false, message: err.message }, { status: 500 });
  }
}

/**
 * POST /api/biometric-sync/device/delete-management/preview
 * Validates delete parameters, enforces Super Admin protection, validates backup integrity,
 * and generates a structured pre-execution audit report.
 * 
 * STRICT INITIAL SAFETY:
 * Destructive hardware commands (DeleteUser, DeleteTemplate, ClearGLog) are disabled in safe preview mode.
 */
export async function POST(req: Request) {
  try {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const hasDeletePerm = await checkPermission(user, 'BIOMETRIC', 'delete');
    if (!hasDeletePerm) {
      return NextResponse.json(
        { success: false, message: 'Permission Denied: Biometric delete privilege required' },
        { status: 403 }
      );
    }

    const body = await req.json();
    const companyId = Number(body.companyId || user.companyId || user.pr_company_id);
    const deviceIp = body.deviceIp || '192.168.1.201';
    const devicePort = Number(body.devicePort || 4370);
    const commKey = Number(body.commKey || 0);
    const operation: 'DELETE_USERS' | 'DELETE_TEMPLATES' | 'DELETE_LOGS' = body.operation;
    const targetIds: string[] = Array.isArray(body.targetIds) ? body.targetIds : [];
    const dateRange = body.dateRange || null;
    const scope = body.scope || 'selected';
    const adminPassword = body.adminPassword || '';
    const confirmed = Boolean(body.confirmed);
    const executeLive = Boolean(body.executeLive);
    const deactivateInPayPlus = body.deactivateInPayPlus !== false;

    if (!companyId || !operation) {
      return NextResponse.json(
        { success: false, message: 'Company ID and Operation are required' },
        { status: 400 }
      );
    }

    // 1. BACKUP PROTECTION ASSERTION & DISTRIBUTED DEVICE LOCK
    const previewResult = await withDistributedDeviceLock(deviceIp, devicePort, 30, async (conn) => {
      await ensureBiometricBackupTables(conn);

      const [backups]: any = await conn.query(
        `SELECT id, backup_uuid, pr_company_id, device_ip, device_port, total_users, total_logs, total_templates, 
                backup_payload, checksum, key_version, backup_status, created_at 
         FROM pr_biometric_device_backups 
         WHERE pr_company_id = ? AND device_ip = ? AND COALESCE(device_port, 4370) = ?
         ORDER BY id DESC LIMIT 1`,
        [companyId, deviceIp, devicePort]
      );

      if (!backups || backups.length === 0) {
        return {
          status: 400,
          body: {
            success: false,
            message: 'DELETION BLOCKED: No backup found. A verified encrypted backup is strictly required prior to any deletion operation.',
          },
        };
      }

      const backupRecord = backups[0] as BackupRow;

      if (backupRecord.backup_status === 'NOT_VERIFIED' || backupRecord.backup_status === 'FAILED') {
        return {
          status: 400,
          body: {
            success: false,
            message: `DELETION BLOCKED: Latest backup #${backupRecord.id} is marked ${backupRecord.backup_status}. A complete, verified backup is strictly required prior to any deletion operation.`,
          },
        };
      }

      // Verify AES-256-GCM auth tag and SHA-256 checksum with trusted database metadata context
      let decryptedBackup: any = null;
      try {
        decryptedBackup = decryptBackupPayload(
          backupRecord.backup_payload,
          backupRecord.checksum,
          {
            backupUuid: backupRecord.backup_uuid,
            backupId: backupRecord.id,
            companyId: backupRecord.pr_company_id,
            deviceIp: backupRecord.device_ip,
            keyVersion: backupRecord.key_version,
          }
        );
      } catch (decErr: any) {
        return {
          status: 400,
          body: {
            success: false,
            message: `DELETION BLOCKED: Backup integrity check failed (${decErr.message}). Deletion cannot proceed with compromised backup.`,
          },
        };
      }

      // 2. DYNAMIC SUPER ADMIN & PRIVILEGED USER PROTECTION
      const protectedUserIds = new Set<string>(['1']);
      if (decryptedBackup?.users && Array.isArray(decryptedBackup.users)) {
        for (const u of decryptedBackup.users) {
          const uId = String(u.userId || u.enrollNumber || '');
          const roleNum = Number(u.role ?? 0);
          const privNum = Number(u.privilege ?? 0);
          if (roleNum >= 14 || privNum >= 14 || uId === '1') {
            protectedUserIds.add(uId);
          }
        }
      }

      if (operation === 'DELETE_USERS') {
        for (const tId of targetIds) {
          const cleanId = String(tId).trim();
          if (protectedUserIds.has(cleanId)) {
            return {
              status: 400,
              body: {
                success: false,
                message: `DELETION BLOCKED: Privileged / Super Admin account (User ID: ${cleanId}) is system-protected and cannot be deleted.`,
              },
            };
          }
        }
      } else if (operation === 'DELETE_TEMPLATES') {
        for (const tId of targetIds) {
          const cleanId = String(tId).trim();
          const targetUserId = cleanId.split('#')[0].trim();
          if (protectedUserIds.has(targetUserId)) {
            return {
              status: 400,
              body: {
                success: false,
                message: `DELETION BLOCKED: Biometric template for Privileged / Super Admin account (User ID: ${targetUserId}) is system-protected and cannot be deleted.`,
              },
            };
          }
        }
      }

      // 3. TARGET VALIDATION
      if ((operation === 'DELETE_USERS' || operation === 'DELETE_TEMPLATES') && targetIds.length === 0) {
        return {
          status: 400,
          body: { success: false, message: 'Please select at least one record to delete.' },
        };
      }

      // 4. CONFIRMATION & ADMIN PASSWORD VALIDATION (Verified against pr_users in MySQL)
      if (!confirmed) {
        return {
          status: 400,
          body: { success: false, message: 'Explicit confirmation checkbox is required.' },
        };
      }

      if (!adminPassword || typeof adminPassword !== 'string' || adminPassword.trim().length === 0) {
        return {
          status: 400,
          body: { success: false, message: 'Administrator password verification is required.' },
        };
      }

      const authUserId = user.userId || user.id || 0;
      const authUsername = user.username || '';

      const [adminUserRows]: any = await conn.query(
        `SELECT pr_user_id, pr_username, pr_password_hash, pr_plain_password, pr_company_id, pr_role, pr_is_active 
         FROM pr_users 
         WHERE pr_user_id = ? OR LOWER(pr_username) = LOWER(?) LIMIT 1`,
        [authUserId, authUsername]
      );

      if (!adminUserRows || adminUserRows.length === 0) {
        return {
          status: 404,
          body: { success: false, message: 'Administrator account not found in system.' },
        };
      }

      const adminUserRecord = adminUserRows[0];
      const isOwnerUser =
        String(adminUserRecord.pr_role || '').toUpperCase() === 'OWNER' ||
        String(user.role || user.pr_role || '').toUpperCase() === 'OWNER';
      if (!isOwnerUser && adminUserRecord.pr_company_id && Number(adminUserRecord.pr_company_id) !== companyId) {
        return {
          status: 403,
          body: { success: false, message: 'Unauthorized: Cross-company administrator operation not permitted.' },
        };
      }

      let passwordValid = verifyPassword(adminPassword, adminUserRecord.pr_password_hash);
      if (!passwordValid && adminUserRecord.pr_plain_password && adminUserRecord.pr_plain_password === adminPassword) {
        passwordValid = true;
      }

      if (!passwordValid) {
        return {
          status: 401,
          body: { success: false, message: 'Authentication Failed: Invalid administrator password.' },
        };
      }

      // 5. LIVE HARDWARE DELETION EXECUTION (Unlocked upon verified admin authorization)
      if (executeLive) {
        if (operation === 'DELETE_USERS' && targetIds.some((id) => protectedUserIds.has(String(id).trim()))) {
          return {
            status: 403,
            body: {
              success: false,
              message: 'Security Protection: Privileged / Super Admin account is protected and cannot be deleted.',
            },
          };
        }
        if (operation === 'DELETE_TEMPLATES' && targetIds.some((id) => protectedUserIds.has(String(id).split('#')[0].trim()))) {
          return {
            status: 403,
            body: {
              success: false,
              message: 'Security Protection: Privileged / Super Admin fingerprint templates are protected and cannot be deleted.',
            },
          };
        }
        const deleteResult = await executeLiveBiometricDeletion({
          companyId,
          deviceIp,
          devicePort,
          commKey,
          operation,
          targetIds,
          scope: scope === 'all' ? 'all' : 'selected',
          currentUser: user.username || 'admin',
          protectedUserIds,
          conn,
          deactivateInPayPlus,
          backupId: backupRecord.id,
          backupUuid: backupRecord.backup_uuid,
        });

        if (!deleteResult.success) {
          return {
            status: 500,
            body: {
              success: false,
              message: deleteResult.message || 'Hardware deletion failed on biometric device.',
              items: deleteResult.items,
            },
          };
        }

        return {
          status: 200,
          body: {
            success: true,
            operation,
            simulationOnly: false,
            backupId: backupRecord.id,
            backupUuid: backupRecord.backup_uuid,
            deviceIp,
            devicePort,
            deletedCount: deleteResult.deletedCount,
            items: deleteResult.items,
            message: operation === 'DELETE_USERS'
              ? `Successfully deleted ${deleteResult.deletedCount} user(s) from biometric device and marked them as INACTIVE in PayPlus.`
              : `Successfully deleted ${deleteResult.deletedCount} record(s) from biometric terminal hardware.`,
            adminUser: user.username || 'admin',
            timestamp: new Date().toISOString(),
            hardwareSafety: {
              deleteExecuted: true,
              terminalMemoryModified: true,
              payPlusDatabasePreserved: true,
              message: deleteResult.message,
            },
          },
        };
      }

      // 6. SAFE PREVIEW MODE (When executeLive is false: validates backup & password without touching device memory)
      const isExecutionLocked = true;

      const executionNotice =
        'Strict Safety Enforcement: Live hardware destructive commands (DeleteUser, DeleteTemplate, ClearGLog) are disabled in safe preview mode. Zero bytes were modified on the terminal.';

      // 6. AUDIT LOGGING (Requirement 4)
      await logDeviceEvent({
        companyId,
        ip: deviceIp,
        port: devicePort,
        event: `PREVIEW_${operation}`,
        status: 'SUCCESS',
        createdBy: user.username || 'admin',
        message: `Delete Preview validated for ${operation}: Target count: ${targetIds.length}. Backup #${backupRecord.id} verified. Hardware write locked.`,
      });

      return {
        status: 200,
        body: {
          success: true,
          operation,
          simulationOnly: isExecutionLocked,
          backupId: backupRecord.id,
          backupUuid: backupRecord.backup_uuid,
          backupChecksum: backupRecord.checksum,
          deviceIp,
          devicePort,
          selectedCount: operation === 'DELETE_LOGS' ? (scope === 'all' ? 'ALL_LOGS' : 'DATE_RANGE') : targetIds.length,
          targetIdentifiers: targetIds,
          dateRange,
          scope,
          adminUser: user.username || 'admin',
          timestamp: new Date().toISOString(),
          hardwareSafety: {
            deleteExecuted: false,
            terminalMemoryModified: false,
            payPlusDatabasePreserved: true,
            message: executionNotice,
          },
        },
      };
    });

    return NextResponse.json(previewResult.body, { status: previewResult.status });
  } catch (err: any) {
    console.error('[DeleteManagementPOSTError]', err);
    return NextResponse.json({ success: false, message: describeZKError(err) }, { status: 500 });
  }
}
