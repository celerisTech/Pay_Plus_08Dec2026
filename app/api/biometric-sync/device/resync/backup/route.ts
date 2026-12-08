import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { withDistributedDeviceLock } from '@/lib/biometric-device/distributed-lock';
import { withDeviceLock } from '@/lib/biometric-device/device-lock';
import { executeResetResyncAction } from '@/lib/zkemkeeper-bridge';
import { ensureBiometricBackupTables } from '@/lib/biometric-device/store';
import {
  encryptBackupPayload,
  decryptBackupPayload,
  type BackupPayload,
} from '@/lib/biometric-device/encryption';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
      return NextResponse.json({ success: false, message: 'Unauthorized access' }, { status: 401 });
    }

    const hasPermissionFlag = await checkPermission(user.userId, 'BIOMETRIC', 'create');
    if (!hasPermissionFlag) {
      return NextResponse.json(
        { success: false, message: 'Permission Denied: Cannot perform biometric backup' },
        { status: 403 }
      );
    }

    const body = await req.json();
    const { ip, port = 4370, commKey = 0, companyId } = body;

    const targetCompanyId = companyId || user.companyId || user.pr_company_id;
    if (!ip || !port || !targetCompanyId) {
      return NextResponse.json(
        { success: false, message: 'Device IP, Port, and Company ID are required' },
        { status: 400 }
      );
    }

    // Execute through distributed lock
    const backupResult = await withDistributedDeviceLock(
      ip,
      Number(port),
      120,
      async (conn) => {
        // Ensure required backup & audit run tables exist
        await ensureBiometricBackupTables(conn);

        // Step 1: Create Audit Run Entry
        const [runResult]: any = await conn.query(
          `INSERT INTO pr_biometric_resync_runs 
            (pr_company_id, device_ip, current_phase, execution_status, total_steps, completed_steps, started_at)
           VALUES (?, ?, 'BACKING_UP', 'RUNNING', 2, 0, NOW())`,
          [targetCompanyId, ip]
        );
        const runId = runResult.insertId;

        try {
          // Step 2: Extract Backup via Read-Only PowerShell SDK Bridge (serialized against Auto-Sync)
          const res = await withDeviceLock(`${ip}:${Number(port)}`, async () => {
            return await executeResetResyncAction(
              ip,
              Number(port),
              Number(commKey || 0),
              'BackupOnly',
              180000
            );
          });

          if (!res.success) {
            await conn.query(
              `UPDATE pr_biometric_resync_runs 
               SET current_phase = 'FAILED', execution_status = 'FAILED', error_message = ?, completed_at = NOW()
               WHERE id = ?`,
              [res.message || 'Failed to extract backup from device', runId]
            );
            return {
              success: false,
              message: res.message || 'Failed to extract data from device',
            };
          }

          const rawUsers = res.users || [];
          const rawTemplates = res.templates || [];
          const rawLogs = res.logs || [];
          const reportedUserCount = res.deviceInfo?.userCount ?? 0;
          const reportedTemplateCount = res.deviceInfo?.fingerprintCount ?? 0;
          const reportedLogCount = res.deviceInfo?.logCount ?? 0;

          // Step 3: Strict Integrity Validation (Compare Reported vs Extracted counts)
          let backupStatus: 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'NOT_VERIFIED' = 'SUCCESS';
          let warningMessage: string | null = null;

          if (reportedUserCount > 0 && rawUsers.length !== reportedUserCount) {
            backupStatus = 'FAILED';
            warningMessage = `Integrity Failure: Device reported ${reportedUserCount} users, but ${rawUsers.length} were extracted. Incomplete user extraction rejected.`;
            throw new Error(warningMessage);
          }

          if (reportedTemplateCount > 0 && rawTemplates.length !== reportedTemplateCount) {
            backupStatus = 'FAILED';
            warningMessage = `Integrity Failure: Device reported ${reportedTemplateCount} enrolled templates, but ${rawTemplates.length} were extracted. Incomplete template extraction rejected.`;
            throw new Error(warningMessage);
          }

          if (reportedLogCount > 0 && rawLogs.length < reportedLogCount) {
            backupStatus = 'PARTIAL';
            warningMessage = `Device reported ${reportedLogCount} logs, but ${rawLogs.length} were extracted. Saved as partial backup.`;
            if (rawLogs.length === 0) {
              throw new Error(`Integrity Failure: Device reported ${reportedLogCount} logs, but 0 were extracted.`);
            }
          }

          // Step 4: Construct Standard Payload
          const payload: BackupPayload = {
            deviceInfo: {
              ip,
              port: Number(port),
              serialNumber: res.deviceInfo?.serialNumber,
              model: res.deviceInfo?.model,
              firmware: res.deviceInfo?.firmware,
              algorithmVersion: res.deviceInfo?.algorithmVersion,
            },
            users: rawUsers,
            templates: rawTemplates,
            logs: rawLogs,
            extractedAt: new Date().toISOString(),
          };

          // Step 5: Generate Immutable UUID v4 and AES-256-GCM Encrypt with Trusted AAD
          const backupUuid = crypto.randomUUID();
          const { encryptedPayload, checksum, keyVersion } = encryptBackupPayload(payload, {
            companyId: targetCompanyId,
            deviceIp: ip,
            backupUuid,
            keyVersion: 'v2',
            payloadFormatVersion: '1.0',
          });

          // Step 6: Test Decryption with trusted DB context before writing to DB
          try {
            const testDecrypted = decryptBackupPayload(encryptedPayload, checksum, {
              backupUuid,
              companyId: targetCompanyId,
              deviceIp: ip,
              keyVersion,
              payloadFormatVersion: '1.0',
            });
            if (testDecrypted.users.length !== rawUsers.length) {
              throw new Error('Decryption test user count mismatch');
            }
            if (testDecrypted.templates.length !== rawTemplates.length) {
              throw new Error('Decryption test template count mismatch');
            }
          } catch (decErr: any) {
            throw new Error(`Critical: Backup encryption validation failed: ${decErr.message}`);
          }

          // Step 7: Save to pr_biometric_device_backups with immutable backup_uuid
          const [backupInsert]: any = await conn.query(
            `INSERT INTO pr_biometric_device_backups 
              (backup_uuid, pr_company_id, device_ip, device_port, total_users, total_logs, total_templates, backup_payload, 
               encryption_algorithm, algorithm_version, key_version, checksum, backup_status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'aes-256-gcm', ?, ?, ?, ?, NOW())`,
            [
              backupUuid,
              targetCompanyId,
              ip,
              Number(port),
              rawUsers.length,
              rawLogs.length,
              rawTemplates.length,
              encryptedPayload,
              res.deviceInfo?.algorithmVersion || null,
              keyVersion || 'v2',
              checksum,
              backupStatus,
            ]
          );

          const backupId = backupInsert.insertId;

          // Step 8: Update Run Record to Success
          await conn.query(
            `UPDATE pr_biometric_resync_runs 
             SET backup_id = ?, current_phase = 'COMPLETED', execution_status = 'SUCCESS', 
                 completed_steps = 2, completed_at = NOW()
             WHERE id = ?`,
            [backupId, runId]
          );

          return {
            success: true,
            backupId,
            backupUuid,
            checksum,
            status: backupStatus,
            warning: warningMessage,
            stats: {
              totalUsers: rawUsers.length,
              totalTemplates: rawTemplates.length,
              totalLogs: rawLogs.length,
            },
            deviceInfo: res.deviceInfo,
            verified: true,
            message: 'Device backup created, encrypted with AES-256-GCM, and verified successfully.',
          };
        } catch (execErr: any) {
          await conn.query(
            `UPDATE pr_biometric_resync_runs 
             SET current_phase = 'FAILED', execution_status = 'FAILED', error_message = ?, completed_at = NOW()
             WHERE id = ?`,
            [execErr.message, runId]
          );
          throw execErr;
        }
      }
    );

    return NextResponse.json(backupResult);
  } catch (err: any) {
    console.error('[BiometricBackupError]', err);
    return NextResponse.json(
      {
        success: false,
        message: err.message || 'Failed to complete biometric backup',
      },
      { status: 500 }
    );
  }
}

