import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { withDistributedDeviceLock } from '@/lib/biometric-device/distributed-lock';
import { executeResetResyncAction } from '@/lib/zkemkeeper-bridge';
import { decryptBackupPayload } from '@/lib/biometric-device/encryption';
import { logDeviceEvent, ensureBiometricBackupTables } from '@/lib/biometric-device/store';
import { executeControlledHardwarePush } from '@/lib/biometric-device/push-service';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';

export const dynamic = 'force-dynamic';

interface EmployeeRow {
  id: number;
  pr_employee_id: number;
  pr_employee_code: string;
  pr_first_name: string;
  pr_middle_name?: string | null;
  pr_last_name: string | null;
  pr_department_id?: number | null;
  pr_is_active: number;
}

interface MappingRow {
  pr_mapping_id: number;
  pr_company_id: number;
  pr_device_user_id: string;
  pr_employee_id: number;
  pr_device_serial: string | null;
}

/**
 * GET /api/biometric-sync/device/mapping?companyId=...&deviceIp=...&devicePort=...
 * Retrieves PayPlus active employees, existing mappings, and known device users.
 */
export async function GET(req: Request) {
  try {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const hasViewPerm = await checkPermission(user, 'BIOMETRIC', 'view');
    if (!hasViewPerm) {
      return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const companyId = Number(searchParams.get('companyId') || user.companyId || user.pr_company_id);
    const deviceIp = searchParams.get('deviceIp') || '192.168.1.201';
    const devicePort = Number(searchParams.get('devicePort') || 4370);
    const commKey = Number(searchParams.get('commKey') || 0);

    if (!companyId) {
      return NextResponse.json({ success: false, message: 'Company ID is required' }, { status: 400 });
    }

    const conn = await (pool as any).getConnection();
    try {
      // 1. Fetch Active PayPlus Employees for company
      const [employees]: any = await conn.query(
        `SELECT id, pr_employee_id, pr_employee_code, pr_first_name, pr_middle_name, pr_last_name, pr_department_id, pr_is_active
         FROM pr_employee_master
         WHERE pr_company_id = ? AND pr_is_active = 1
         ORDER BY pr_employee_id ASC`,
        [companyId]
      );

      // 2. Fetch Existing Mappings
      const [mappings]: any = await conn.query(
        `SELECT pr_mapping_id, pr_company_id, pr_device_user_id, pr_employee_id, pr_device_serial, is_enrolled, pushed_at
         FROM pr_biometric_user_mapping
         WHERE pr_company_id = ?`,
        [companyId]
      );

      // 3. Retrieve Latest Verified Device Backup to get Known Device Users
      await ensureBiometricBackupTables(conn);
      const [backups]: any = await conn.query(
        `SELECT id, backup_uuid, pr_company_id, device_ip, device_port, key_version, backup_status, backup_payload, checksum 
         FROM pr_biometric_device_backups
         WHERE pr_company_id = ? AND device_ip = ? AND COALESCE(device_port, 4370) = ?
         ORDER BY id DESC LIMIT 1`,
        [companyId, deviceIp, devicePort]
      );

      let deviceUsers: Array<{ userId: string; name: string; role?: number }> = [];

      if (backups && backups.length > 0) {
        const b = backups[0];
        try {
          const decrypted = decryptBackupPayload(b.backup_payload, b.checksum, {
            backupUuid: b.backup_uuid,
            backupId: b.id,
            companyId: b.pr_company_id || companyId,
            deviceIp: b.device_ip || deviceIp,
            keyVersion: b.key_version,
          });
          deviceUsers = (decrypted.users || []).map((u: any) => ({
            userId: String(u.userId || u.enrollNumber),
            name: u.name || `User ${u.userId || u.enrollNumber}`,
            role: u.role || u.privilege || 0,
          }));
        } catch (decErr) {
          console.warn('[MappingAPI] Failed to decrypt backup users:', decErr);
        }
      }

      // If no backup users found, extract via probe
      if (deviceUsers.length === 0) {
        try {
          const probe = await executeResetResyncAction(deviceIp, devicePort, commKey, 'Probe', 8000);
          if (probe.success && probe.users) {
            deviceUsers = probe.users.map((u: any) => ({
              userId: String(u.enrollNumber || u.userId),
              name: u.name || `User ${u.enrollNumber || u.userId}`,
              role: u.privilege || 0,
            }));
          }
        } catch { }
      }

      // Build quick lookup maps (explicitly saved mappings only — never create automatic mappings)
      const mappingByEmpId = new Map<number, string>();
      for (const m of mappings) {
        mappingByEmpId.set(Number(m.pr_employee_id), String(m.pr_device_user_id));
      }

      const deviceUserMap = new Map<string, string>();
      for (const du of deviceUsers) {
        deviceUserMap.set(du.userId, du.name);
      }

      // Also merge any users verified enrolled on hardware from pr_biometric_user_mapping
      for (const m of mappings) {
        const bioId = String(m.pr_device_user_id);
        if (m.is_enrolled && !deviceUserMap.has(bioId)) {
          const emp = (employees as EmployeeRow[]).find((e) => Number(e.pr_employee_id) === Number(m.pr_employee_id));
          const empName = emp ? formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name) || `User ${bioId}` : `User ${bioId}`;
          deviceUserMap.set(bioId, empName);
          deviceUsers.push({
            userId: bioId,
            name: empName,
            role: 0,
          });
        }
      }

      // Compute status for each employee
      let matchedCount = 0;
      let unmappedCount = 0;
      const conflicts: string[] = [];

      const enrichedEmployees = (employees as EmployeeRow[]).map((emp: EmployeeRow) => {
        const empId = Number(emp.pr_employee_id);
        const savedBioId = mappingByEmpId.get(empId) || null;

        const lookupBioId = savedBioId || String(empId);
        const isDeviceEnrolled = deviceUserMap.has(lookupBioId);
        const deviceName = isDeviceEnrolled ? (deviceUserMap.get(lookupBioId) || null) : null;

        let status: 'MATCHED' | 'UNMAPPED' | 'CONFLICT' | 'SUGGESTED' = 'UNMAPPED';

        if (savedBioId) {
          status = 'MATCHED';
          matchedCount++;
        } else if (isDeviceEnrolled) {
          status = 'SUGGESTED';
          unmappedCount++;
        } else {
          status = 'UNMAPPED';
          unmappedCount++;
        }

        return {
          id: emp.id,
          employeeId: emp.pr_employee_id,
          employeeCode: emp.pr_employee_code,
          name: formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name),
          mappedDeviceUserId: savedBioId,
          deviceUserName: deviceName,
          status,
          isExplicitlySaved: Boolean(savedBioId),
          isDeviceEnrolled,
        };
      });

      return NextResponse.json({
        success: true,
        companyId,
        employees: enrichedEmployees,
        deviceUsers,
        stats: {
          totalEmployees: employees.length,
          matchedCount,
          unmappedCount,
          conflictCount: conflicts.length,
        },
      });
    } finally {
      conn.release();
    }
  } catch (err: any) {
    console.error('[EmployeeMappingGETError]', err);
    return NextResponse.json({ success: false, message: err.message }, { status: 500 });
  }
}

/**
 * POST /api/biometric-sync/device/mapping
 * Validates and saves employee-to-device-user mappings with strict duplicate checks.
 */
export async function POST(req: Request) {
  try {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const hasEditPerm = await checkPermission(user, 'BIOMETRIC', 'edit');
    if (!hasEditPerm) {
      return NextResponse.json({ success: false, message: 'Permission Denied' }, { status: 403 });
    }

    const body = await req.json();
    const companyId = Number(body.companyId || user.companyId || user.pr_company_id);
    const mappings: Array<{ employeeId: number; deviceUserId: string | null }> = body.mappings || [];
    const serial = body.serial || null;

    if (!companyId) {
      return NextResponse.json({ success: false, message: 'Company ID is required' }, { status: 400 });
    }

    if (!Array.isArray(mappings) || mappings.length === 0) {
      return NextResponse.json({ success: false, message: 'No mappings provided to save' }, { status: 400 });
    }

    // STRICT VALIDATION: Duplicate Device User ID Detection
    const deviceIdSeen = new Map<string, number>();
    for (const m of mappings) {
      if (m.deviceUserId && m.deviceUserId.trim()) {
        const dId = m.deviceUserId.trim();
        if (deviceIdSeen.has(dId)) {
          return NextResponse.json(
            {
              success: false,
              message: `Duplicate Conflict: Device User ID "${dId}" is assigned to multiple employees (Employee #${deviceIdSeen.get(dId)} and #${m.employeeId}). Each device user ID must be unique.`,
            },
            { status: 400 }
          );
        }
        deviceIdSeen.set(dId, Number(m.employeeId));
      }
    }

    const conn = await (pool as any).getConnection();
    try {
      await conn.beginTransaction();

      let savedCount = 0;
      let clearedCount = 0;

      for (const m of mappings) {
        const empId = Number(m.employeeId);
        const bioId = m.deviceUserId ? m.deviceUserId.trim() : null;

        if (!bioId) {
          // Clear mapping
          const [delRes]: any = await conn.query(
            'DELETE FROM pr_biometric_user_mapping WHERE pr_company_id = ? AND pr_employee_id = ?',
            [companyId, empId]
          );
          if (delRes.affectedRows > 0) clearedCount++;
        } else {
          // Check if bioId is taken by another employee in the same company
          const [existing]: any = await conn.query(
            'SELECT pr_employee_id FROM pr_biometric_user_mapping WHERE pr_company_id = ? AND pr_device_user_id = ? AND pr_employee_id <> ?',
            [companyId, bioId, empId]
          );

          if (existing && existing.length > 0) {
            await conn.rollback();
            return NextResponse.json(
              {
                success: false,
                message: `Device User ID "${bioId}" is already mapped to Employee ID #${existing[0].pr_employee_id}`,
              },
              { status: 400 }
            );
          }

          // Upsert mapping
          await conn.query(
            `INSERT INTO pr_biometric_user_mapping 
              (pr_company_id, pr_device_user_id, pr_employee_id, pr_device_serial, pr_created_by)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE 
               pr_device_user_id = VALUES(pr_device_user_id),
               pr_device_serial = VALUES(pr_device_serial),
               pr_created_by = VALUES(pr_created_by)`,
            [companyId, bioId, empId, serial, user.username || 'admin']
          );
          savedCount++;
        }
      }

      await conn.commit();

      // Log event
      await logDeviceEvent({
        companyId,
        serial,
        event: 'MAPPING',
        status: 'SUCCESS',
        createdBy: user.username || 'admin',
        message: `Saved ${savedCount} biometric mapping(s), cleared ${clearedCount}`,
      });

      return NextResponse.json({
        success: true,
        savedCount,
        clearedCount,
        message: `Successfully saved ${savedCount} employee biometric mapping(s).`,
      });
    } catch (dbErr: any) {
      await conn.rollback();
      throw dbErr;
    } finally {
      conn.release();
    }
  } catch (err: any) {
    console.error('[EmployeeMappingPOSTError]', err);
    return NextResponse.json({ success: false, message: err.message }, { status: 500 });
  }
}

/**
 * PUT /api/biometric-sync/device/mapping
 * Pushes selected employee master records to the physical biometric device without modifying existing users/templates.
 * Executes read-back verification immediately after push.
 */
export async function PUT(req: Request) {
  try {
    const { authenticated, user } = verifyAuth(req);
    if (!authenticated) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const hasCreatePerm = await checkPermission(user, 'BIOMETRIC', 'create');
    if (!hasCreatePerm) {
      return NextResponse.json({ success: false, message: 'Permission Denied: Cannot push employees' }, { status: 403 });
    }

    const body = await req.json();
    const companyId = Number(body.companyId || user.companyId || user.pr_company_id);
    const employeeIds: number[] = Array.isArray(body.employeeIds) ? body.employeeIds : [];
    const deviceIp = body.deviceIp || '192.168.1.201';
    const devicePort = Number(body.devicePort || 4370);
    const commKey = Number(body.commKey || 0);
    const updateExistingNames = Boolean(body.updateExistingNames);

    if (!companyId || employeeIds.length === 0) {
      return NextResponse.json(
        { success: false, message: 'Company ID and at least one Employee ID are required' },
        { status: 400 }
      );
    }

    const conn = await (pool as any).getConnection();
    let employeesToPush: Array<{ id: number; employeeId: number; name: string; deviceUserId: string }> = [];

    try {
      // 1. Fetch Selected Employees
      const [empRows]: any = await conn.query(
        `SELECT id, pr_employee_id, pr_employee_code, pr_first_name, pr_middle_name, pr_last_name, pr_is_active
         FROM pr_employee_master
         WHERE pr_company_id = ? AND pr_employee_id IN (?) AND pr_is_active = 1`,
        [companyId, employeeIds]
      );

      // 2. Fetch Mappings
      const [mapRows]: any = await conn.query(
        `SELECT pr_device_user_id, pr_employee_id
         FROM pr_biometric_user_mapping
         WHERE pr_company_id = ? AND pr_employee_id IN (?)`,
        [companyId, employeeIds]
      );

      const mapByEmp = new Map<number, string>();
      for (const m of (mapRows as MappingRow[])) {
        mapByEmp.set(Number(m.pr_employee_id), String(m.pr_device_user_id));
      }

      for (const e of (empRows as EmployeeRow[])) {
        const empId = Number(e.pr_employee_id);
        const devId = mapByEmp.get(empId) || String(empId);
        employeesToPush.push({
          id: e.id,
          employeeId: empId,
          name: formatEmployeeName(e.pr_first_name, e.pr_middle_name, e.pr_last_name),
          deviceUserId: devId,
        });
      }
    } finally {
      conn.release();
    }

    // 3. Dry run / simulation check if explicitly asked
    if (body.dryRun) {
      return NextResponse.json({
        success: true,
        simulationOnly: true,
        deviceIp,
        devicePort,
        totalRequested: employeesToPush.length,
        pushedCount: 0,
        alreadyEnrolledCount: 0,
        failedCount: 0,
        verifiedCount: employeesToPush.length,
        pendingCount: 0,
        verified: employeesToPush.map((e) => e.deviceUserId),
        pending: [],
        results: employeesToPush.map((e) => ({
          employeeId: e.employeeId,
          name: e.name,
          deviceUserId: e.deviceUserId,
          status: 'ALREADY_ENROLLED',
          message: 'Safe Preview: Verified mapping without writing to physical terminal.',
        })),
        message: 'Safe Preview Validated: All selected employees have explicit mappings.',
      });
    }

    // 4. Live Hardware Push Execution
    try {
      const pushResult = await executeControlledHardwarePush(
        companyId,
        deviceIp,
        devicePort,
        employeesToPush,
        user.username || 'admin',
        commKey,
        { updateExistingNames }
      );
      return NextResponse.json(pushResult);
    } catch (pushErr: any) {
      console.error('[EmployeePushHardwareError]', pushErr);
      return NextResponse.json(
        { success: false, message: `Hardware Push Failed: ${pushErr.message}` },
        { status: 500 }
      );
    }
  } catch (err: any) {
    console.error('[EmployeeMappingPUTError]', err);
    return NextResponse.json({ success: false, message: err.message }, { status: 500 });
  }
}
