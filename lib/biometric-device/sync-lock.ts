import 'server-only';

export class SyncCancelledError extends Error {
  constructor(message = 'Biometric sync was cancelled.') {
    super(message);
    this.name = 'SyncCancelledError';
  }
}

const globalForSync = globalThis as typeof globalThis & {
  __biometricSyncControllers?: Map<number, AbortController>;
};

const activeCompanySyncControllers =
  globalForSync.__biometricSyncControllers ??
  (globalForSync.__biometricSyncControllers = new Map<number, AbortController>());

/**
 * Throws SyncCancelledError if the provided AbortSignal has been aborted.
 */
export function throwIfSyncAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new SyncCancelledError();
  }
}

/**
 * Races an async operation against an AbortSignal so slow device timeouts unwind immediately on cancel.
 */
export function raceWithSyncAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  throwIfSyncAborted(signal);
  if (!signal) return promise;

  // Prevent unhandled rejection if the underlying socket/process rejects after abort wins the race.
  promise.catch(() => {});

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new SyncCancelledError());
    };
    signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Acquires an exclusive sync AbortController for a company, or returns null if one is already running.
 */
export function acquireCompanySyncLock(
  companyId: number,
  externalSignal?: AbortSignal
): AbortController | null {
  if (activeCompanySyncControllers.has(companyId)) {
    return null;
  }

  const controller = new AbortController();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  activeCompanySyncControllers.set(companyId, controller);
  return controller;
}

/**
 * Signals cancellation for an active company sync if one is currently running.
 */
export function cancelCompanySyncLock(companyId: number): boolean {
  const controller = activeCompanySyncControllers.get(companyId);
  if (!controller) return false;
  controller.abort();
  return true;
}

/**
 * Releases the company sync lock only if the caller still owns the current controller instance.
 */
export function releaseCompanySyncLock(companyId: number, controller: AbortController): void {
  if (activeCompanySyncControllers.get(companyId) === controller) {
    activeCompanySyncControllers.delete(companyId);
  }
}

