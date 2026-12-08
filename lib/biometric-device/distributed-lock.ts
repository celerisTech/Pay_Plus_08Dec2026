import 'server-only';
import { AsyncLocalStorage } from 'async_hooks';
import pool from '@/lib/db';
import type { PoolConnection } from 'mysql2/promise';

declare global {
  var _zkHeldDistributedLocksStorage: AsyncLocalStorage<Map<string, PoolConnection>> | undefined;
}

const heldDistributedLocksStorage = (globalThis._zkHeldDistributedLocksStorage ??=
  new AsyncLocalStorage<Map<string, PoolConnection>>());

/**
 * Executes a function holding a MySQL named lock (GET_LOCK/RELEASE_LOCK)
 * on a dedicated database connection.
 *
 * Re-entrant within the same async execution context to avoid self-deadlocks,
 * and guaranteed to release on the exact same connection session.
 */
export async function withDistributedDeviceLock<T>(
  deviceIp: string,
  port: number,
  timeoutSeconds: number = 30,
  fn: (conn: PoolConnection) => Promise<T>
): Promise<T> {
  const safeIp = deviceIp.trim().replace(/[^a-zA-Z0-9_]/g, '_');
  const lockKey = `zk_device_${safeIp}_${port}`;

  const heldLocks = heldDistributedLocksStorage.getStore();
  const existingConn = heldLocks?.get(lockKey);
  if (existingConn) {
    return await fn(existingConn);
  }

  if (!pool) {
    throw new Error('Database pool is not initialized');
  }

  const conn: PoolConnection = await (pool as any).getConnection();
  let lockAcquired = false;

  try {
    const [rows]: any = await conn.query('SELECT GET_LOCK(?, ?) AS lockAcquired', [
      lockKey,
      timeoutSeconds,
    ]);

    if (!rows || Number(rows[0]?.lockAcquired) !== 1) {
      throw new Error(
        `Device ${deviceIp}:${port} is currently locked by another operation or instance. Lock timed out after ${timeoutSeconds}s.`
      );
    }

    lockAcquired = true;
    const nextHeld = new Map(heldLocks);
    nextHeld.set(lockKey, conn);
    return await heldDistributedLocksStorage.run(nextHeld, () => fn(conn));
  } finally {
    try {
      if (lockAcquired) {
        await conn.query('SELECT RELEASE_LOCK(?)', [lockKey]);
      }
    } catch (releaseErr) {
      console.warn(`[DistributedLock] Failed to release lock ${lockKey}:`, releaseErr);
    } finally {
      conn.release();
    }
  }
}

