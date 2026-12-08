import { importLogs, logDeviceEvent } from '@/lib/biometric-device/store';
import type { DeviceLog } from '@/lib/biometric-device/types';
import { errorMessage, guard, json, parseCompanyId } from '../_shared';

export const dynamic = 'force-dynamic';

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * POST { companyId, logs, userIds?, fromDate?, toDate?, dryRun, device? }
 * Imports only punches missing from PayPlus (biometric_logs unique key blocks duplicates)
 * and builds the day rows. Shift validation of affectedDays runs separately in batches
 * via /recalculate so this request stays short.
 */
export async function POST(req: Request) {
  const g = await guard(req, 'create');
  if (!g.ok) return g.response;

  const body = await req.json();
  const companyId = parseCompanyId(body.companyId);
  if (!companyId) return json({ success: false, message: 'Company is required' }, 400);
  const logs: DeviceLog[] = Array.isArray(body.logs) ? body.logs : [];
  if (!logs.length) return json({ success: false, message: 'No attendance logs supplied' }, 400);
  const fromDate = YMD.test(body.fromDate ?? '') ? body.fromDate : null;
  const toDate = YMD.test(body.toDate ?? '') ? body.toDate : null;
  const userIds: string[] | null = Array.isArray(body.userIds) && body.userIds.length ? body.userIds.map(String) : null;
  const dryRun = body.dryRun !== false;
  const device = { ip: body.device?.ip ?? null, port: body.device?.port ?? null, serial: body.device?.serial ?? null };

  try {
    const result = await importLogs({
      companyId,
      logs,
      userIds,
      fromDate,
      toDate,
      dryRun,
      deviceId: device.ip || device.serial || 'find-device',
    });
    if (!dryRun) {
      await logDeviceEvent({
        companyId, ...device, event: 'IMPORT_LOGS', status: 'SUCCESS', createdBy: g.username,
        message: `Inserted ${result.inserted} punch(es) for ${result.perEmployee.length} employee(s) across ${result.affectedDays.length} day(s), ${result.attendanceRowsUpdated} day row(s) built; skipped ${result.skippedExisting} existing, ${result.skippedDuplicate} duplicate, ${result.skippedInvalid} invalid, ${result.skippedUnmatched} unmatched`,
      });
      if (result.unmappedUsers.length > 0) {
        const unmappedDetail = result.unmappedUsers
          .map(
            (u) =>
              `deviceUserId=${u.deviceUserId} companyId=${u.companyId} device=${u.deviceIds.join(',') || 'find-device'} dates=[${u.punchDates.join(',')}] reason=${u.reason}`
          )
          .join(' ; ');
        await logDeviceEvent({
          companyId, ...device, event: 'UNMAPPED_USER', status: 'INFO', createdBy: g.username,
          message: `UNMAPPED biometric users skipped: ${unmappedDetail}`,
        });
      }
    }
    return json({ success: true, dryRun, ...result });
  } catch (err) {
    const message = errorMessage(err);
    if (!dryRun) await logDeviceEvent({ companyId, ...device, event: 'IMPORT_LOGS', status: 'FAILED', message, createdBy: g.username });
    return json({ success: false, message: `Attendance import failed: ${message}` }, 500);
  }
}
