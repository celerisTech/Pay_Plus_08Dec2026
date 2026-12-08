import { getActiveTenantDatabase } from './db';

declare global {
    var _ensuredSchemaKeys: Set<string> | undefined;
}

const ensuredKeys = (globalThis._ensuredSchemaKeys ??= new Set<string>());

/**
 * Runs a schema check once per server process per tenant database.
 * Marked done only if `fn` resolves, so a failed check is retried on the next call.
 */
export async function ensureOnce(name: string, fn: () => Promise<unknown>): Promise<void> {
    const activeDb = getActiveTenantDatabase() || process.env.DB_NAME || '';
    const key = `${activeDb}:${name}`;
    if (ensuredKeys.has(key)) return;
    await fn();
    ensuredKeys.add(key);
}
