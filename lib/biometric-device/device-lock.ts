import 'server-only';
import { AsyncLocalStorage } from 'async_hooks';
import { raceWithSyncAbort, throwIfSyncAborted } from './sync-lock';

declare global {
  var _zkDeviceLocks: Map<string, Promise<unknown>> | undefined;
  var _zkHeldDeviceLocksStorage: AsyncLocalStorage<Set<string>> | undefined;
}

const heldDeviceLocksStorage = (globalThis._zkHeldDeviceLocksStorage ??= new AsyncLocalStorage<Set<string>>());

/**
 * Serializes access to a single biometric terminal (`${ip}:${port}`) across
 * Sync, Test Link, and Find Device Inspect, since ZK terminals only serve
 * one session at a time. Re-entrant within the same async execution context
 * to prevent self-deadlocks (e.g., Probe/Backup calling inspectDevice).
 */
export async function withDeviceLock<T>(
  key: string,
  fn: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  throwIfSyncAborted(signal);

  const heldLocks = heldDeviceLocksStorage.getStore();
  if (heldLocks?.has(key)) {
    return await fn();
  }

  const locks = (globalThis._zkDeviceLocks ??= new Map<string, Promise<unknown>>());
  const prev = (locks.get(key) ?? Promise.resolve()).catch(() => undefined);

  let releaseSlot!: () => void;
  const slotPromise = new Promise<void>((resolve) => {
    releaseSlot = resolve;
  });
  const tail = prev.then(() => slotPromise);
  locks.set(key, tail);

  try {
    await raceWithSyncAbort(prev, signal);
    throwIfSyncAborted(signal);
    const nextHeld = new Set(heldLocks);
    nextHeld.add(key);
    return await heldDeviceLocksStorage.run(nextHeld, fn);
  } finally {
    releaseSlot();
    if (locks.get(key) === tail) {
      locks.delete(key);
    }
  }
}

