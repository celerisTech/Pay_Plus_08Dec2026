import pool from '@/lib/db';

export type SyncTimingStatus = 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface SyncTimingStartResult {
  syncId: number;
  syncDate: string;
  syncTime: string;
  prevSyncDate: string | null;
  prevSyncTime: string | null;
}

export interface TemporaryAttendanceInput {
  employeeId: string;
  punchDate: string;
  punchTime: string;
  punchType?: string | null;
  deviceId?: string | null;
}

let tablesEnsured = false;

/**
 * Ensures `sync_timing` and `attendance_temporary` exist in MySQL.
 */
export async function ensureStagingSyncTables(): Promise<void> {
  if (tablesEnsured) return;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS sync_timing (
      \`id\` int NOT NULL AUTO_INCREMENT,
      \`sync_type\` varchar(50) NOT NULL,
      \`sync_date\` date NOT NULL,
      \`sync_time\` time NOT NULL,
      \`created_by\` varchar(100) DEFAULT NULL,
      \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      KEY \`idx_sync_type\` (\`sync_type\`),
      KEY \`idx_sync_date_time\` (\`sync_date\`,\`sync_time\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS attendance_temporary (
      \`id\` int NOT NULL AUTO_INCREMENT,
      \`sync_id\` int NOT NULL,
      \`employee_ID\` varchar(50) NOT NULL,
      \`punch_date\` date NOT NULL,
      \`punch_time\` time NOT NULL,
      \`sync_date\` date NOT NULL,
      \`sync_time\` time NOT NULL,
      \`punch_type\` varchar(20) DEFAULT NULL,
      \`device_id\` varchar(50) DEFAULT NULL,
      \`created_by\` varchar(100) DEFAULT NULL,
      \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      KEY \`idx_sync_id\` (\`sync_id\`),
      KEY \`idx_emp_date\` (\`employee_ID\`,\`punch_date\`),
      KEY \`idx_sync_date\` (\`sync_date\`),
      KEY \`idx_punch_dt\` (\`punch_date\`,\`punch_time\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  tablesEnsured = true;
}

function formatLocalDateTime(now: Date): { date: string; time: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  return { date, time };
}

/**
 * Starts a new sync_timing record with status PROCESSING and returns the previous COMPLETED sync timestamp.
 */
export async function startSyncTiming(
  syncType: string,
  createdBy: string | null
): Promise<SyncTimingStartResult> {
  await ensureStagingSyncTables();

  const [prevRows]: any = await pool.query(
    `SELECT DATE_FORMAT(sync_date, '%Y-%m-%d') AS sync_date, TIME_FORMAT(sync_time, '%H:%i:%s') AS sync_time
     FROM sync_timing
     WHERE sync_type = ?
     ORDER BY id DESC
     LIMIT 1`,
    [syncType]
  );

  const prevSyncDate: string | null = prevRows?.[0]?.sync_date ?? null;
  const prevSyncTime: string | null = prevRows?.[0]?.sync_time ?? null;

  const { date: syncDate, time: syncTime } = formatLocalDateTime(new Date());

  const [insertRes]: any = await pool.query(
    `INSERT INTO sync_timing (sync_type, sync_date, sync_time, created_by)
     VALUES (?, ?, ?, ?)`,
    [syncType, syncDate, syncTime, createdBy]
  );

  return {
    syncId: Number(insertRes.insertId),
    syncDate,
    syncTime,
    prevSyncDate,
    prevSyncTime,
  };
}

/**
 * Removes previous temporary attendance records belonging to COMPLETED or FAILED syncs,
 * preserving any currently active PROCESSING syncs.
 */
export async function clearPreviousTempAttendance(activeSyncId: number): Promise<void> {
  await ensureStagingSyncTables();

  await pool.query(
    `DELETE FROM attendance_temporary WHERE sync_id <> ?`,
    [activeSyncId]
  );
}

/**
 * Bulk-inserts raw biometric punch records into attendance_temporary for the current sync_id.
 */
export async function stageTemporaryAttendance(
  syncId: number,
  syncDate: string,
  syncTime: string,
  createdBy: string | null,
  records: TemporaryAttendanceInput[]
): Promise<number> {
  if (!records.length) return 0;
  await ensureStagingSyncTables();

  const CHUNK_SIZE = 500;
  let inserted = 0;

  for (let i = 0; i < records.length; i += CHUNK_SIZE) {
    const chunk = records.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const values: any[] = [];
    for (const r of chunk) {
      values.push(
        syncId,
        String(r.employeeId || '').slice(0, 50),
        r.punchDate,
        r.punchTime,
        syncDate,
        syncTime,
        r.punchType ? String(r.punchType).slice(0, 20) : null,
        r.deviceId ? String(r.deviceId).slice(0, 50) : null,
        createdBy ? String(createdBy).slice(0, 100) : null
      );
    }

    await pool.query(
      `INSERT INTO attendance_temporary
       (sync_id, employee_ID, punch_date, punch_time, sync_date, sync_time, punch_type, device_id, created_by)
       VALUES ${placeholders}`,
      values
    );
    inserted += chunk.length;
  }

  return inserted;
}

/**
 * Updates the sync_timing record status to COMPLETED or FAILED.
 */
export async function completeSyncTiming(
  _syncId: number | null,
  _status: 'COMPLETED' | 'FAILED'
): Promise<void> {
  // status column removed from sync_timing per user request
}
