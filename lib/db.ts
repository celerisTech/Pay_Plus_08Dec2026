import mysql, { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { AsyncLocalStorage } from 'async_hooks';
import { getDbConfig } from './db-config';
import { syncSchemaWithConnection } from './schema-sync';

export type { RowDataPacket, ResultSetHeader };
export interface DBConnection {
    execute: <T = any>(sql: string, params?: any[]) => Promise<[T, any]>;
    query: <T = any>(sql: string, params?: any[]) => Promise<[T, any]>;
    beginTransaction: () => Promise<void>;
    commit: () => Promise<void>;
    rollback: () => Promise<void>;
    release: () => void;
}
// Database configuration dynamically loaded from env
export const dbConfig = getDbConfig();

interface DbStoreContext {
    database?: string;
    host?: string;
    port?: number;
    user?: string;
    password?: string;
}

declare global {
    var _dbAsyncStorage: AsyncLocalStorage<DbStoreContext> | undefined;
    var _mysqlPool: mysql.Pool | null;
    var _mysqlTenantPools: Map<string, mysql.Pool> | undefined;
    var _mysqlInitPromise: Promise<mysql.Pool | null> | null;
    var _mysqlSchemaInitialized: boolean | undefined;
    var _mysqlMigrationsRunning: boolean | undefined;
    var _mysqlMigrationsCompleted: boolean | undefined;
    var _mysqlSyncedDbs: Set<string> | undefined;
    var _mysqlSyncingDbs: Map<string, Promise<void>> | undefined;
    var _mysqlMigratedDbs: Set<string> | undefined;
    var _mysqlMigratingDbs: Map<string, Promise<void>> | undefined;
    var _fullDayHoursHarmonized: boolean | undefined;
    var _fullDayHoursHarmonizedDbs: Set<string> | undefined;
}

const dbAsyncStorage = (globalThis._dbAsyncStorage ??= new AsyncLocalStorage<DbStoreContext>());

export function runWithDatabase<T>(databaseOrContext: string | DbStoreContext, fn: () => Promise<T>): Promise<T> {
    const ctx: DbStoreContext = typeof databaseOrContext === 'string'
        ? { database: databaseOrContext }
        : databaseOrContext;
    const trimmedDb = ctx.database?.trim();
    if (!trimmedDb) {
        return fn();
    }
    return dbAsyncStorage.run({ ...ctx, database: trimmedDb }, fn);
}

/**
 * Binds a tenant database to the current async execution context (request-scoped only).
 * Never mutates process-wide global state.
 */
export function enterDatabaseContext(databaseOrContext: string | DbStoreContext): void {
    const ctx: DbStoreContext = typeof databaseOrContext === 'string'
        ? { database: databaseOrContext }
        : databaseOrContext;
    const trimmedDb = ctx.database?.trim();
    if (!trimmedDb) return;

    const baseConfig = getDbConfig();
    const effectiveHost = (ctx.host && ctx.host.trim()) ? ctx.host.trim() : baseConfig.host;
    if (effectiveHost !== 'localhost' && effectiveHost !== '127.0.0.1' && (trimmedDb === 'celeris_solutions' || !trimmedDb.startsWith('sreevathsan_'))) {
        return;
    }
    dbAsyncStorage.enterWith({ ...ctx, database: trimmedDb });
}

/**
 * @deprecated Use runWithDatabase(...) for explicit per-request tenant DB isolation.
 * Delegates to request-scoped AsyncLocalStorage without mutating global state.
 */
export function setActiveTenantDatabase(database: string) {
    if (database && typeof database === 'string' && database.trim()) {
        enterDatabaseContext(database);
    }
}

export function getActiveTenantDatabase(): string | undefined {
    const store = dbAsyncStorage.getStore();
    return store?.database;
}

function isPoolAlive(p: any): boolean {
    return Boolean(p && !p.__closing && !p._closed && !p.ended && !p.pool?._closed && !p.pool?.ended);
}

function getPoolDatabaseName(p: any): string | undefined {
    return p?.pool?.config?.connectionConfig?.database;
}

function schedulePoolClose(p: any) {
    if (!p || p.__closing || p._closed || p.ended || p.pool?._closed || p.pool?.ended) {
        return;
    }
    p.__closing = true;
    const deadline = Date.now() + 30000;
    const tryClose = () => {
        try {
            const rawPool = p.pool || p;
            const allCount = rawPool?._allConnections?.length ?? 0;
            const freeCount = rawPool?._freeConnections?.length ?? 0;
            // Wait for active checked-out connections to finish before tearing down the old pool
            if (allCount > freeCount && Date.now() < deadline) {
                const retryTimer = setTimeout(tryClose, 1000);
                if (typeof retryTimer.unref === 'function') {
                    retryTimer.unref();
                }
                return;
            }
            Promise.resolve(p.end()).catch(() => {});
        } catch {}
    };
    const timer = setTimeout(tryClose, 2000);
    if (typeof timer.unref === 'function') {
        timer.unref();
    }
}

let pool: mysql.Pool | null = globalThis._mysqlPool || null;
let initializationPromise: Promise<mysql.Pool | null> | null = globalThis._mysqlInitPromise || null;
let isResettingPool = false;

export async function resetDbPool(targetDb?: string, expectedPool?: mysql.Pool | null) {
    const tenantPools = globalThis._mysqlTenantPools;
    const poolsToClose = new Set<any>();

    if (targetDb) {
        if (expectedPool) {
            let matchesExpected = false;
            if (tenantPools) {
                for (const [key, tPool] of tenantPools.entries()) {
                    if ((key === targetDb || key.endsWith(`:${targetDb}`)) && (tPool === expectedPool || !isPoolAlive(tPool))) {
                        matchesExpected = true;
                        break;
                    }
                }
            }
            const activePool = pool || globalThis._mysqlPool;
            if (!matchesExpected && activePool && (activePool === expectedPool || (getPoolDatabaseName(activePool) === targetDb && !isPoolAlive(activePool)))) {
                matchesExpected = true;
            }
            if (!matchesExpected) {
                return;
            }
        }

        if (tenantPools) {
            for (const [key, tPool] of tenantPools.entries()) {
                if (key === targetDb || key.endsWith(`:${targetDb}`) || tPool === expectedPool || !isPoolAlive(tPool)) {
                    tenantPools.delete(key);
                    if (tPool) poolsToClose.add(tPool);
                }
            }
        }

        const activePool = pool || globalThis._mysqlPool;
        if (activePool && (
            poolsToClose.has(activePool) ||
            activePool === expectedPool ||
            getPoolDatabaseName(activePool) === targetDb ||
            !isPoolAlive(activePool)
        )) {
            pool = null;
            globalThis._mysqlPool = null;
            initializationPromise = null;
            globalThis._mysqlInitPromise = null;
            poolsToClose.add(activePool);
        }

        for (const p of poolsToClose) {
            schedulePoolClose(p);
        }
        return;
    }

    if (isResettingPool) return;
    isResettingPool = true;
    try {
        const activePool = pool || globalThis._mysqlPool;
        if (expectedPool) {
            let matchesExpected = Boolean(activePool && (activePool === expectedPool || !isPoolAlive(activePool)));
            if (!matchesExpected && tenantPools) {
                for (const tPool of tenantPools.values()) {
                    if (tPool === expectedPool || !isPoolAlive(tPool)) {
                        matchesExpected = true;
                        break;
                    }
                }
            }
            if (!matchesExpected) {
                return;
            }
        }

        pool = null;
        globalThis._mysqlPool = null;
        initializationPromise = null;
        globalThis._mysqlInitPromise = null;
        if (activePool) {
            poolsToClose.add(activePool);
        }
        if (tenantPools) {
            for (const [key, tPool] of tenantPools.entries()) {
                tenantPools.delete(key);
                if (tPool) poolsToClose.add(tPool);
            }
        }
        for (const p of poolsToClose) {
            schedulePoolClose(p);
        }
    } finally {
        isResettingPool = false;
    }
}

async function getPool(explicitDbName?: string): Promise<mysql.Pool | null> {
    if (typeof window !== 'undefined') return null;

    const store = dbAsyncStorage.getStore();
    let targetDb = explicitDbName || store?.database;
    const baseConfig = getDbConfig();
    const effectiveHost = (store?.host && store.host.trim()) ? store.host.trim() : baseConfig.host;
    const effectivePort = store?.port ?? baseConfig.port;
    const effectiveUser = (store?.user && store.user.trim()) ? store.user.trim() : baseConfig.user;
    const effectivePassword = store?.password !== undefined ? store.password : baseConfig.password;

    // Guard: If connecting to remote host, reject local-only databases like 'celeris_solutions'
    if (effectiveHost !== 'localhost' && effectiveHost !== '127.0.0.1') {
        if (!targetDb || targetDb === 'celeris_solutions' || !targetDb.startsWith('sreevathsan_')) {
            targetDb = baseConfig.database;
        }
    }

    const effectiveDb = (targetDb && targetDb.trim()) ? targetDb.trim() : baseConfig.database;
    const poolKey = `${effectiveHost}:${effectivePort}:${effectiveUser}:${effectiveDb}`;

    const tenantPools = (globalThis._mysqlTenantPools ??= new Map<string, mysql.Pool>());

    if (tenantPools.has(poolKey)) {
        const cached = tenantPools.get(poolKey)!;
        if (isPoolAlive(cached)) return cached;
        tenantPools.delete(poolKey);
    }

    const isDefaultPool = effectiveDb === baseConfig.database && effectiveHost === baseConfig.host && effectiveUser === baseConfig.user;
    if (!targetDb || isDefaultPool) {
        const candidatePool = globalThis._mysqlPool || pool;
        if (isPoolAlive(candidatePool) && getPoolDatabaseName(candidatePool) === effectiveDb) {
            pool = candidatePool;
            tenantPools.set(poolKey, candidatePool!);
            return candidatePool;
        }
        if (candidatePool && !isPoolAlive(candidatePool)) {
            if (pool === candidatePool) pool = null;
            if (globalThis._mysqlPool === candidatePool) globalThis._mysqlPool = null;
        }
    }

    const currentConfig = {
        ...baseConfig,
        host: effectiveHost,
        port: effectivePort,
        user: effectiveUser,
        password: effectivePassword,
        database: effectiveDb,
    };

    const newPool = mysql.createPool(currentConfig);

    tenantPools.set(poolKey, newPool);
    if (!targetDb || isDefaultPool) {
        pool = newPool;
        globalThis._mysqlPool = pool;
    }

    // Trigger per-database schema sync & background migrations once per database per server instance
    const syncedDbs = (globalThis._mysqlSyncedDbs ??= new Set<string>());
    const syncingDbs = (globalThis._mysqlSyncingDbs ??= new Map<string, Promise<void>>());
    if (!syncedDbs.has(poolKey) && !syncingDbs.has(poolKey)) {
        ensurePoolSchemaSynced(newPool, poolKey, currentConfig, !targetDb || isDefaultPool).catch((err) => {
            console.warn(`[MySQL] Background schema sync notice for '${currentConfig.database}':`, err?.message || err);
        });
    }

    return newPool;
}

function resolveEffectivePoolContext(explicitDbName?: string) {
    const store = dbAsyncStorage.getStore();
    let targetDb = explicitDbName || store?.database;
    const baseConfig = getDbConfig();
    const effectiveHost = (store?.host && store.host.trim()) ? store.host.trim() : baseConfig.host;
    const effectivePort = store?.port ?? baseConfig.port;
    const effectiveUser = (store?.user && store.user.trim()) ? store.user.trim() : baseConfig.user;
    const effectivePassword = store?.password !== undefined ? store.password : baseConfig.password;

    if (effectiveHost !== 'localhost' && effectiveHost !== '127.0.0.1') {
        if (!targetDb || targetDb === 'celeris_solutions' || !targetDb.startsWith('sreevathsan_')) {
            targetDb = baseConfig.database;
        }
    }

    const effectiveDb = (targetDb && targetDb.trim()) ? targetDb.trim() : baseConfig.database;
    const poolKey = `${effectiveHost}:${effectivePort}:${effectiveUser}:${effectiveDb}`;
    const isDefaultPool = effectiveDb === baseConfig.database && effectiveHost === baseConfig.host && effectiveUser === baseConfig.user;

    return {
        poolKey,
        createDbIfMissing: !targetDb || isDefaultPool,
        config: {
            ...baseConfig,
            host: effectiveHost,
            port: effectivePort,
            user: effectiveUser,
            password: effectivePassword,
            database: effectiveDb,
        },
    };
}

async function ensurePoolSchemaSynced(
    targetPool: mysql.Pool,
    poolKey: string,
    config: { host: string; port: number; user: string; password?: string; database: string },
    createDbIfMissing: boolean
): Promise<void> {
    const syncedDbs = (globalThis._mysqlSyncedDbs ??= new Set<string>());
    if (syncedDbs.has(poolKey)) return;

    const syncingDbs = (globalThis._mysqlSyncingDbs ??= new Map<string, Promise<void>>());
    const existingPromise = syncingDbs.get(poolKey);
    if (existingPromise) {
        await existingPromise;
        return;
    }

    const syncPromise = (async () => {
        try {
            if (createDbIfMissing && config.database && config.database.trim() !== '') {
                try {
                    const tempConnection = await mysql.createConnection({
                        host: config.host,
                        port: config.port,
                        user: config.user,
                        password: config.password,
                        connectTimeout: 30000,
                    });
                    try {
                        await tempConnection.query(`CREATE DATABASE IF NOT EXISTS \`${config.database}\``);
                    } finally {
                        await tempConnection.end();
                    }
                } catch (createDbErr: any) {
                    console.warn(`[MySQL] Database ensure notice for '${config.database}':`, createDbErr?.message || createDbErr);
                }
            }

            const conn = await targetPool.getConnection();
            try {
                // Ensure License Registry exists (non-unique hash so renewals insert fresh history rows)
                await conn.query(`
                    CREATE TABLE IF NOT EXISTS pr_license_registry (
                        pr_license_id INT PRIMARY KEY AUTO_INCREMENT,
                        pr_company_id INT NULL,
                        pr_license_key VARCHAR(255),
                        pr_license_hash VARCHAR(255),
                        pr_machine_id VARCHAR(255),
                        pr_start_date DATETIME DEFAULT CURRENT_TIMESTAMP,
                        pr_expiry_date DATETIME,
                        pr_validation_days INT NULL,
                        pr_is_active TINYINT DEFAULT 1,
                        pr_recovery_pin INT NULL,
                        pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                    )
                `);

                // Create any missing tables & add any missing columns defined in MYSQL_SCHEMA
                await syncSchemaWithConnection(conn, config.database);
            } finally {
                conn.release();
            }

            // Run targeted column migrations, data fixes, and performance indexes for this DB
            await runBackgroundMigrations(targetPool, poolKey);
            syncedDbs.add(poolKey);
        } catch (initErr: any) {
            console.error(`[MySQL] Error syncing schema for '${config.database}':`, initErr?.message || initErr);
            throw initErr;
        } finally {
            syncingDbs.delete(poolKey);
        }
    })();

    syncingDbs.set(poolKey, syncPromise);
    await syncPromise;
}

/**
 * Synchronizes missing tables and columns from `MYSQL_SCHEMA` for the given tenant DB (or active context).
 * Safe to call on every login or company switch: cached per database per server instance.
 */
export async function ensureTenantSchemaSynced(databaseOrContext?: string | DbStoreContext | null): Promise<void> {
    if (typeof window !== 'undefined') return;

    const runSync = async () => {
        const { poolKey, createDbIfMissing, config } = resolveEffectivePoolContext();
        const targetPool = await getPool();
        if (!targetPool) return;
        await ensurePoolSchemaSynced(targetPool, poolKey, config, createDbIfMissing);
    };

    if (databaseOrContext) {
        await runWithDatabase(databaseOrContext, runSync);
    } else {
        await runSync();
    }
}

/**
 * Background migration worker that verifies columns and non-critical auxiliary tables
 * Runs once per database per server instance without blocking unrelated tenants.
 */
async function runBackgroundMigrations(migrationPool: mysql.Pool, dbMigrationKey = 'default') {
    const migratedDbs = (globalThis._mysqlMigratedDbs ??= new Set<string>());
    if (migratedDbs.has(dbMigrationKey)) return;

    const migratingDbs = (globalThis._mysqlMigratingDbs ??= new Map<string, Promise<void>>());
    const inFlight = migratingDbs.get(dbMigrationKey);
    if (inFlight) {
        await inFlight;
        return;
    }

    const migrationPromise = (async () => {
    try {
        const conn = await migrationPool.getConnection();
        try {
            // Ensure pr_biometric_device_backups table exists
            await conn.query(`
                CREATE TABLE IF NOT EXISTS pr_biometric_device_backups (
                  \`id\` int NOT NULL AUTO_INCREMENT,
                  \`pr_company_id\` int NOT NULL,
                  \`device_ip\` varchar(50) NOT NULL,
                  \`device_port\` int NOT NULL DEFAULT 4370,
                  \`backup_timestamp\` datetime DEFAULT CURRENT_TIMESTAMP,
                  \`total_users\` int DEFAULT 0,
                  \`total_logs\` int DEFAULT 0,
                  \`total_templates\` int DEFAULT 0,
                  \`backup_payload\` longtext NOT NULL,
                  \`encryption_algorithm\` varchar(50) DEFAULT 'aes-256-gcm',
                  \`algorithm_version\` varchar(50) DEFAULT NULL,
                  \`key_version\` varchar(20) DEFAULT 'v2',
                  \`checksum\` varchar(64) NOT NULL,
                  \`backup_status\` enum('SUCCESS','PARTIAL','FAILED') DEFAULT 'SUCCESS',
                  \`created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
                  PRIMARY KEY (\`id\`),
                  KEY \`idx_bio_backup\` (\`pr_company_id\`, \`device_ip\`, \`backup_timestamp\`)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
            `);

            // Ensure pr_biometric_resync_runs table exists
            await conn.query(`
                CREATE TABLE IF NOT EXISTS pr_biometric_resync_runs (
                  \`id\` int NOT NULL AUTO_INCREMENT,
                  \`pr_company_id\` int NOT NULL,
                  \`device_ip\` varchar(50) NOT NULL,
                  \`backup_id\` int DEFAULT NULL,
                  \`current_phase\` enum('IDLE','PROBING','BACKING_UP','COMPLETED','FAILED') DEFAULT 'IDLE',
                  \`execution_status\` enum('PENDING','RUNNING','SUCCESS','FAILED') DEFAULT 'PENDING',
                  \`total_steps\` int DEFAULT 2,
                  \`completed_steps\` int DEFAULT 0,
                  \`error_message\` text DEFAULT NULL,
                  \`started_at\` datetime DEFAULT CURRENT_TIMESTAMP,
                  \`completed_at\` datetime DEFAULT NULL,
                  \`created_at\` datetime DEFAULT CURRENT_TIMESTAMP,
                  PRIMARY KEY (\`id\`),
                  KEY \`idx_resync_runs\` (\`pr_company_id\`, \`device_ip\`)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
            `);

            // Ensure pr_license_registry allows multiple history rows (drop legacy UNIQUE index on pr_license_hash)
            try {
                const [licUniqueIdx]: any = await conn.query(
                    "SHOW INDEX FROM pr_license_registry WHERE Column_name = 'pr_license_hash' AND Non_unique = 0"
                );
                for (const idxRow of licUniqueIdx || []) {
                    if (idxRow.Key_name && idxRow.Key_name !== 'PRIMARY') {
                        await conn.query(`ALTER TABLE pr_license_registry DROP INDEX \`${idxRow.Key_name}\``);
                    }
                }
            } catch { /* ignore if table/index absent */ }

            // Ensure pr_leave_duration column exists in pr_leave_request
            const [leaveDurationCols]: any = await conn.query("SHOW COLUMNS FROM pr_leave_request LIKE 'pr_leave_duration'");
            if (leaveDurationCols.length === 0) {
                console.log('[MySQL] Adding pr_leave_duration column to pr_leave_request...');
                await conn.query("ALTER TABLE pr_leave_request ADD COLUMN pr_leave_duration VARCHAR(50) DEFAULT 'Full Day' AFTER pr_total_days");
                console.log('[MySQL] Added pr_leave_duration column successfully.');
            }

            // Ensure pr_approver_role column exists in pr_leave_request
            const [approverRoleCols]: any = await conn.query("SHOW COLUMNS FROM pr_leave_request LIKE 'pr_approver_role'");
            if (approverRoleCols.length === 0) {
                console.log('[MySQL] Adding pr_approver_role column to pr_leave_request...');
                await conn.query("ALTER TABLE pr_leave_request ADD COLUMN pr_approver_role VARCHAR(50) DEFAULT NULL AFTER pr_approved_by");
                console.log('[MySQL] Added pr_approver_role column successfully.');
            }

            // Ensure pr_employee_name column exists in pr_leave_request
            const [empNameCols]: any = await conn.query("SHOW COLUMNS FROM pr_leave_request LIKE 'pr_employee_name'");
            if (empNameCols.length === 0) {
                console.log('[MySQL] Adding pr_employee_name column to pr_leave_request...');
                await conn.query("ALTER TABLE pr_leave_request ADD COLUMN pr_employee_name VARCHAR(255) DEFAULT NULL AFTER pr_employee_id");
                console.log('[MySQL] Added pr_employee_name column successfully.');
            }

            // Ensure pr_pf_amount column exists in pr_salary_structure
            const [pfAmountCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_pf_amount'");
            if (pfAmountCols.length === 0) {
                console.log('[MySQL] Adding pr_pf_amount column to pr_salary_structure...');
                await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_pf_amount DECIMAL(10,2) DEFAULT 0.00 AFTER pr_pf_percent");
                console.log('[MySQL] Added pr_pf_amount column successfully. Running data migration...');

                // Copy existing pr_pf_percent data to pr_pf_amount once
                const [updateResult]: any = await conn.query(
                    "UPDATE pr_salary_structure SET pr_pf_amount = pr_pf_percent WHERE (pr_pf_amount IS NULL OR pr_pf_amount = 0.00) AND pr_pf_percent > 0"
                );
                console.log(`[MySQL] Migrated ${updateResult.affectedRows} rows from pr_pf_percent to pr_pf_amount.`);
            }

            // Ensure pr_pf_include_attendance column exists in pr_salary_structure
                    const [pfIncludeAttendanceCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_pf_include_attendance'");
                    if (pfIncludeAttendanceCols.length === 0) {
                        console.log('[MySQL] Adding pr_pf_include_attendance column to pr_salary_structure...');
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_pf_include_attendance TINYINT DEFAULT 1 AFTER pr_pf_amount");
                        console.log('[MySQL] Added pr_pf_include_attendance column successfully.');
                    }

                    // Ensure pr_esi_include_attendance column exists in pr_salary_structure
                    const [esiIncludeAttendanceCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_esi_include_attendance'");
                    if (esiIncludeAttendanceCols.length === 0) {
                        console.log('[MySQL] Adding pr_esi_include_attendance column to pr_salary_structure...');
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_esi_include_attendance TINYINT DEFAULT 1 AFTER pr_esi_percent");
                        console.log('[MySQL] Added pr_esi_include_attendance column successfully.');
                    }

                    // Ensure pr_tds column exists in pr_salary_structure
                    const [tdsCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_tds'");
                    if (tdsCols.length === 0) {
                        console.log('[MySQL] Adding pr_tds column to pr_salary_structure...');
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_tds DECIMAL(10,2) DEFAULT 0.00 AFTER pr_professional_tax");
                        console.log('[MySQL] Added pr_tds column successfully.');
                    }

                    // Ensure pr_total_amount exists in pr_employee_itd
                    try {
                        const [itdTotalCols]: any = await conn.query("SHOW COLUMNS FROM pr_employee_itd LIKE 'pr_total_amount'");
                        if (itdTotalCols.length === 0) {
                            console.log('[MySQL] Adding pr_total_amount column to pr_employee_itd...');
                            await conn.query("ALTER TABLE pr_employee_itd ADD COLUMN pr_total_amount DECIMAL(12,2) DEFAULT 0.00 AFTER pr_other_deductions");
                            await conn.query("UPDATE pr_employee_itd SET pr_total_amount = (COALESCE(pr_80c_amount,0) + COALESCE(pr_80d_amount,0) + COALESCE(pr_hra_amount,0) + COALESCE(pr_lta_amount,0) + COALESCE(pr_other_deductions,0))");
                            console.log('[MySQL] Added pr_total_amount column successfully.');
                        }
                    } catch (e: any) {
                        console.log('[MySQL] Note: pr_employee_itd check skipped or table not yet created:', e?.message);
                    }

                    // Ensure pr_conveyance_percent and pr_medical_percent exist in pr_salary_structure
                    const [convCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_conveyance_percent'");
                    if (convCols.length === 0) {
                        console.log('[MySQL] Adding pr_conveyance_percent and pr_medical_percent to pr_salary_structure...');
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_conveyance_percent DECIMAL(5,2) DEFAULT 5.00 AFTER pr_hra_percent");
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_medical_percent DECIMAL(5,2) DEFAULT 5.00 AFTER pr_conveyance_percent");
                        console.log('[MySQL] Added pr_conveyance_percent and pr_medical_percent successfully.');
                    }

                    // Ensure pr_deduction_basis exists in pr_salary_structure
                    const [dedBasisCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_deduction_basis'");
                    if (dedBasisCols.length === 0) {
                        console.log('[MySQL] Adding pr_deduction_basis to pr_salary_structure...');
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_deduction_basis VARCHAR(20) DEFAULT 'TOTAL_SALARY' AFTER pr_tax_regime");
                        console.log('[MySQL] Added pr_deduction_basis successfully.');
                    }

                    // Ensure pr_has_components_division and rate columns exist in pr_salary_structure
                    const [compDivCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_has_components_division'");
                    if (compDivCols.length === 0) {
                        console.log('[MySQL] Adding pr_has_components_division and rate columns to pr_salary_structure...');
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_has_components_division TINYINT DEFAULT 1 AFTER pr_deduction_basis");
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_daily_rate DECIMAL(10,2) DEFAULT NULL AFTER pr_has_components_division");
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_hourly_rate DECIMAL(10,2) DEFAULT NULL AFTER pr_daily_rate");
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_weekly_rate DECIMAL(10,2) DEFAULT NULL AFTER pr_hourly_rate");
                        console.log('[MySQL] Added pr_has_components_division and rate columns successfully.');
                    }

                    // Ensure working schedule columns exist in pr_salary_structure
                    const [schedCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_working_days_per_week'");
                    if (schedCols.length === 0) {
                        console.log('[MySQL] Adding working schedule columns to pr_salary_structure...');
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_working_days_per_week INT DEFAULT 6 AFTER pr_weekly_rate");
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_weekly_off_day VARCHAR(20) DEFAULT 'Sunday' AFTER pr_working_days_per_week");
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_working_hours_per_day DECIMAL(4,2) DEFAULT 9.00 AFTER pr_weekly_off_day");
                        console.log('[MySQL] Added working schedule columns successfully.');
                    }

                    // Ensure pr_salary_type column exists in pr_salary_structure
                    const [salaryTypeCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_salary_type'");
                    if (salaryTypeCols.length === 0) {
                        console.log('[MySQL] Adding pr_salary_type column to pr_salary_structure...');
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_salary_type VARCHAR(20) DEFAULT 'MONTHLY' AFTER pr_is_active");
                        console.log('[MySQL] Added pr_salary_type column successfully.');
                    }

                    // Ensure pr_ot_applicable and pr_ot_rate_per_hour exist in pr_salary_structure
                    const [otAppCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_ot_applicable'");
                    if (otAppCols.length === 0) {
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_ot_applicable VARCHAR(10) DEFAULT 'NO' AFTER pr_salary_type");
                    }
                    const [otRateCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_ot_rate_per_hour'");
                    if (otRateCols.length === 0) {
                        await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_ot_rate_per_hour DECIMAL(10,2) DEFAULT '0.00' AFTER pr_ot_applicable");
                    }

                    // Ensure pr_conveyance and pr_medical exist in pr_payroll
                    const [convPayrollCols]: any = await conn.query("SHOW COLUMNS FROM pr_payroll LIKE 'pr_conveyance'");
                    if (convPayrollCols.length === 0) {
                        console.log('[MySQL] Adding pr_conveyance and pr_medical to pr_payroll...');
                        await conn.query("ALTER TABLE pr_payroll ADD COLUMN pr_conveyance DECIMAL(12,2) DEFAULT 0.00 AFTER pr_hra");
                        await conn.query("ALTER TABLE pr_payroll ADD COLUMN pr_medical DECIMAL(12,2) DEFAULT 0.00 AFTER pr_conveyance");
                        console.log('[MySQL] Added pr_conveyance and pr_medical to pr_payroll successfully.');
                    }

                    // Ensure pr_deduction_basis exists in pr_payroll
                    const [dedBasisPayrollCols]: any = await conn.query("SHOW COLUMNS FROM pr_payroll LIKE 'pr_deduction_basis'");
                    if (dedBasisPayrollCols.length === 0) {
                        console.log('[MySQL] Adding pr_deduction_basis to pr_payroll...');
                        await conn.query("ALTER TABLE pr_payroll ADD COLUMN pr_deduction_basis VARCHAR(20) DEFAULT 'TOTAL_SALARY' AFTER pr_payroll_type");
                        console.log('[MySQL] Added pr_deduction_basis to pr_payroll successfully.');
                    }

                    // Ensure pr_esi_limit and pr_esi_employer_percent columns exist in pr_company_master
                    const [esiLimitCols]: any = await conn.query("SHOW COLUMNS FROM pr_company_master LIKE 'pr_esi_limit'");
                    if (esiLimitCols.length === 0) {
                        console.log('[MySQL] Adding pr_esi_limit and pr_esi_employer_percent columns to pr_company_master...');
                        await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_esi_limit DECIMAL(10,2) DEFAULT 21000.00 AFTER pr_esi_number");
                        await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_esi_employer_percent DECIMAL(5,2) DEFAULT 3.25 AFTER pr_esi_limit");
                        console.log('[MySQL] Added ESI dynamic columns successfully.');
                    }

                    // Ensure pr_salary_calculation_basis column exists in pr_company_master
                    const [basisCols]: any = await conn.query("SHOW COLUMNS FROM pr_company_master LIKE 'pr_salary_calculation_basis'");
                    if (basisCols.length === 0) {
                        console.log('[MySQL] Adding pr_salary_calculation_basis column to pr_company_master...');
                        await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_salary_calculation_basis VARCHAR(50) DEFAULT 'calendar_days' AFTER pr_working_days_per_month");
                        console.log('[MySQL] Added pr_salary_calculation_basis column successfully.');
                    }

                    // Ensure pr_auto_sunday_week_off column exists and defaults to 0 (OFF) in pr_company_master
                    await ensureCompanyAutoSundayCol(conn);
                    await ensureCompanyRoundingCol(conn);
                    await ensureCompanySalaryPrepCols(conn);
                    await ensureSalaryPreparationTable(conn);

                    // Ensure pr_ot_interval_minutes column exists in pr_overtime_rules
                    const [otIntervalCols]: any = await conn.query("SHOW COLUMNS FROM pr_overtime_rules LIKE 'pr_ot_interval_minutes'");
                    if (otIntervalCols.length === 0) {
                        console.log('[MySQL] Adding pr_ot_interval_minutes column to pr_overtime_rules...');
                        await conn.query("ALTER TABLE pr_overtime_rules ADD COLUMN pr_ot_interval_minutes INT DEFAULT NULL AFTER pr_approval_required");
                        console.log('[MySQL] Added pr_ot_interval_minutes column successfully.');
                    }

                    // Ensure pr_ot_applicable column exists in pr_overtime_rules
                    const [otApplicableCols]: any = await conn.query("SHOW COLUMNS FROM pr_overtime_rules LIKE 'pr_ot_applicable'");
                    if (otApplicableCols.length === 0) {
                        console.log('[MySQL] Adding pr_ot_applicable column to pr_overtime_rules...');
                        await conn.query("ALTER TABLE pr_overtime_rules ADD COLUMN pr_ot_applicable VARCHAR(10) DEFAULT 'YES' AFTER pr_employee_id");
                        console.log('[MySQL] Added pr_ot_applicable column successfully.');
                    }

                    // Ensure pr_is_active column exists in pr_overtime_rules
                    const [otIsActiveCols]: any = await conn.query("SHOW COLUMNS FROM pr_overtime_rules LIKE 'pr_is_active'");
                    if (otIsActiveCols.length === 0) {
                        console.log('[MySQL] Adding pr_is_active column to pr_overtime_rules...');
                        await conn.query("ALTER TABLE pr_overtime_rules ADD COLUMN pr_is_active TINYINT(1) DEFAULT 1 AFTER pr_ot_applicable");
                        console.log('[MySQL] Added pr_is_active column successfully.');
                    }

                    // Ensure pr_ot_date column exists in pr_employee_master
                    const [empOtDateCols]: any = await conn.query("SHOW COLUMNS FROM pr_employee_master LIKE 'pr_ot_date'");
                    if (empOtDateCols.length === 0) {
                        console.log('[MySQL] Adding pr_ot_date column to pr_employee_master...');
                        await conn.query("ALTER TABLE pr_employee_master ADD COLUMN pr_ot_date DATE DEFAULT NULL AFTER pr_ot_applicable");
                        console.log('[MySQL] Added pr_ot_date column successfully.');
                    }

                    // Ensure Saturday short day columns exist in pr_shift_master
                    const [satCols]: any = await conn.query("SHOW COLUMNS FROM pr_shift_master LIKE 'pr_is_saturday_short_day'");
                    if (satCols.length === 0) {
                        console.log('[MySQL] Adding Saturday short day columns to pr_shift_master...');
                        await conn.query(`
                            ALTER TABLE pr_shift_master
                            ADD COLUMN pr_is_saturday_short_day TINYINT(1) DEFAULT 0,
                            ADD COLUMN pr_saturday_start_time VARCHAR(20) DEFAULT NULL,
                            ADD COLUMN pr_saturday_end_time VARCHAR(20) DEFAULT NULL,
                            ADD COLUMN pr_saturday_break_minutes INT DEFAULT NULL,
                            ADD COLUMN pr_saturday_grace_in_minutes INT DEFAULT NULL,
                            ADD COLUMN pr_saturday_grace_out_minutes INT DEFAULT NULL,
                            ADD COLUMN pr_saturday_full_day_hours DECIMAL(4,2) DEFAULT NULL
                        `);
                        console.log('[MySQL] Added Saturday short day columns successfully.');
                    }

                    // Ensure pr_short_days column exists in pr_shift_master for custom short-day weekday selection
                    const [shortDaysCols]: any = await conn.query("SHOW COLUMNS FROM pr_shift_master LIKE 'pr_short_days'");
                    if (shortDaysCols.length === 0) {
                        console.log('[MySQL] Adding pr_short_days column to pr_shift_master...');
                        await conn.query("ALTER TABLE pr_shift_master ADD COLUMN pr_short_days VARCHAR(50) DEFAULT NULL");
                        console.log('[MySQL] Added pr_short_days column successfully.');
                    }

                    // Ensure password update columns exist in pr_users (check each column independently)
                    const [pwdColRows] = await conn.query<RowDataPacket[]>("SHOW COLUMNS FROM pr_users");
                    const existingUserCols = new Set((pwdColRows || []).map((c) => String((c as { Field?: string }).Field || '').toLowerCase()));
                    const userPwdColumns: Array<[string, string]> = [
                        ['pr_password_update_status', 'VARCHAR(50) DEFAULT NULL'],
                        ['pr_password_update_requested_at', 'DATETIME DEFAULT NULL'],
                        ['pr_pending_password_hash', 'VARCHAR(255) DEFAULT NULL'],
                        ['pr_pending_plain_password', 'VARCHAR(255) DEFAULT NULL'],
                        ['pr_plain_password', 'VARCHAR(255) DEFAULT NULL'],
                    ];
                    const missingUserPwdCols = userPwdColumns.filter(([col]) => !existingUserCols.has(col));
                    if (missingUserPwdCols.length > 0) {
                        console.log('[MySQL] Adding missing password columns to pr_users:', missingUserPwdCols.map(([c]) => c).join(', '));
                        const alterClause = missingUserPwdCols.map(([col, def]) => `ADD COLUMN ${col} ${def}`).join(', ');
                        await conn.query(`ALTER TABLE pr_users ${alterClause}`);
                        console.log('[MySQL] Added password update columns successfully.');
                    }

                    // Ensure pr_device_access and pr_account_status exist in pr_users
                    try {
                        const [devCols]: any = await conn.query("SHOW COLUMNS FROM pr_users LIKE 'pr_device_access'");
                        if (devCols.length === 0) {
                            console.log('[MySQL] Adding pr_device_access column to pr_users...');
                            await conn.query("ALTER TABLE pr_users ADD COLUMN pr_device_access VARCHAR(100) DEFAULT 'MOBILE,DESKTOP'");
                            console.log('[MySQL] Added pr_device_access column successfully.');
                        }
                    } catch (devErr) {
                        console.warn('[MySQL] Background migration for pr_users.pr_device_access notice:', devErr);
                    }
                    try {
                        const [statusCols]: any = await conn.query("SHOW COLUMNS FROM pr_users LIKE 'pr_account_status'");
                        if (statusCols.length === 0) {
                            console.log('[MySQL] Adding pr_account_status column to pr_users...');
                            await conn.query("ALTER TABLE pr_users ADD COLUMN pr_account_status VARCHAR(50) DEFAULT NULL");
                            console.log('[MySQL] Added pr_account_status column successfully.');
                        }
                    } catch (statErr) {
                        console.warn('[MySQL] Background migration for pr_users.pr_account_status notice:', statErr);
                    }

                    // Ensure pr_file_path in pr_employee_documents is LONGTEXT for Base64 attachments
                    try {
                        const [docCols]: any = await conn.query("SHOW COLUMNS FROM pr_employee_documents LIKE 'pr_file_path'");
                        if (docCols.length > 0 && docCols[0].Type && docCols[0].Type.toLowerCase() !== 'longtext') {
                            console.log('[MySQL] Modifying pr_file_path in pr_employee_documents to LONGTEXT...');
                            await conn.query("ALTER TABLE pr_employee_documents MODIFY COLUMN pr_file_path LONGTEXT NULL");
                            console.log('[MySQL] Modified pr_file_path to LONGTEXT successfully.');
                        }
                    } catch (docErr) {
                        console.warn('[MySQL] Background migration for pr_employee_documents.pr_file_path notice:', docErr);
                    }

                    // Ensure OT detail columns exist in pr_payroll
                    const [otHoursCols]: any = await conn.query("SHOW COLUMNS FROM pr_payroll LIKE 'pr_ot_hours'");
                    if (otHoursCols.length === 0) {
                        console.log('[MySQL] Adding OT detail columns to pr_payroll...');
                        await conn.query("ALTER TABLE pr_payroll ADD COLUMN pr_ot_hours DECIMAL(10,2) DEFAULT 0.00 AFTER pr_ot_amount");
                        await conn.query("ALTER TABLE pr_payroll ADD COLUMN pr_ot_rate_per_hour DECIMAL(10,2) DEFAULT 0.00 AFTER pr_ot_hours");
                        await conn.query("ALTER TABLE pr_payroll ADD COLUMN pr_system_ot_hours DECIMAL(10,2) DEFAULT 0.00 AFTER pr_ot_rate_per_hour");
                        await conn.query("ALTER TABLE pr_payroll ADD COLUMN pr_system_ot_amount DECIMAL(12,2) DEFAULT 0.00 AFTER pr_system_ot_hours");
                        console.log('[MySQL] Added OT detail columns to pr_payroll successfully.');
                    }

                    // Ensure custom hours salary calculation columns exist in pr_employee_master
                    await ensureCustomHoursCols(conn);
                    await ensureBankCodeCol(conn);
                    await ensureCompanyBranchCodeCol(conn);
                    await ensureBankTypeCol(conn);
                    await ensureEsiPfColsInBankDetails(conn);
                    await ensurePayslipFormatColInCompany(conn);
                    await ensureSubcategoryIdCol(conn);
                    await ensureRolePermissionCols(conn);
                    await ensurePayrollCols(conn);     
                    await ensurePerformanceIndexes(conn);

                    // Ensure pr_attendance_sessions table exists
                    const [attendanceSessionsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_attendance_sessions'");
                    if (attendanceSessionsTable.length === 0) {
                        console.log('[MySQL] Creating pr_attendance_sessions table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_attendance_sessions (
                                pr_session_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_attendance_id INT NOT NULL,
                                pr_check_in VARCHAR(20),
                                pr_check_out VARCHAR(20),
                                pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                                FOREIGN KEY (pr_attendance_id) REFERENCES pr_attendance (pr_attendance_id) ON DELETE CASCADE
                            )
                        `);
                        console.log('[MySQL] Created pr_attendance_sessions table successfully.');
                    }


                    // Ensure payroll_split_history table exists
                    const [splitHistoryTable]: any = await conn.query("SHOW TABLES LIKE 'payroll_split_history'");
                    if (splitHistoryTable.length === 0) {
                        console.log('[MySQL] Creating payroll_split_history table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS payroll_split_history (
                                id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_employee_id INT NOT NULL,
                                pr_payroll_month VARCHAR(7) NOT NULL,
                                pr_split_1_amount DECIMAL(12,2) DEFAULT 0.00,
                                pr_split_2_amount DECIMAL(12,2) DEFAULT 0.00,
                                pr_split_1_percent DECIMAL(5,2) DEFAULT 0.00,
                                pr_split_2_percent DECIMAL(5,2) DEFAULT 0.00,
                                pr_split_amount DECIMAL(12,2) DEFAULT 0.00,
                                pr_remaining_amount DECIMAL(12,2) DEFAULT 0.00,
                                pr_net_salary DECIMAL(12,2) DEFAULT 0.00,
                                changed_by VARCHAR(100) DEFAULT NULL,
                                changed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                                KEY idx_payroll_split_history_emp (pr_employee_id)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                        `);
                        console.log('[MySQL] Created payroll_split_history table successfully.');
                    } else {
                        // Ensure columns exist on existing table
                        const [histSplitAmtCols]: any = await conn.query("SHOW COLUMNS FROM payroll_split_history LIKE 'pr_split_amount'");
                        if (histSplitAmtCols.length === 0) {
                            await conn.query("ALTER TABLE payroll_split_history ADD COLUMN pr_split_amount DECIMAL(12,2) DEFAULT 0.00 AFTER pr_split_2_percent");
                        }
                        const [histRemainingAmtCols]: any = await conn.query("SHOW COLUMNS FROM payroll_split_history LIKE 'pr_remaining_amount'");
                        if (histRemainingAmtCols.length === 0) {
                            await conn.query("ALTER TABLE payroll_split_history ADD COLUMN pr_remaining_amount DECIMAL(12,2) DEFAULT 0.00 AFTER pr_split_amount");
                        }
                    }

                    // Ensure pr_custom_deduction_amount column exists in pr_payroll
                    const [payCustomDeductCols]: any = await conn.query("SHOW COLUMNS FROM pr_payroll LIKE 'pr_custom_deduction_amount'");
                    if (payCustomDeductCols.length === 0) {
                        console.log('[MySQL] Adding pr_custom_deduction_amount column to pr_payroll...');
                        await conn.query("ALTER TABLE pr_payroll ADD COLUMN pr_custom_deduction_amount DECIMAL(12,2) DEFAULT 0.00 AFTER pr_incentive_amount");
                        console.log('[MySQL] Added pr_custom_deduction_amount column successfully.');
                    }
                    // Ensure pr_attendance_activity_logs table exists
                    const [activityLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_attendance_activity_logs'");
                    if (activityLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_attendance_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_attendance_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT,
                                module_name VARCHAR(100),
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type VARCHAR(20) NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                                FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id)
                            )
                        `);
                        console.log('[MySQL] Created pr_attendance_activity_logs table successfully.');
                    } else {
                        // Ensure module_name column exists in pr_attendance_activity_logs
                        const [moduleNameCols]: any = await conn.query("SHOW COLUMNS FROM pr_attendance_activity_logs LIKE 'module_name'");
                        if (moduleNameCols.length === 0) {
                            console.log('[MySQL] Adding module_name column to pr_attendance_activity_logs...');
                            await conn.query("ALTER TABLE pr_attendance_activity_logs ADD COLUMN module_name VARCHAR(100) AFTER pr_company_id");
                        }
                    }

                    // Ensure pr_deduction_type_master table exists
                    const [deductionTypeMasterTable]: any = await conn.query("SHOW TABLES LIKE 'pr_deduction_type_master'");
                    if (deductionTypeMasterTable.length === 0) {
                        console.log('[MySQL] Creating pr_deduction_type_master table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_deduction_type_master (
                              pr_deduction_type_id INT PRIMARY KEY AUTO_INCREMENT,
                              pr_company_id INT,
                              pr_deduction_type_code VARCHAR(50) NOT NULL,
                              pr_deduction_type_name VARCHAR(255) NOT NULL,
                              pr_description TEXT,
                              pr_is_active TINYINT DEFAULT 1,
                              pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                              pr_created_by VARCHAR(100),
                              pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                              pr_updated_by VARCHAR(100),
                              UNIQUE(pr_company_id, pr_deduction_type_code)
                            )
                        `);
                        console.log('[MySQL] Created pr_deduction_type_master table successfully.');
                    }

                    // Ensure pr_deduction table exists
                    const [deductionTable]: any = await conn.query("SHOW TABLES LIKE 'pr_deduction'");
                    if (deductionTable.length === 0) {
                        console.log('[MySQL] Creating pr_deduction table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_deduction (
                              pr_deduction_id INT PRIMARY KEY AUTO_INCREMENT,
                              pr_employee_id INT,
                              pr_deduction_type_id INT,
                              pr_deduction_month VARCHAR(7),
                              pr_deduction_amount DECIMAL(12,2),
                              pr_status VARCHAR(50),
                              pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                              pr_created_by VARCHAR(100),
                              pr_updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                              pr_updated_by VARCHAR(100),
                              pr_company_id INT NOT NULL,
                              pr_deduction_type VARCHAR(255),
                              pr_reason TEXT,
                              pr_approved_by VARCHAR(100),
                              pr_approved_at DATETIME,
                              pr_payroll_id INT,
                              FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id),
                              FOREIGN KEY (pr_deduction_type_id) REFERENCES pr_deduction_type_master (pr_deduction_type_id)
                            )
                        `);
                        console.log('[MySQL] Created pr_deduction table successfully.');
                    }
                    // Ensure pr_employee_transfer_history table exists before checking columns
                    const [transferHistoryTable]: any = await conn.query("SHOW TABLES LIKE 'pr_employee_transfer_history'");
                    if (transferHistoryTable.length === 0) {
                        console.log('[MySQL] Creating pr_employee_transfer_history table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_employee_transfer_history (
                                pr_transfer_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NOT NULL,
                                pr_transfer_date DATE NOT NULL,
                                pr_transfer_to_date DATE DEFAULT NULL,
                                pr_from_department_id INT DEFAULT NULL,
                                pr_to_department_id INT DEFAULT NULL,
                                pr_from_subcategory_id INT DEFAULT NULL,
                                pr_to_subcategory_id INT DEFAULT NULL,
                                pr_from_designation_id INT DEFAULT NULL,
                                pr_to_designation_id INT DEFAULT NULL,
                                pr_from_shift_id INT DEFAULT NULL,
                                pr_to_shift_id INT DEFAULT NULL,
                                pr_reason TEXT,
                                pr_created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                                pr_created_by VARCHAR(100) DEFAULT NULL,
                                INDEX (pr_company_id),
                                INDEX (pr_employee_id),
                                FOREIGN KEY (pr_company_id) REFERENCES pr_company_master (pr_company_id),
                                FOREIGN KEY (pr_employee_id) REFERENCES pr_employee_master (id)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                        `);
                        console.log('[MySQL] Created pr_employee_transfer_history table successfully.');
                    } else {
                        // Ensure pr_from_subcategory_id and pr_to_subcategory_id columns exist in pr_employee_transfer_history
                        const [transferHistoryCols]: any = await conn.query("SHOW COLUMNS FROM pr_employee_transfer_history");
                        const hasFromSub = transferHistoryCols.some((col: any) => col.Field === 'pr_from_subcategory_id');
                        const hasToSub = transferHistoryCols.some((col: any) => col.Field === 'pr_to_subcategory_id');
                        if (!hasFromSub || !hasToSub) {
                            console.log('[MySQL] Adding subcategory columns to pr_employee_transfer_history...');
                            await conn.query(`
                                ALTER TABLE pr_employee_transfer_history 
                                ADD COLUMN pr_from_subcategory_id INT DEFAULT NULL AFTER pr_to_department_id,
                                ADD COLUMN pr_to_subcategory_id INT DEFAULT NULL AFTER pr_from_subcategory_id
                            `);
                            console.log('[MySQL] Columns added successfully.');
                        }
                    }

                    // Ensure pr_employee_transfer_history_activity_logs table exists
                    const [transferHistoryLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_employee_transfer_history_activity_logs'");
                    if (transferHistoryLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_employee_transfer_history_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_employee_transfer_history_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                        console.log('[MySQL] Created pr_employee_transfer_history_activity_logs table successfully.');
                    }

                    // Ensure pr_department_subcategory_master_activity_logs table exists
                    const [deptSubcatLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_department_subcategory_master_activity_logs'");
                    if (deptSubcatLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_department_subcategory_master_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_department_subcategory_master_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                        console.log('[MySQL] Created pr_department_subcategory_master_activity_logs table successfully.');
                    }

                    // Ensure pr_employee_bank_details_activity_logs table exists
                    const [empBankDetailsLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_employee_bank_details_activity_logs'");
                    if (empBankDetailsLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_employee_bank_details_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_employee_bank_details_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                        console.log('[MySQL] Created pr_employee_bank_details_activity_logs table successfully.');
                    }

                    // Ensure pr_employee_leave_entitlement_activity_logs table exists
                    const [empLeaveEntitlementLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_employee_leave_entitlement_activity_logs'");
                    if (empLeaveEntitlementLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_employee_leave_entitlement_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_employee_leave_entitlement_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                        console.log('[MySQL] Created pr_employee_leave_entitlement_activity_logs table successfully.');
                    }

                    // Drop triggers if they exist since we moved to application-level logging
                    await conn.query('DROP TRIGGER IF EXISTS pr_attendance_after_insert');
                    await conn.query('DROP TRIGGER IF EXISTS pr_attendance_after_update');
                    await conn.query('DROP TRIGGER IF EXISTS pr_attendance_after_delete');

                    // Ensure pr_incentive_activity_logs table exists
                    const [incentiveLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_incentive_activity_logs'");
                    if (incentiveLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_incentive_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_incentive_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                        console.log('[MySQL] Created pr_incentive_activity_logs table successfully.');
                    }

                    // Ensure pr_late_penalty_rules_activity_logs table exists
                    const [latePenaltyLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_late_penalty_rules_activity_logs'");
                    if (latePenaltyLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_late_penalty_rules_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_late_penalty_rules_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                        console.log('[MySQL] Created pr_late_penalty_rules_activity_logs table successfully.');
                    }

                    // Ensure pr_leave_allocation_activity_logs table exists
                    const [leaveAllocLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_leave_allocation_activity_logs'");
                    if (leaveAllocLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_leave_allocation_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_leave_allocation_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                        console.log('[MySQL] Created pr_leave_allocation_activity_logs table successfully.');
                    }

                    // Ensure pr_leave_request_activity_logs table exists
                    const [leaveReqLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_leave_request_activity_logs'");
                    if (leaveReqLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_leave_request_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_leave_request_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                        console.log('[MySQL] Created pr_leave_request_activity_logs table successfully.');
                    }
                    // Ensure pr_overtime_rules_activity_logs table exists
                    const [otRulesLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_overtime_rules_activity_logs'");
                    if (otRulesLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_overtime_rules_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_overtime_rules_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                    }



                    // Ensure pr_salary_structure_activity_logs table exists
                    const [salaryStructLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_salary_structure_activity_logs'");
                    if (salaryStructLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_salary_structure_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_salary_structure_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                    }



                    // Ensure pr_shift_assignment_activity_logs table exists
                    const [shiftAssignLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_shift_assignment_activity_logs'");
                    if (shiftAssignLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_shift_assignment_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_shift_assignment_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                    }



                    // Ensure pr_shift_master_activity_logs table exists
                    const [shiftMasterLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_shift_master_activity_logs'");
                    if (shiftMasterLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_shift_master_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_shift_master_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                    }

                    // Ensure pr_holiday_master table exists
                    const [holidayMasterTable]: any = await conn.query("SHOW TABLES LIKE 'pr_holiday_master'");
                    if (holidayMasterTable.length === 0) {
                        console.log('[MySQL] Creating pr_holiday_master table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_holiday_master (
                                pr_holiday_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_holiday_name VARCHAR(150) NOT NULL,
                                pr_holiday_date DATE NOT NULL,
                                pr_holiday_type ENUM('PAID', 'UNPAID') DEFAULT 'PAID' NOT NULL,
                                pr_holiday_session ENUM('FULL_DAY', 'MORNING_HALF', 'EVENING_HALF') DEFAULT 'FULL_DAY' NOT NULL,
                                pr_applicable_branch VARCHAR(100) DEFAULT 'ALL',
                                pr_description TEXT NULL,
                                pr_is_active TINYINT(1) DEFAULT 1 NOT NULL,
                                pr_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                pr_created_by VARCHAR(100) NULL,
                                pr_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                                pr_updated_by VARCHAR(100) NULL,
                                INDEX (pr_company_id),
                                INDEX (pr_holiday_date),
                                UNIQUE KEY uq_company_branch_date (pr_company_id, pr_applicable_branch, pr_holiday_date)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                    }

                    // Ensure pr_holiday_session column exists on pr_holiday_master
                    const [holidaySessionCol]: any = await conn.query("SHOW COLUMNS FROM pr_holiday_master LIKE 'pr_holiday_session'");
                    if (holidaySessionCol.length === 0) {
                        console.log('[MySQL] Adding pr_holiday_session column to pr_holiday_master...');
                        await conn.query(`
                            ALTER TABLE pr_holiday_master
                            ADD COLUMN pr_holiday_session ENUM('FULL_DAY', 'MORNING_HALF', 'EVENING_HALF') DEFAULT 'FULL_DAY' NOT NULL AFTER pr_holiday_type
                        `);
                    }

                    // Ensure pr_holiday_master_activity_logs table exists
                    const [holidayLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_holiday_master_activity_logs'");
                    if (holidayLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_holiday_master_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_holiday_master_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                    }




                    // Ensure roles_activity_logs table exists
                    const [rolesLogsTable]: any = await conn.query("SHOW TABLES LIKE 'roles_activity_logs'");
                    if (rolesLogsTable.length === 0) {
                        console.log('[MySQL] Creating roles_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS roles_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                    } else {
                        const [rolesCompanyCols]: any = await conn.query("SHOW COLUMNS FROM roles_activity_logs LIKE 'pr_company_id'");
                        if (rolesCompanyCols.length === 0) {
                            console.log('[MySQL] Adding pr_company_id to roles_activity_logs...');
                            await conn.query("ALTER TABLE roles_activity_logs ADD COLUMN pr_company_id INT NULL AFTER log_id, ADD INDEX (pr_company_id)");
                        }
                    }

                    // Ensure user_roles_activity_logs table exists
                    const [userRolesLogsTable]: any = await conn.query("SHOW TABLES LIKE 'user_roles_activity_logs'");
                    if (userRolesLogsTable.length === 0) {
                        console.log('[MySQL] Creating user_roles_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS user_roles_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                    }



                    // Ensure pr_permission_entry_activity_logs table exists
                    const [permissionEntryLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_permission_entry_activity_logs'");
                    if (permissionEntryLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_permission_entry_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_permission_entry_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                    }



                    // Ensure pr_role_permission_activity_logs table exists
                    const [rolePermissionLogsTable]: any = await conn.query("SHOW TABLES LIKE 'pr_role_permission_activity_logs'");
                    if (rolePermissionLogsTable.length === 0) {
                        console.log('[MySQL] Creating pr_role_permission_activity_logs table...');
                        await conn.query(`
                            CREATE TABLE IF NOT EXISTS pr_role_permission_activity_logs (
                                log_id INT PRIMARY KEY AUTO_INCREMENT,
                                pr_company_id INT NOT NULL,
                                pr_employee_id INT NULL,
                                module_name VARCHAR(100) NULL,
                                table_name VARCHAR(100) NOT NULL,
                                record_id VARCHAR(100) NOT NULL,
                                action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                old_data JSON,
                                new_data JSON,
                                changed_by VARCHAR(100),
                                changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                INDEX (pr_company_id),
                                INDEX (table_name, record_id),
                                INDEX (changed_at)
                            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                        `);
                    }

                    // Ensure the 17 additional activity log tables exist
                    const additionalActivityLogTables: Array<{ name: string; withEmployeeId: boolean }> = [
                        { name: 'pr_company_master_activity_logs', withEmployeeId: false },
                        { name: 'pr_employee_master_activity_logs', withEmployeeId: true },
                        { name: 'pr_advance_payments_activity_logs', withEmployeeId: true },
                        { name: 'pr_advance_deductions_activity_logs', withEmployeeId: true },
                        { name: 'pr_user_permissions_activity_logs', withEmployeeId: true },
                        { name: 'pr_department_master_activity_logs', withEmployeeId: false },
                        { name: 'pr_designation_master_activity_logs', withEmployeeId: false },
                        { name: 'pr_leave_type_master_activity_logs', withEmployeeId: false },
                        { name: 'pr_permission_master_activity_logs', withEmployeeId: false },
                        { name: 'pr_employee_address_activity_logs', withEmployeeId: true },
                        { name: 'pr_employee_qualification_activity_logs', withEmployeeId: true },
                        { name: 'pr_employee_experience_activity_logs', withEmployeeId: true },
                        { name: 'pr_employee_documents_activity_logs', withEmployeeId: true },
                        { name: 'pr_trip_master_activity_logs', withEmployeeId: true },
                        { name: 'pr_deduction_type_master_activity_logs', withEmployeeId: false },
                        { name: 'pr_incentive_type_master_activity_logs', withEmployeeId: false },
                        { name: 'pr_mess_settings_activity_logs', withEmployeeId: false },
                    ];

                    for (const tbl of additionalActivityLogTables) {
                        const [existingLogTbl]: any = await conn.query('SHOW TABLES LIKE ?', [tbl.name]);
                        if (existingLogTbl.length === 0) {
                            console.log(`[MySQL] Creating ${tbl.name} table...`);
                            await conn.query(`
                                CREATE TABLE IF NOT EXISTS \`${tbl.name}\` (
                                    log_id INT PRIMARY KEY AUTO_INCREMENT,
                                    pr_company_id INT DEFAULT NULL,
                                    ${tbl.withEmployeeId ? 'pr_employee_id INT NULL,' : ''}
                                    module_name VARCHAR(100) NULL,
                                    table_name VARCHAR(100) NOT NULL,
                                    record_id VARCHAR(100) NOT NULL,
                                    action_type ENUM('INSERT', 'UPDATE', 'DELETE') NOT NULL,
                                    old_data JSON,
                                    new_data JSON,
                                    changed_by VARCHAR(100),
                                    changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                                    INDEX (pr_company_id),
                                    INDEX (table_name, record_id),
                                    INDEX (changed_at)
                                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                            `);
                        }
                    }

                    // Harmonize full day hours once per database per server instance
                    const harmonizedDbs = (globalThis._fullDayHoursHarmonizedDbs ??= new Set<string>());
                    if (!harmonizedDbs.has(dbMigrationKey)) {
                        harmonizedDbs.add(dbMigrationKey);

                        try {
                            await conn.query(`
                                UPDATE pr_attendance a
                                JOIN pr_company_master c ON a.pr_company_id = c.pr_company_id
                                SET a.pr_full_day_hours = c.pr_full_day_hours
                                WHERE c.pr_full_day_hours IS NOT NULL AND c.pr_full_day_hours > 0
                            `);
                        } catch (e: any) {
                            console.warn('[MySQL] Notice harmonizing pr_attendance full day hours with company:', e?.message || e);
                        }
                    }

                    // Speed up attendance and report queries with high-performance composite index
                    try {
                        const [attDateIdx]: any = await conn.query("SHOW INDEX FROM pr_attendance WHERE Key_name = 'idx_att_company_date'");
                        if (attDateIdx.length === 0) {
                            await conn.query("CREATE INDEX idx_att_company_date ON pr_attendance (pr_company_id, pr_attendance_date)");
                        }
                    } catch (e: any) {
                        console.warn('[MySQL] Index notice for pr_attendance:', e?.message || e);
                    }

                    migratedDbs.add(dbMigrationKey);
        } finally {
            conn.release();
        }
    } catch (err: any) {
        console.warn(`[MySQL] Background schema verification notice (${dbMigrationKey}):`, err?.message || err);
    } finally {
        migratingDbs.delete(dbMigrationKey);
    }
    })();

    migratingDbs.set(dbMigrationKey, migrationPromise);
    await migrationPromise;
}

function normalizeSql(sql: string): string {
    let normalized = sql
        .replace(/INSERT OR IGNORE/gi, 'INSERT IGNORE')
        .replace(/RETURNING\s+\*/gi, '')
        // Convert CAST(... AS TEXT) to CAST(... AS CHAR)
        .replace(/CAST\((.*?)\s+AS\s+TEXT\)/gi, 'CAST($1 AS CHAR)')
        // Convert strftime(format, column) to DATE_FORMAT(column, format)
        .replace(/strftime\s*\(\s*(['"])(.*?)\1\s*,\s*(.*?)\s*\)/gi, (match, quote, format, column) => {
            // Map SQLite strftime format to MySQL DATE_FORMAT
            let mysqlFormat = format
                .replace(/%M/g, '%i'); // SQLite %M is minutes, MySQL %i is minutes (%M is month name)
            return `DATE_FORMAT(${column}, '${mysqlFormat}')`;
        })
        // Convert date('now', 'localtime') or date('now') to CURDATE()
        .replace(/date\s*\(\s*'now'\s*(?:,\s*'localtime')?\s*\)/gi, 'CURDATE()')
        // Convert datetime('now', 'localtime') or datetime('now') to NOW()
        .replace(/datetime\s*\(\s*'now'\s*(?:,\s*'localtime')?\s*\)/gi, 'NOW()')
        .trim();

    return normalized;
}

export const isConnectionError = (err: any) => {
    if (!err) return false;
    const code = err.code || err.errno;
    const sysCall = err.syscall;
    const msg = String(err.message || '');
    return (
        code === 'ECONNRESET' ||
        code === 'ECONNABORTED' ||
        code === 'PROTOCOL_CONNECTION_LOST' ||
        code === 'ECONNREFUSED' ||
        code === 'ETIMEDOUT' ||
        code === 'EPIPE' ||
        code === 'ER_NET_READ_INTERRUPTED' ||
        code === 1159 ||
        code === -4077 ||
        code === -4079 ||
        err.fatal === true ||
        sysCall === 'write' ||
        msg.includes('ECONNABORTED') ||
        msg.includes('ECONNRESET') ||
        msg.includes('Connection lost') ||
        msg.includes('closed') ||
        msg.includes('timeout reading communication packets') ||
        msg.includes('packets out of order')
    );
};

function isPooledConnectionDead(conn: mysql.PoolConnection | null | undefined): boolean {
    if (!conn) return true;
    const raw = (conn as any).connection || conn;
    return Boolean(
        raw._closing ||
        raw._fatalError ||
        raw._protocolError ||
        raw.stream?.destroyed ||
        raw.stream?.closed ||
        raw.state === 'disconnected' ||
        raw.state === 'error'
    );
}

function destroyPoolConnectionSafe(conn: mysql.PoolConnection | null | undefined) {
    if (!conn) return;
    try {
        conn.destroy();
    } catch {}
}

/**
 * Runs a pooled query with connection-error recovery:
 * 1) retry on the same pool (mysql2 discards the dead connection and opens a fresh one),
 * 2) only if that also fails with a connection error, rebuild the pool and retry once more.
 * Avoids tearing down every healthy connection on a single transient ECONNRESET.
 */
async function runPooled<T>(method: 'query' | 'execute', sql: string, params: any[]): Promise<[T, any]> {
    const mysqlSql = normalizeSql(sql);
    let lastUsedPool: mysql.Pool | null = null;
    const run = async () => {
        const poolInstance = await getPool();
        if (!poolInstance || !isPoolAlive(poolInstance)) throw new Error('[DB] Connection pool not initialized');
        lastUsedPool = poolInstance;
        const [rows, fields] = method === 'query'
            ? await poolInstance.query(mysqlSql, params)
            : await poolInstance.execute(mysqlSql, params);
        return [rows as unknown as T, fields] as [T, any];
    };

    try {
        return await run();
    } catch (error: any) {
        if (!isConnectionError(error)) {
            console.error(`[MySQL] Database ${method} Error:`, sql, params, error);
            throw error;
        }
        console.warn(`[MySQL] Connection error on ${method}. Retrying on a fresh connection...`, error.code || error.message);
        await new Promise(resolve => setTimeout(resolve, 300));
        try {
            return await run();
        } catch (retryError: any) {
            if (!isConnectionError(retryError)) {
                console.error(`[MySQL] Retry failed after connection error (${method}):`, sql, params, retryError);
                throw retryError;
            }
            console.warn('[MySQL] Connection error persisted. Rebuilding pool and retrying once...');
            await resetDbPool(getActiveTenantDatabase(), lastUsedPool);
            try {
                return await run();
            } catch (finalError) {
                console.error(`[MySQL] Retry failed after pool rebuild (${method}):`, sql, params, finalError);
                throw finalError;
            }
        }
    }
}

async function acquirePoolConnection(): Promise<mysql.PoolConnection> {
    let lastUsedPool: mysql.Pool | null = null;
    const acquire = async (): Promise<mysql.PoolConnection> => {
        const poolInstance = await getPool();
        if (!poolInstance || !isPoolAlive(poolInstance)) throw new Error('[DB] Connection pool not initialized');
        lastUsedPool = poolInstance;

        for (let attempt = 0; attempt < 3; attempt++) {
            const conn = await poolInstance.getConnection();
            if (isPooledConnectionDead(conn)) {
                destroyPoolConnectionSafe(conn);
                continue;
            }
            const raw = (conn as any).connection || conn;
            const idleMs = typeof raw.lastActiveTime === 'number' ? (Date.now() - raw.lastActiveTime) : Infinity;
            // Ping idle connections so server/NAT-closed sockets are discarded before entering a transaction
            if (idleMs > 5000) {
                try {
                    await conn.ping();
                } catch {
                    destroyPoolConnectionSafe(conn);
                    continue;
                }
            }
            return conn;
        }

        const deadErr: any = new Error('Connection lost: Acquired pooled connection is in closed state.');
        deadErr.code = 'PROTOCOL_CONNECTION_LOST';
        deadErr.fatal = true;
        throw deadErr;
    };

    try {
        return await acquire();
    } catch (error: any) {
        if (!isConnectionError(error)) throw error;
        console.warn('[MySQL] Connection error on getConnection. Retrying on a fresh connection...', error.code || error.message);
        await new Promise(resolve => setTimeout(resolve, 300));
        try {
            return await acquire();
        } catch (retryError: any) {
            if (!isConnectionError(retryError)) throw retryError;
            console.warn('[MySQL] Connection error persisted on getConnection. Rebuilding pool and retrying once...');
            await resetDbPool(getActiveTenantDatabase(), lastUsedPool);
            return await acquire();
        }
    }
}

const dbWrapper = {
    runWithDatabase,
    enterDatabaseContext,
    setActiveTenantDatabase,
    getActiveTenantDatabase,
    ensureTenantSchemaSynced,
    resetDbPool,
    isConnectionError,
    async query<T = any>(sql: string, params: any[] = []): Promise<[T, any]> {
        return runPooled<T>('query', sql, params);
    },

    async execute<T = any>(sql: string, params: any[] = []): Promise<[T, any]> {
        return runPooled<T>('execute', sql, params);
    },

    async beginTransaction() {
        let connection = await acquirePoolConnection();
        try {
            await connection.beginTransaction();
            return connection;
        } catch (err: any) {
            destroyPoolConnectionSafe(connection);
            if (!isConnectionError(err)) {
                throw err;
            }
            connection = await acquirePoolConnection();
            try {
                await connection.beginTransaction();
                return connection;
            } catch (retryErr) {
                destroyPoolConnectionSafe(connection);
                throw retryErr;
            }
        }
    },

    async commit(connection: mysql.PoolConnection) {
        try {
            await connection.commit();
        } finally {
            if (isPooledConnectionDead(connection)) {
                destroyPoolConnectionSafe(connection);
            } else {
                try { connection.release(); } catch {}
            }
        }
    },

    async rollback(connection: mysql.PoolConnection) {
        try {
            if (!isPooledConnectionDead(connection)) {
                await connection.rollback();
            }
        } catch (err: any) {
            if (!isConnectionError(err) && !isPooledConnectionDead(connection)) {
                throw err;
            }
        } finally {
            if (isPooledConnectionDead(connection)) {
                destroyPoolConnectionSafe(connection);
            } else {
                try { connection.release(); } catch {}
            }
        }
    },

    async getConnection() {
        let activeConn = await acquirePoolConnection();
        let inTransaction = false;

        const refreshNonTxConnection = async () => {
            destroyPoolConnectionSafe(activeConn);
            activeConn = await acquirePoolConnection();
        };

        const runStatement = async <T = any>(method: 'execute' | 'query', sql: string, params?: any[]): Promise<[T, any]> => {
            const mysqlSql = normalizeSql(sql);
            try {
                return method === 'execute'
                    ? (await activeConn.execute(mysqlSql, params) as [T, any])
                    : (await activeConn.query(mysqlSql, params) as [T, any]);
            } catch (err: any) {
                // Only auto-retry standalone statements outside an active transaction so transaction atomicity is preserved
                if (!inTransaction && (isConnectionError(err) || isPooledConnectionDead(activeConn))) {
                    await refreshNonTxConnection();
                    return method === 'execute'
                        ? (await activeConn.execute(mysqlSql, params) as [T, any])
                        : (await activeConn.query(mysqlSql, params) as [T, any]);
                }
                throw err;
            }
        };

        const connWrapper = {
            execute: async <T = any>(sql: string, params?: any[]) => runStatement<T>('execute', sql, params),
            query: async <T = any>(sql: string, params?: any[]) => runStatement<T>('query', sql, params),
            beginTransaction: async () => {
                inTransaction = true;
                try {
                    if (isPooledConnectionDead(activeConn)) {
                        await refreshNonTxConnection();
                    }
                    await activeConn.beginTransaction();
                } catch (err: any) {
                    if (!isConnectionError(err) && !isPooledConnectionDead(activeConn)) {
                        inTransaction = false;
                        throw err;
                    }
                    try {
                        await refreshNonTxConnection();
                        await activeConn.beginTransaction();
                    } catch (retryErr) {
                        inTransaction = false;
                        throw retryErr;
                    }
                }
            },
            commit: async () => {
                try {
                    await activeConn.commit();
                } finally {
                    inTransaction = false;
                }
            },
            rollback: async () => {
                inTransaction = false;
                if (isPooledConnectionDead(activeConn)) {
                    destroyPoolConnectionSafe(activeConn);
                    return;
                }
                try {
                    await activeConn.rollback();
                } catch (err: any) {
                    if (isConnectionError(err) || isPooledConnectionDead(activeConn)) {
                        destroyPoolConnectionSafe(activeConn);
                        return;
                    }
                    throw err;
                }
            },
            release: () => {
                inTransaction = false;
                if (isPooledConnectionDead(activeConn)) {
                    destroyPoolConnectionSafe(activeConn);
                    return;
                }
                try { activeConn.release(); } catch {}
            }
        };
        return connWrapper;
    }
};

const ensuredPerDbFlags = new Set<string>();

async function resolveConnDbKey(conn: any): Promise<string> {
    const activeDb = getActiveTenantDatabase();
    if (activeDb) return activeDb;
    try {
        const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
        if (dbRows && dbRows[0]?.db) return String(dbRows[0].db);
    } catch {}
    return 'default';
}

export async function ensureCustomHoursCols(conn: any) {
    const dbKey = await resolveConnDbKey(conn);
    const flagKey = `${dbKey}:customHours`;
    if (ensuredPerDbFlags.has(flagKey)) return;
    try {
        const cols = [
            { name: 'pr_enable_custom_hours_salary', type: 'TINYINT DEFAULT 0' },
            { name: 'pr_more_than_half_day_hours', type: 'DECIMAL(5,2) DEFAULT 0.00' },
            { name: 'pr_custom_min_work_hours', type: 'DECIMAL(5,2) DEFAULT 0.00' },
            { name: 'pr_custom_work_interval_minutes', type: 'INT DEFAULT 0' },
            { name: 'pr_auto_half_day_enabled', type: 'TINYINT DEFAULT 1' },
            { name: 'pr_ot_applicable', type: "VARCHAR(10) DEFAULT 'NO'" },
        ];
        for (const col of cols) {
            const [existing]: any = await conn.query(`SHOW COLUMNS FROM pr_employee_master LIKE '${col.name}'`);
            if (!existing || existing.length === 0) {
                console.log(`[MySQL] Auto-migrating missing column ${col.name}...`);
                await conn.query(`ALTER TABLE pr_employee_master ADD COLUMN ${col.name} ${col.type}`);
            }
        }

        // Auto-sync pr_ot_applicable for existing records if not yet set
        try {
            await conn.query(`
                UPDATE pr_employee_master e
                INNER JOIN pr_overtime_rules otr ON (otr.pr_employee_id = e.id OR otr.pr_employee_id = e.pr_employee_id) AND otr.pr_attendance_id IS NULL
                SET e.pr_ot_applicable = 'YES'
                WHERE e.pr_ot_applicable IS NULL OR e.pr_ot_applicable = ''
            `);
            await conn.query(`
                UPDATE pr_employee_master
                SET pr_ot_applicable = 'NO'
                WHERE pr_ot_applicable IS NULL OR pr_ot_applicable = ''
            `);
        } catch (syncErr) {
            console.warn('[MySQL] Notice syncing pr_ot_applicable:', syncErr);
        }

        ensuredPerDbFlags.add(flagKey);
    } catch (e) {
        console.error('Error ensuring custom hours columns:', e);
    }
}

export async function ensureBankCodeCol(conn: any) {
    const dbKey = await resolveConnDbKey(conn);
    const flagKey = `${dbKey}:bankCode`;
    if (ensuredPerDbFlags.has(flagKey)) return;
    try {
        const [existing]: any = await conn.query("SHOW COLUMNS FROM pr_employee_bank_details LIKE 'pr_bank_code'");
        if (!existing || existing.length === 0) {
            console.log("[MySQL] Auto-migrating missing column pr_bank_code in pr_employee_bank_details...");
            await conn.query("ALTER TABLE pr_employee_bank_details ADD COLUMN pr_bank_code VARCHAR(100) DEFAULT NULL AFTER pr_upi_number");
        }
        ensuredPerDbFlags.add(flagKey);
    } catch (e) {
        console.error('Error ensuring bank code column in pr_employee_bank_details:', e);
    }
}

export async function ensureCompanyBranchCodeCol(conn: any) {
    const dbKey = await resolveConnDbKey(conn);
    const flagKey = `${dbKey}:companyBranchCode`;
    if (ensuredPerDbFlags.has(flagKey)) return;
    try {
        const [existing]: any = await conn.query("SHOW COLUMNS FROM pr_company_bank_details LIKE 'pr_branch_code'");
        if (!existing || existing.length === 0) {
            console.log("[MySQL] Auto-migrating missing column pr_branch_code in pr_company_bank_details...");
            await conn.query("ALTER TABLE pr_company_bank_details ADD COLUMN pr_branch_code VARCHAR(100) DEFAULT NULL AFTER pr_upi_number");
        }
        ensuredPerDbFlags.add(flagKey);
    } catch (e) {
        console.error('Error ensuring branch code column in pr_company_bank_details:', e);
    }
}

export async function ensureBankTypeCol(conn: any) {
    const dbKey = await resolveConnDbKey(conn);
    const flagKey = `${dbKey}:bankType`;
    if (ensuredPerDbFlags.has(flagKey)) return;
    try {
        const [existing]: any = await conn.query("SHOW COLUMNS FROM pr_employee_bank_details LIKE 'pr_bank_type'");
        if (!existing || existing.length === 0) {
            console.log("[MySQL] Auto-migrating missing column pr_bank_type in pr_employee_bank_details...");
            await conn.query("ALTER TABLE pr_employee_bank_details ADD COLUMN pr_bank_type VARCHAR(50) DEFAULT NULL AFTER pr_bank_code");
        }
        ensuredPerDbFlags.add(flagKey);
    } catch (e) {
        console.error('Error ensuring bank type column in pr_employee_bank_details:', e);
    }
}

export async function ensureEsiPfColsInBankDetails(conn: any) {
    const dbKey = await resolveConnDbKey(conn);
    const flagKey = `${dbKey}:esiPf`;
    if (ensuredPerDbFlags.has(flagKey)) return;
    try {
        const cols = [
            { name: 'pr_esi_number', type: 'VARCHAR(100) DEFAULT NULL' },
            { name: 'pr_pf_number', type: 'VARCHAR(100) DEFAULT NULL' },
            { name: 'pr_pf_uan_number', type: 'VARCHAR(100) DEFAULT NULL' }
        ];
        for (const col of cols) {
            const [existing]: any = await conn.query(`SHOW COLUMNS FROM pr_employee_bank_details LIKE '${col.name}'`);
            if (!existing || existing.length === 0) {
                console.log(`[MySQL] Auto-migrating missing column ${col.name} in pr_employee_bank_details...`);
                await conn.query(`ALTER TABLE pr_employee_bank_details ADD COLUMN ${col.name} ${col.type}`);
            }
        }
        ensuredPerDbFlags.add(flagKey);
    } catch (e) {
        console.error('Error ensuring ESI/PF columns in pr_employee_bank_details:', e);
    }
}

const ensuredAutoSundayDbs = new Set<string>();

function getLocalYesterdayYMD(): string {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

/**
 * Ensures pr_company_master.pr_auto_sunday_week_off (DEFAULT 0 / OFF),
 * pr_auto_sunday_week_off_until (DATE DEFAULT NULL), and
 * pr_auto_sunday_week_off_history (TEXT DEFAULT NULL) exist, performing a one-time
 * migration from legacy DEFAULT '1' schemas while preserving prior Sundays up to yesterday.
 */
const ensuredRoundingDbs = new Set<string>();
const ensuredCompanySalaryComponentsDbs = new Set<string>();
const ensuredSalaryComponentsColsDbs = new Set<string>();
const ensuredEmployeePanDbs = new Set<string>();
const ensuredSalaryPrepDbs = new Set<string>();
const ensuredAttendanceSettingsDbs = new Set<string>();

/**
 * Ensure pr_pan_number column exists on pr_employee_master.
 */
export async function ensureEmployeePanCol(conn: any) {
    try {
        const activeDb = getActiveTenantDatabase();
        if (activeDb && ensuredEmployeePanDbs.has(activeDb)) return;

        let dbKey = activeDb || 'default';
        if (!activeDb) {
            try {
                const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
                if (dbRows && dbRows[0]?.db) dbKey = String(dbRows[0].db);
            } catch {}
            if (ensuredEmployeePanDbs.has(dbKey)) return;
        }

        const [cols]: any = await conn.query("SHOW COLUMNS FROM pr_employee_master LIKE 'pr_pan_number'");
        if (!cols || cols.length === 0) {
            console.log("[MySQL] Adding pr_pan_number column to pr_employee_master...");
            await conn.query("ALTER TABLE pr_employee_master ADD COLUMN pr_pan_number VARCHAR(20) NULL DEFAULT NULL");
        }
        ensuredEmployeePanDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring pr_pan_number in pr_employee_master:', e);
    }
}
const ensuredEmployeeReportingToDbs = new Set<string>();

/**
 * Ensure pr_reporting_to column exists on pr_employee_master (nullable INT referencing pr_employee_id).
 */
export async function ensureEmployeeReportingToCol(conn: any) {
    try {
        const activeDb = getActiveTenantDatabase();
        if (activeDb && ensuredEmployeeReportingToDbs.has(activeDb)) return;

        let dbKey = activeDb || 'default';
        if (!activeDb) {
            try {
                const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
                if (dbRows && dbRows[0]?.db) dbKey = String(dbRows[0].db);
            } catch {}
            if (ensuredEmployeeReportingToDbs.has(dbKey)) return;
        }

        const [cols]: any = await conn.query("SHOW COLUMNS FROM pr_employee_master LIKE 'pr_reporting_to'");
        if (!cols || cols.length === 0) {
            console.log("[MySQL] Adding pr_reporting_to column to pr_employee_master...");
            await conn.query("ALTER TABLE pr_employee_master ADD COLUMN pr_reporting_to INT NULL DEFAULT NULL");
        }
        ensuredEmployeeReportingToDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring pr_reporting_to in pr_employee_master:', e);
    }
}

const ensuredHierarchyTablesDbs = new Set<string>();

/**
 * Ensure pr_approval_hierarchy_tiers and pr_approval_workflows tables exist.
 */
export async function ensureApprovalHierarchyTables(conn: any) {
    try {
        const activeDb = getActiveTenantDatabase();
        if (activeDb && ensuredHierarchyTablesDbs.has(activeDb)) return;

        let dbKey = activeDb || 'default';
        if (!activeDb) {
            try {
                const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
                if (dbRows && dbRows[0]?.db) dbKey = String(dbRows[0].db);
            } catch {}
            if (ensuredHierarchyTablesDbs.has(dbKey)) return;
        }

        await conn.query(`
            CREATE TABLE IF NOT EXISTS pr_approval_hierarchy_tiers (
                pr_tier_id INT AUTO_INCREMENT PRIMARY KEY,
                pr_tier_level INT NOT NULL,
                pr_tier_name VARCHAR(100) NOT NULL,
                pr_description VARCHAR(255) NULL,
                pr_can_approve_all TINYINT(1) NOT NULL DEFAULT 0,
                pr_can_approve_subordinates TINYINT(1) NOT NULL DEFAULT 0,
                pr_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        await conn.query(`
            CREATE TABLE IF NOT EXISTS pr_approval_workflows (
                pr_workflow_id INT AUTO_INCREMENT PRIMARY KEY,
                pr_request_type VARCHAR(50) NOT NULL,
                pr_requester_tier_level INT NOT NULL,
                pr_approver_scope VARCHAR(50) NOT NULL DEFAULT 'BOTH',
                pr_is_active TINYINT(1) NOT NULL DEFAULT 1,
                pr_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            )
        `);

        const [tierCount]: any = await conn.query(`SELECT COUNT(*) as cnt FROM pr_approval_hierarchy_tiers`);
        if (Number(tierCount?.[0]?.cnt || 0) === 0) {
            await conn.query(`
                INSERT INTO pr_approval_hierarchy_tiers (pr_tier_level, pr_tier_name, pr_description, pr_can_approve_all, pr_can_approve_subordinates)
                VALUES
                (1, 'Owner / Admin', 'Sees all requests and approval history across the organization. Can approve any request.', 1, 1),
                (2, 'Manager', 'Sees and approves requests from employees reporting to them. Own requests go to Tier 1.', 0, 1),
                (3, 'Employee', 'Submits Leave, Password Change, and Account Creation requests.', 0, 0)
            `);
        }

        const [wfCount]: any = await conn.query(`SELECT COUNT(*) as cnt FROM pr_approval_workflows`);
        if (Number(wfCount?.[0]?.cnt || 0) === 0) {
            await conn.query(`
                INSERT INTO pr_approval_workflows (pr_request_type, pr_requester_tier_level, pr_approver_scope, pr_is_active)
                VALUES
                ('LEAVE', 3, 'BOTH', 1),
                ('LEAVE', 2, 'TOP_TIER', 1),
                ('PASSWORD_CHANGE', 3, 'BOTH', 1),
                ('PASSWORD_CHANGE', 2, 'TOP_TIER', 1),
                ('ACCOUNT_CREATION', 3, 'BOTH', 1),
                ('ACCOUNT_CREATION', 2, 'TOP_TIER', 1)
            `);
        }

        ensuredHierarchyTablesDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring approval hierarchy tables:', e);
    }
}
/**
 * Ensure pr_net_payable_rounding column exists on pr_company_master (default 'none').
 */
export async function ensureCompanyRoundingCol(conn: any) {
    try {
        const activeDb = getActiveTenantDatabase();
        if (activeDb && ensuredRoundingDbs.has(activeDb)) return;

        let dbKey = activeDb || 'default';
        if (!activeDb) {
            try {
                const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
                if (dbRows && dbRows[0]?.db) dbKey = String(dbRows[0].db);
            } catch {}
            if (ensuredRoundingDbs.has(dbKey)) return;
        }

        const [cols]: any = await conn.query("SHOW COLUMNS FROM pr_company_master LIKE 'pr_net_payable_rounding'");
        if (!cols || cols.length === 0) {
            console.log("[MySQL] Adding pr_net_payable_rounding column to pr_company_master (DEFAULT 'none')...");
            await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_net_payable_rounding VARCHAR(20) DEFAULT 'none' AFTER pr_salary_calculation_basis");
        }
        ensuredRoundingDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring pr_net_payable_rounding in pr_company_master:', e);
    }
}

/**
 * Ensure pr_salary_components_config column exists on pr_company_master.
 */
export async function ensureCompanySalaryComponentsConfigCol(conn: any) {
    try {
        const activeDb = getActiveTenantDatabase();
        if (activeDb && ensuredCompanySalaryComponentsDbs.has(activeDb)) return;

        let dbKey = activeDb || 'default';
        if (!activeDb) {
            try {
                const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
                if (dbRows && dbRows[0]?.db) dbKey = String(dbRows[0].db);
            } catch {}
            if (ensuredCompanySalaryComponentsDbs.has(dbKey)) return;
        }

        const [cols]: any = await conn.query("SHOW COLUMNS FROM pr_company_master LIKE 'pr_salary_components_config'");
        if (!cols || cols.length === 0) {
            console.log("[MySQL] Adding pr_salary_components_config column to pr_company_master...");
            await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_salary_components_config TEXT NULL DEFAULT NULL");
        }
        ensuredCompanySalaryComponentsDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring pr_salary_components_config in pr_company_master:', e);
    }
}

/**
 * Ensure dynamic salary component columns exist on pr_salary_structure and pr_payroll.
 */
export async function ensureSalaryComponentsCols(conn: any) {
    try {
        const activeDb = getActiveTenantDatabase();
        if (activeDb && ensuredSalaryComponentsColsDbs.has(activeDb)) return;

        let dbKey = activeDb || 'default';
        if (!activeDb) {
            try {
                const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
                if (dbRows && dbRows[0]?.db) dbKey = String(dbRows[0].db);
            } catch {}
            if (ensuredSalaryComponentsColsDbs.has(dbKey)) return;
        }

        const [ssOtherCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_other_allowance_percent'");
        if (!ssOtherCols || ssOtherCols.length === 0) {
            await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_other_allowance_percent DECIMAL(10,2) NULL DEFAULT 0.00 AFTER pr_lta_percent");
        }
        const [ssConfigCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_structure LIKE 'pr_components_config'");
        if (!ssConfigCols || ssConfigCols.length === 0) {
            await conn.query("ALTER TABLE pr_salary_structure ADD COLUMN pr_components_config TEXT NULL DEFAULT NULL AFTER pr_special_allowance_percent");
        }
        const [prOtherCols]: any = await conn.query("SHOW COLUMNS FROM pr_payroll LIKE 'pr_other_allowance'");
        if (!prOtherCols || prOtherCols.length === 0) {
            await conn.query("ALTER TABLE pr_payroll ADD COLUMN pr_other_allowance DECIMAL(12,2) NULL DEFAULT 0.00 AFTER pr_lta");
        }
        ensuredSalaryComponentsColsDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring dynamic salary component columns:', e);
    }
}

/**
 * Ensure salary preparation schedule columns exist on pr_company_master.
 */
export async function ensureCompanySalaryPrepCols(conn: any) {
    try {
        const activeDb = getActiveTenantDatabase();
        const key = `${activeDb || 'default'}:cols`;
        if (activeDb && ensuredSalaryPrepDbs.has(key)) return;

        let dbKey = key;
        if (!activeDb) {
            try {
                const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
                if (dbRows && dbRows[0]?.db) dbKey = `${String(dbRows[0].db)}:cols`;
            } catch {}
            if (ensuredSalaryPrepDbs.has(dbKey)) return;
        }

        const colsToEnsure: Array<{ name: string; ddl: string }> = [
            { name: 'pr_salary_prep_day', ddl: 'INT NULL DEFAULT NULL' },
            { name: 'pr_salary_prep_month_type', ddl: "VARCHAR(20) NOT NULL DEFAULT 'current'" },
            { name: 'pr_salary_prep_week_day', ddl: 'VARCHAR(20) NULL DEFAULT NULL' },
            { name: 'pr_daily_prep_cycle', ddl: "VARCHAR(20) NOT NULL DEFAULT 'Monthly'" },
            { name: 'pr_hourly_prep_cycle', ddl: "VARCHAR(20) NOT NULL DEFAULT 'Monthly'" },
            { name: 'pr_calc_toggle_prefs', ddl: 'TEXT NULL DEFAULT NULL' },
            { name: 'pr_device_access', ddl: "VARCHAR(50) NOT NULL DEFAULT 'MOBILE,DESKTOP'" }
        ];

        for (const col of colsToEnsure) {
            const [existing]: any = await conn.query(
                'SHOW COLUMNS FROM pr_company_master LIKE ?',
                [col.name]
            );
            if (!existing || existing.length === 0) {
                await conn.query(`ALTER TABLE pr_company_master ADD COLUMN ${col.name} ${col.ddl}`);
            }
        }
        ensuredSalaryPrepDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring salary preparation columns on pr_company_master:', e);
    }
}

/**
 * Ensure company attendance configuration columns exist on pr_company_master
 * (both default OFF / 0 so existing companies preserve legacy behavior).
 */
export async function ensureCompanyAttendanceSettingsCols(conn: any) {
    try {
        const activeDb = getActiveTenantDatabase();
        const key = `${activeDb || 'default'}:att_settings`;
        if (activeDb && ensuredAttendanceSettingsDbs.has(key)) return;

        let dbKey = key;
        if (!activeDb) {
            try {
                const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
                if (dbRows && dbRows[0]?.db) dbKey = `${String(dbRows[0].db)}:att_settings`;
            } catch {}
            if (ensuredAttendanceSettingsDbs.has(dbKey)) return;
        }

        const colsToEnsure: Array<{ name: string; ddl: string }> = [
            { name: 'pr_enable_24h_duty_split', ddl: 'TINYINT(1) NOT NULL DEFAULT 0' },
            { name: 'pr_protect_manual_attendance_sync', ddl: 'TINYINT(1) NOT NULL DEFAULT 0' }
        ];

        for (const col of colsToEnsure) {
            const [existing]: any = await conn.query(
                'SHOW COLUMNS FROM pr_company_master LIKE ?',
                [col.name]
            );
            if (!existing || existing.length === 0) {
                await conn.query(`ALTER TABLE pr_company_master ADD COLUMN ${col.name} ${col.ddl}`);
            }
        }
        ensuredAttendanceSettingsDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring attendance settings columns on pr_company_master:', e);
    }
}

/**
 * Ensure pr_salary_preparation table exists.
 */
export async function ensureSalaryPreparationTable(conn: any) {
    try {
        const activeDb = getActiveTenantDatabase();
        const key = `${activeDb || 'default'}:table`;
        if (activeDb && ensuredSalaryPrepDbs.has(key)) return;

        let dbKey = key;
        if (!activeDb) {
            try {
                const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
                if (dbRows && dbRows[0]?.db) dbKey = `${String(dbRows[0].db)}:table`;
            } catch {}
            if (ensuredSalaryPrepDbs.has(dbKey)) return;
        }

        await conn.query(`
            CREATE TABLE IF NOT EXISTS pr_salary_preparation (
                id INT NOT NULL AUTO_INCREMENT,
                pr_company_id INT NOT NULL,
                employee_id INT NOT NULL,
                pr_payroll_id INT NULL DEFAULT NULL,
                pr_salary_structure_id INT NULL DEFAULT NULL,
                pr_employee_code VARCHAR(50) NULL DEFAULT NULL,
                pr_employee_name VARCHAR(150) NULL DEFAULT NULL,
                pr_department_name VARCHAR(100) NULL DEFAULT NULL,
                pr_designation_name VARCHAR(100) NULL DEFAULT NULL,
                salary_type ENUM('Monthly', 'Weekly', 'Daily', 'Hourly') NOT NULL,
                preparation_cycle ENUM('Monthly', 'Weekly') NOT NULL DEFAULT 'Monthly',
                period_start_date DATE NOT NULL,
                period_end_date DATE NOT NULL,
                payroll_month VARCHAR(32) NULL DEFAULT NULL,
                pr_deduction_basis VARCHAR(50) NULL DEFAULT 'TOTAL_SALARY',
                pr_payroll_status VARCHAR(30) NULL DEFAULT 'GENERATED',
                working_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                paid_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                total_hours DECIMAL(8,2) NOT NULL DEFAULT 0.00,
                pr_regular_work_hours DECIMAL(8,2) NOT NULL DEFAULT 0.00,
                pr_hourly_rate DECIMAL(10,2) NOT NULL DEFAULT 0.00,
                pr_lop_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                pr_full_present_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                pr_half_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                pr_week_off_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                pr_paid_leave_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                pr_eligible_paid_leave_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                pr_actual_present_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                pr_absent_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                pr_unpaid_leave_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                pr_late_penalty_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
                pr_daily_gross_rate DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_lop_deduction DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_basic_salary DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_hra DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_conveyance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_medical DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_da DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_lta DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_special_allowance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_bonus DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_ot_hours DECIMAL(8,2) NOT NULL DEFAULT 0.00,
                pr_ot_rate_per_hour DECIMAL(10,2) NOT NULL DEFAULT 0.00,
                pr_ot_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_system_ot_hours DECIMAL(8,2) NOT NULL DEFAULT 0.00,
                pr_system_ot_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_incentive_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_custom_deduction_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_advance_deduction DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_mess_fees DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_advance_payment DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_split_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_split_amount_1 DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_split_amount_2 DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_remaining_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_pf_employee DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_esi_employee DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_professional_tax DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_income_tax DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_pf_employer DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_esi_employer DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                gross_salary DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                total_deductions DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                net_salary DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                pr_ctc_monthly DECIMAL(12,2) NOT NULL DEFAULT 0.00,
                prepared_salary_json LONGTEXT NOT NULL,
                prepared_mode ENUM('MANUAL', 'AUTO') NOT NULL,
                is_locked TINYINT(1) NOT NULL DEFAULT 1,
                prepared_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                prepared_by VARCHAR(100) NULL DEFAULT NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                PRIMARY KEY (id),
                UNIQUE KEY uq_company_emp_period (pr_company_id, employee_id, salary_type, period_start_date, period_end_date),
                KEY idx_company_period (pr_company_id, salary_type, period_start_date, period_end_date),
                KEY idx_emp_overlap (pr_company_id, employee_id, is_locked, period_start_date, period_end_date),
                KEY idx_company_basis_overlap (pr_company_id, salary_type, is_locked, period_start_date, period_end_date),
                KEY idx_prepared_at (prepared_at),
                KEY idx_payroll_id (pr_payroll_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);

        // Safe idempotent upgrades if table already existed from initial migration
        try {
            const [stCol]: any = await conn.query("SHOW COLUMNS FROM pr_salary_preparation LIKE 'salary_type'");
            const stType = String(stCol?.[0]?.Type || '').toLowerCase();
            if (stType && (!stType.includes("'daily'") || !stType.includes("'hourly'"))) {
                await conn.query("ALTER TABLE pr_salary_preparation MODIFY COLUMN salary_type ENUM('Monthly', 'Weekly', 'Daily', 'Hourly') NOT NULL");
            }
            const [cycleCol]: any = await conn.query("SHOW COLUMNS FROM pr_salary_preparation LIKE 'preparation_cycle'");
            if (!cycleCol || cycleCol.length === 0) {
                await conn.query("ALTER TABLE pr_salary_preparation ADD COLUMN preparation_cycle ENUM('Monthly', 'Weekly') NOT NULL DEFAULT 'Monthly' AFTER salary_type");
            }
            const [hoursCol]: any = await conn.query("SHOW COLUMNS FROM pr_salary_preparation LIKE 'total_hours'");
            if (!hoursCol || hoursCol.length === 0) {
                await conn.query("ALTER TABLE pr_salary_preparation ADD COLUMN total_hours DECIMAL(8,2) NOT NULL DEFAULT 0.00 AFTER paid_days");
            }
            const [oldSnapCol]: any = await conn.query("SHOW COLUMNS FROM pr_salary_preparation LIKE 'salary_snapshot_json'");
            const [newSnapCol]: any = await conn.query("SHOW COLUMNS FROM pr_salary_preparation LIKE 'prepared_salary_json'");
            if (oldSnapCol?.length > 0 && (!newSnapCol || newSnapCol.length === 0)) {
                await conn.query("ALTER TABLE pr_salary_preparation CHANGE COLUMN salary_snapshot_json prepared_salary_json LONGTEXT NOT NULL");
            } else if (oldSnapCol?.length > 0 && newSnapCol?.length > 0) {
                await conn.query("ALTER TABLE pr_salary_preparation MODIFY COLUMN salary_snapshot_json LONGTEXT NULL DEFAULT NULL");
            }

            const [existingCols]: any = await conn.query("SHOW COLUMNS FROM pr_salary_preparation");
            const existingColNames = new Set((existingCols || []).map((c: any) => String(c.Field)));
            const detailedCols: Array<{ name: string; def: string }> = [
                { name: 'pr_payroll_id', def: 'INT NULL DEFAULT NULL' },
                { name: 'pr_salary_structure_id', def: 'INT NULL DEFAULT NULL' },
                { name: 'pr_employee_code', def: 'VARCHAR(50) NULL DEFAULT NULL' },
                { name: 'pr_employee_name', def: 'VARCHAR(150) NULL DEFAULT NULL' },
                { name: 'pr_department_name', def: 'VARCHAR(100) NULL DEFAULT NULL' },
                { name: 'pr_designation_name', def: 'VARCHAR(100) NULL DEFAULT NULL' },
                { name: 'pr_deduction_basis', def: "VARCHAR(50) NULL DEFAULT 'TOTAL_SALARY'" },
                { name: 'pr_payroll_status', def: "VARCHAR(30) NULL DEFAULT 'GENERATED'" },
                { name: 'pr_regular_work_hours', def: 'DECIMAL(8,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_hourly_rate', def: 'DECIMAL(10,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_lop_days', def: 'DECIMAL(6,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_full_present_days', def: 'DECIMAL(6,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_half_days', def: 'DECIMAL(6,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_week_off_days', def: 'DECIMAL(6,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_paid_leave_days', def: 'DECIMAL(6,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_eligible_paid_leave_days', def: 'DECIMAL(6,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_actual_present_days', def: 'DECIMAL(6,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_absent_days', def: 'DECIMAL(6,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_unpaid_leave_days', def: 'DECIMAL(6,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_late_penalty_days', def: 'DECIMAL(6,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_daily_gross_rate', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_lop_deduction', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_basic_salary', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_hra', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_conveyance', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_medical', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_da', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_lta', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_special_allowance', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_bonus', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_ot_hours', def: 'DECIMAL(8,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_ot_rate_per_hour', def: 'DECIMAL(10,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_ot_amount', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_system_ot_hours', def: 'DECIMAL(8,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_system_ot_amount', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_incentive_amount', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_custom_deduction_amount', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_advance_deduction', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_mess_fees', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_advance_payment', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_split_amount', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_split_amount_1', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_split_amount_2', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_remaining_amount', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_pf_employee', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_esi_employee', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_professional_tax', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_income_tax', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_pf_employer', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_esi_employer', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
                { name: 'pr_ctc_monthly', def: 'DECIMAL(12,2) NOT NULL DEFAULT 0.00' },
            ];
            for (const col of detailedCols) {
                if (!existingColNames.has(col.name)) {
                    await conn.query(`ALTER TABLE pr_salary_preparation ADD COLUMN ${col.name} ${col.def}`);
                }
            }

            // Backfill existing locked rows from prepared_salary_json where pr_employee_code is still NULL
            const [rowsToBackfill]: any = await conn.query(
                `SELECT id, pr_company_id, employee_id, salary_type, payroll_month, prepared_salary_json
                 FROM pr_salary_preparation
                 WHERE pr_employee_code IS NULL AND prepared_salary_json IS NOT NULL AND prepared_salary_json != ''`
            );
            for (const row of rowsToBackfill || []) {
                try {
                    const parsed = JSON.parse(String(row.prepared_salary_json));
                    const emp = parsed?.employee || {};
                    const p = parsed?.payroll || {};
                    const fullName = [emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name].filter(Boolean).join(' ').trim();
                    const expectedPayrollType = String(row.salary_type || 'Monthly').toUpperCase();
                    const [matchedPayroll]: any = await conn.query(
                        `SELECT pr_payroll_id, pr_payroll_status FROM pr_payroll
                         WHERE pr_employee_id = ? AND pr_payroll_month = ? AND UPPER(COALESCE(pr_payroll_type, '')) = ?
                         ORDER BY pr_payroll_id DESC LIMIT 1`,
                        [row.employee_id, row.payroll_month, expectedPayrollType]
                    );
                    const matchedPayrollId = matchedPayroll?.[0]?.pr_payroll_id ?? null;
                    const matchedStatus = matchedPayroll?.[0]?.pr_payroll_status || 'GENERATED';
                    const actualPresent = p.actualPresentDays ?? (
                        p.fullPresentDays != null ? Number(p.fullPresentDays || 0) + Number(p.halfDays || 0) * 0.5 : Number(p.presentDays || 0)
                    );
                    const otHours = Number(p.otEligibleHours ?? p.otHours ?? 0);
                    const otAmount = Number(p.otAmount || 0);
                    const splitAmt = Number(p.splitAmount || 0);
                    const remainingAmt = p.remainingAmount !== undefined ? Number(p.remainingAmount) : Math.max(0, Number(p.netSalary || 0) - splitAmt);
                    const conveyanceVal = Number(p.conveyance ?? (expectedPayrollType === 'MONTHLY' || expectedPayrollType === 'WEEKLY' ? p.da : 0) ?? 0);
                    const medicalVal = Number(p.medical ?? (expectedPayrollType === 'MONTHLY' || expectedPayrollType === 'WEEKLY' ? p.lta : 0) ?? 0);

                    await conn.query(
                        `UPDATE pr_salary_preparation SET
                            pr_payroll_id = COALESCE(pr_payroll_id, ?),
                            pr_salary_structure_id = ?,
                            pr_employee_code = ?,
                            pr_employee_name = ?,
                            pr_department_name = ?,
                            pr_designation_name = ?,
                            pr_deduction_basis = ?,
                            pr_payroll_status = ?,
                            pr_regular_work_hours = ?,
                            pr_hourly_rate = ?,
                            pr_lop_days = ?,
                            pr_full_present_days = ?,
                            pr_half_days = ?,
                            pr_week_off_days = ?,
                            pr_paid_leave_days = ?,
                            pr_eligible_paid_leave_days = ?,
                            pr_actual_present_days = ?,
                            pr_absent_days = ?,
                            pr_unpaid_leave_days = ?,
                            pr_late_penalty_days = ?,
                            pr_daily_gross_rate = ?,
                            pr_lop_deduction = ?,
                            pr_basic_salary = ?,
                            pr_hra = ?,
                            pr_conveyance = ?,
                            pr_medical = ?,
                            pr_da = ?,
                            pr_lta = ?,
                            pr_special_allowance = ?,
                            pr_bonus = ?,
                            pr_ot_hours = ?,
                            pr_ot_rate_per_hour = ?,
                            pr_ot_amount = ?,
                            pr_system_ot_hours = ?,
                            pr_system_ot_amount = ?,
                            pr_incentive_amount = ?,
                            pr_custom_deduction_amount = ?,
                            pr_advance_deduction = ?,
                            pr_mess_fees = ?,
                            pr_advance_payment = ?,
                            pr_split_amount = ?,
                            pr_split_amount_1 = ?,
                            pr_split_amount_2 = ?,
                            pr_remaining_amount = ?,
                            pr_pf_employee = ?,
                            pr_esi_employee = ?,
                            pr_professional_tax = ?,
                            pr_income_tax = ?,
                            pr_pf_employer = ?,
                            pr_esi_employer = ?,
                            pr_ctc_monthly = ?
                         WHERE id = ?`,
                        [
                            matchedPayrollId,
                            Number(p.salaryStructureId || 0) || null,
                            String(emp.pr_employee_code || ''),
                            fullName,
                            String(emp.pr_department_name || ''),
                            String(emp.pr_designation_name || ''),
                            String(p.deductionBasis || 'TOTAL_SALARY'),
                            String(matchedStatus),
                            Number(p.regularWorkHours || 0),
                            Number(p.hourlyRate || 0),
                            Number(p.lopDays || 0),
                            Number(p.fullPresentDays || 0),
                            Number(p.halfDays || 0),
                            Number(p.weekOffDays || 0),
                            Number(p.paidLeaveDays || 0),
                            Number(p.paidLeaveDays || 0),
                            Number(actualPresent || 0),
                            Number(p.absentDaysBreakdown ?? p.lopDays ?? 0),
                            Number(p.unpaidLeaveDaysBreakdown || 0),
                            Number(p.latePenaltyDaysBreakdown || 0),
                            Number(p.dailyGrossRate || 0),
                            Number(p.lopDeduction || 0),
                            Number(p.basicSalary || 0),
                            Number(p.hra || 0),
                            conveyanceVal,
                            medicalVal,
                            Number(p.da || 0),
                            Number(p.lta || 0),
                            Number(p.specialAllowance || 0),
                            Number(p.bonus || 0),
                            otHours,
                            Number(p.otRatePerHour || 0),
                            otAmount,
                            Number(p.otSystemHours ?? otHours),
                            Number(p.otSystemAmount ?? otAmount),
                            Number(p.incentiveAmount || 0),
                            Number(p.customDeductionAmount || 0),
                            Number(p.advanceDeductionAmount ?? p.advanceDeduction ?? 0),
                            Number(p.messDeductionAmount || 0),
                            Number(p.advancePaymentAmount || 0),
                            splitAmt,
                            Number(p.splitAmount1 || 0),
                            Number(p.splitAmount2 || 0),
                            remainingAmt,
                            Number(p.pfEmployee || 0),
                            Number(p.esiEmployee || 0),
                            Number(p.professionalTax || 0),
                            Number(p.incomeTax || 0),
                            Number(p.pfEmployer || 0),
                            Number(p.esiEmployer || 0),
                            Number(p.ctcMonthly || 0),
                            row.id,
                        ]
                    );
                } catch (backfillErr) {
                    console.warn('[SalaryPrep] Backfill notice for row', row.id, backfillErr);
                }
            }

            const [empIdx]: any = await conn.query("SHOW INDEX FROM pr_salary_preparation WHERE Key_name = 'idx_emp_overlap'");
            if (!empIdx || empIdx.length === 0) {
                await conn.query("ALTER TABLE pr_salary_preparation ADD KEY idx_emp_overlap (pr_company_id, employee_id, is_locked, period_start_date, period_end_date)");
            }
            const [basisIdx]: any = await conn.query("SHOW INDEX FROM pr_salary_preparation WHERE Key_name = 'idx_company_basis_overlap'");
            if (!basisIdx || basisIdx.length === 0) {
                await conn.query("ALTER TABLE pr_salary_preparation ADD KEY idx_company_basis_overlap (pr_company_id, salary_type, is_locked, period_start_date, period_end_date)");
            }
            const [payrollIdx]: any = await conn.query("SHOW INDEX FROM pr_salary_preparation WHERE Key_name = 'idx_payroll_id'");
            if (!payrollIdx || payrollIdx.length === 0) {
                await conn.query("ALTER TABLE pr_salary_preparation ADD KEY idx_payroll_id (pr_payroll_id)");
            }
        } catch (upgradeErr) {
            console.warn('[SalaryPrep] Non-fatal table upgrade notice:', upgradeErr);
        }
        ensuredSalaryPrepDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring pr_salary_preparation table:', e);
    }
}

export async function ensureCompanyAutoSundayCol(conn: any) {
    try {
        const activeDb = getActiveTenantDatabase();
        if (activeDb && ensuredAutoSundayDbs.has(activeDb)) return;

        let dbKey = activeDb || 'default';
        if (!activeDb) {
            try {
                const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
                if (dbRows && dbRows[0]?.db) dbKey = String(dbRows[0].db);
            } catch {}
            if (ensuredAutoSundayDbs.has(dbKey)) return;
        }

        const [autoSundayCols]: any = await conn.query("SHOW COLUMNS FROM pr_company_master LIKE 'pr_auto_sunday_week_off'");
        const [untilCols]: any = await conn.query("SHOW COLUMNS FROM pr_company_master LIKE 'pr_auto_sunday_week_off_until'");
        const [historyCols]: any = await conn.query("SHOW COLUMNS FROM pr_company_master LIKE 'pr_auto_sunday_week_off_history'");
        const hasUntilCol = Boolean(untilCols && untilCols.length > 0);
        const hasHistoryCol = Boolean(historyCols && historyCols.length > 0);
        const yesterdayStr = getLocalYesterdayYMD();
        const legacyHistoryJson = JSON.stringify([{ from: null, to: yesterdayStr }]);

        if (!autoSundayCols || autoSundayCols.length === 0) {
            console.log('[MySQL] Adding pr_auto_sunday_week_off columns to pr_company_master (DEFAULT 0)...');
            await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_auto_sunday_week_off TINYINT(1) DEFAULT 0 AFTER pr_salary_calculation_basis");
            if (!hasUntilCol) {
                await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_auto_sunday_week_off_until DATE DEFAULT NULL AFTER pr_auto_sunday_week_off");
            }
            if (!hasHistoryCol) {
                await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_auto_sunday_week_off_history TEXT DEFAULT NULL AFTER pr_auto_sunday_week_off_until");
            }
            console.log('[MySQL] Added pr_auto_sunday_week_off columns successfully.');
        } else {
            if (!hasUntilCol) {
                console.log('[MySQL] Adding pr_auto_sunday_week_off_until column to pr_company_master...');
                await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_auto_sunday_week_off_until DATE DEFAULT NULL AFTER pr_auto_sunday_week_off");
            }
            if (!hasHistoryCol) {
                console.log('[MySQL] Adding pr_auto_sunday_week_off_history column to pr_company_master...');
                await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_auto_sunday_week_off_history TEXT DEFAULT NULL AFTER pr_auto_sunday_week_off_until");
            }
            const currentDefault = autoSundayCols[0]?.Default;
            if (String(currentDefault ?? '') !== '0') {
                console.log('[MySQL] Migrating pr_auto_sunday_week_off column default to 0 (OFF) while preserving prior Sundays...');
                await conn.query("ALTER TABLE pr_company_master MODIFY COLUMN pr_auto_sunday_week_off TINYINT(1) DEFAULT 0");
                await conn.query(
                    `UPDATE pr_company_master
                     SET pr_auto_sunday_week_off = 0,
                         pr_auto_sunday_week_off_until = COALESCE(pr_auto_sunday_week_off_until, ?),
                         pr_auto_sunday_week_off_history = COALESCE(pr_auto_sunday_week_off_history, ?)
                     WHERE pr_auto_sunday_week_off = 1 OR pr_auto_sunday_week_off IS NULL`,
                    [yesterdayStr, legacyHistoryJson]
                );
                console.log(`[MySQL] Migrated pr_auto_sunday_week_off default to 0 (prior Sundays preserved through ${yesterdayStr}).`);
            } else if (!hasHistoryCol) {
                // Backfill history once when upgrading from single-cutoff schema
                await conn.query(
                    `UPDATE pr_company_master
                     SET pr_auto_sunday_week_off_history = CASE
                         WHEN pr_auto_sunday_week_off = 1 THEN '[{"from":null,"to":null}]'
                         WHEN pr_auto_sunday_week_off_until IS NOT NULL THEN CONCAT('[{"from":null,"to":"', DATE_FORMAT(pr_auto_sunday_week_off_until, '%Y-%m-%d'), '"}]')
                         ELSE '[]'
                     END
                     WHERE pr_auto_sunday_week_off_history IS NULL`
                );
            }
        }
        ensuredAutoSundayDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring pr_auto_sunday_week_off in pr_company_master:', e);
    }
}

export async function ensurePayslipFormatColInCompany(conn: any) {
    const dbKey = await resolveConnDbKey(conn);
    const flagKey = `${dbKey}:payslipFormat`;
    if (ensuredPerDbFlags.has(flagKey)) return;
    try {
        const [existing]: any = await conn.query("SHOW COLUMNS FROM pr_company_master LIKE 'pr_payslip_format'");
        if (!existing || existing.length === 0) {
            console.log("[MySQL] Auto-migrating missing column pr_payslip_format in pr_company_master...");
            await conn.query("ALTER TABLE pr_company_master ADD COLUMN pr_payslip_format INT DEFAULT 1 AFTER pr_logo_url");
        }
        ensuredPerDbFlags.add(flagKey);
    } catch (e) {
        console.error('Error ensuring pr_payslip_format in pr_company_master:', e);
    }
}

export async function ensureSubcategoryIdCol(conn: any) {
    const dbKey = await resolveConnDbKey(conn);
    const flagKey = `${dbKey}:subcategoryId`;
    if (ensuredPerDbFlags.has(flagKey)) return;
    try {
        const [existing]: any = await conn.query("SHOW COLUMNS FROM pr_employee_master LIKE 'pr_subcategory_id'");
        if (!existing || existing.length === 0) {
            console.log("[MySQL] Auto-migrating missing column pr_subcategory_id in pr_employee_master...");
            await conn.query("ALTER TABLE pr_employee_master ADD COLUMN pr_subcategory_id INT DEFAULT NULL AFTER pr_department_id");
        }
        ensuredPerDbFlags.add(flagKey);
    } catch (e) {
        console.error('Error ensuring pr_subcategory_id in pr_employee_master:', e);
    }
}

export async function ensureRolePermissionCols(conn: any) {
    const dbKey = await resolveConnDbKey(conn);
    const flagKey = `${dbKey}:rolePermission`;
    if (ensuredPerDbFlags.has(flagKey)) return;
    try {
        const [tableExists]: any = await conn.query("SHOW TABLES LIKE 'pr_role_permission'");
        if (tableExists && tableExists.length > 0) {
            const [cols]: any = await conn.query("SHOW COLUMNS FROM pr_role_permission");
            const hasModuleId = cols.some((col: any) => col.Field === 'pr_module_id');
            const hasPermissionId = cols.some((col: any) => col.Field === 'pr_permission_id');
            if (!hasModuleId && hasPermissionId) {
                console.log("[MySQL] Auto-migrating missing column pr_module_id in pr_role_permission...");
                await conn.query("ALTER TABLE pr_role_permission ADD COLUMN pr_module_id INT AFTER pr_role_name");
                await conn.query("UPDATE pr_role_permission SET pr_module_id = pr_permission_id WHERE pr_module_id IS NULL");
            }
        }
        ensuredPerDbFlags.add(flagKey);
    } catch (e) {
        console.error('Error ensuring pr_module_id in pr_role_permission:', e);
    }
}


const ensuredPayrollColDbs = new Set<string>();

export async function ensurePayrollCols(conn: any) {
    try {
        let dbKey = 'default';
        try {
            const [dbRows]: any = await conn.query("SELECT DATABASE() as db");
            if (dbRows && dbRows[0]?.db) dbKey = String(dbRows[0].db);
        } catch (_) {}
        if (ensuredPayrollColDbs.has(dbKey)) return;
        const [cols]: any = await conn.query("SHOW COLUMNS FROM pr_payroll");
        const existing = new Set((cols || []).map((c: any) => String(c.Field || '').toLowerCase()));

        const columnsToEnsure: Array<{ name: string; definition: string }> = [
            { name: 'pr_company_id', definition: 'INT DEFAULT NULL AFTER pr_payroll_id' },
            { name: 'pr_payroll_type', definition: "VARCHAR(20) DEFAULT 'MONTHLY' AFTER pr_payroll_month" },
            { name: 'pr_deduction_basis', definition: "VARCHAR(20) DEFAULT 'TOTAL_SALARY' AFTER pr_payroll_type" },
            { name: 'pr_from_date', definition: 'DATE DEFAULT NULL AFTER pr_deduction_basis' },
            { name: 'pr_to_date', definition: 'DATE DEFAULT NULL AFTER pr_from_date' },
            { name: 'pr_total_work_hours', definition: 'DECIMAL(10,2) DEFAULT 0.00 AFTER pr_to_date' },
            { name: 'pr_regular_work_hours', definition: 'DECIMAL(10,2) DEFAULT 0.00 AFTER pr_total_work_hours' },
            { name: 'pr_hourly_rate', definition: 'DECIMAL(10,2) DEFAULT 0.00 AFTER pr_regular_work_hours' },
            { name: 'pr_full_present_days', definition: 'DECIMAL(5,2) DEFAULT 0.00 AFTER pr_lop_days' },
            { name: 'pr_half_days', definition: 'DECIMAL(5,2) DEFAULT 0.00 AFTER pr_full_present_days' },
            { name: 'pr_week_off_days', definition: 'DECIMAL(5,2) DEFAULT 0.00 AFTER pr_half_days' },
            { name: 'pr_paid_leave_days', definition: 'DECIMAL(5,2) DEFAULT 0.00 AFTER pr_week_off_days' },
            { name: 'pr_eligible_paid_leave_days', definition: 'DECIMAL(5,2) DEFAULT 0.00 AFTER pr_paid_leave_days' },
            { name: 'pr_actual_present_days', definition: 'DECIMAL(5,2) DEFAULT 0.00 AFTER pr_eligible_paid_leave_days' },
            { name: 'pr_absent_days', definition: 'DECIMAL(5,2) DEFAULT 0.00 AFTER pr_actual_present_days' },
            { name: 'pr_unpaid_leave_days', definition: 'DECIMAL(5,2) DEFAULT 0.00 AFTER pr_absent_days' },
            { name: 'pr_late_penalty_days', definition: 'DECIMAL(5,2) DEFAULT 0.00 AFTER pr_unpaid_leave_days' },
            { name: 'pr_daily_gross_rate', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_late_penalty_days' },
            { name: 'pr_lop_deduction', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_daily_gross_rate' },
            { name: 'pr_conveyance', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_hra' },
            { name: 'pr_medical', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_conveyance' },
            { name: 'pr_ot_hours', definition: 'DECIMAL(10,2) DEFAULT 0.00 AFTER pr_ot_amount' },
            { name: 'pr_ot_rate_per_hour', definition: 'DECIMAL(10,2) DEFAULT 0.00 AFTER pr_ot_hours' },
            { name: 'pr_system_ot_hours', definition: 'DECIMAL(10,2) DEFAULT 0.00 AFTER pr_ot_rate_per_hour' },
            { name: 'pr_system_ot_amount', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_system_ot_hours' },
            { name: 'pr_custom_deduction_amount', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_incentive_amount' },
            { name: 'pr_split_amount', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_custom_deduction_amount' },
            { name: 'pr_split_amount_1', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_split_amount' },
            { name: 'pr_split_amount_2', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_split_amount_1' },
            { name: 'pr_remaining_amount', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_split_amount_2' },
            { name: 'pr_advance_deduction', definition: 'DECIMAL(12,2) DEFAULT 0.00' },
            { name: 'pr_mess_fees', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_advance_deduction' },
            { name: 'pr_advance_payment', definition: 'DECIMAL(12,2) DEFAULT 0.00 AFTER pr_mess_fees' },
        ];

        for (const col of columnsToEnsure) {
            if (!existing.has(col.name.toLowerCase())) {
                console.log(`[MySQL] Auto-migrating missing column ${col.name} in pr_payroll...`);
                try {
                    await conn.query(`ALTER TABLE pr_payroll ADD COLUMN ${col.name} ${col.definition}`);
                } catch (addErr: any) {
                    // Fallback without AFTER clause if reference column didn't exist yet
                    const baseDef = col.definition.replace(/\s+AFTER\s+\w+$/i, '');
                    await conn.query(`ALTER TABLE pr_payroll ADD COLUMN ${col.name} ${baseDef}`);
                }
                existing.add(col.name.toLowerCase());
            }
        }
        ensuredPayrollColDbs.add(dbKey);
    } catch (e) {
        console.error('Error ensuring columns in pr_payroll:', e);
    }
}
export async function ensurePerformanceIndexes(conn: any) {
    const dbKey = await resolveConnDbKey(conn);
    const flagKey = `${dbKey}:performanceIndexes`;
    if (ensuredPerDbFlags.has(flagKey)) return;
    try {
        const indexesToEnsure: Array<{
            table: string;
            indexName: string;
            columns: string[];
        }> = [
            // pr_attendance
            { table: 'pr_attendance', indexName: 'idx_attendance_lookup', columns: ['pr_employee_id', 'pr_attendance_date'] },
            { table: 'pr_attendance', indexName: 'idx_attendance_date', columns: ['pr_attendance_date'] },
            { table: 'pr_attendance', indexName: 'idx_attendance_company_date', columns: ['pr_company_id', 'pr_attendance_date'] },
            { table: 'pr_attendance', indexName: 'idx_attendance_late_early', columns: ['pr_employee_id', 'pr_attendance_date', 'pr_is_late', 'pr_is_early_exit'] },
            { table: 'pr_attendance', indexName: 'idx_attendance_status', columns: ['pr_company_id', 'pr_status'] },
            { table: 'pr_attendance', indexName: 'fk_attendance_emp_business', columns: ['pr_company_id', 'pr_employee_id'] },

            // biometric_logs
            { table: 'biometric_logs', indexName: 'idx_biometric_lookup', columns: ['employee_id', 'pr_company_id', 'log_time'] },
            { table: 'biometric_logs', indexName: 'idx_biometric_log_time', columns: ['log_time'] },
            { table: 'biometric_logs', indexName: 'idx_biometric_comp_time', columns: ['pr_company_id', 'log_time'] },

            // pr_payroll
            { table: 'pr_payroll', indexName: 'idx_payroll_lookup', columns: ['pr_employee_id', 'pr_payroll_month'] },
            { table: 'pr_payroll', indexName: 'idx_payroll_company_month', columns: ['pr_company_id', 'pr_payroll_month'] },
            { table: 'pr_payroll', indexName: 'idx_payroll_status', columns: ['pr_company_id', 'pr_payroll_status'] },

            // pr_employee_master
            { table: 'pr_employee_master', indexName: 'idx_employee_active', columns: ['pr_is_active', 'pr_employment_status', 'pr_company_id'] },
            { table: 'pr_employee_master', indexName: 'idx_employee_company', columns: ['pr_company_id'] },
            { table: 'pr_employee_master', indexName: 'idx_employee_dept', columns: ['pr_department_id'] },
            { table: 'pr_employee_master', indexName: 'idx_employee_subcat', columns: ['pr_subcategory_id'] },
            { table: 'pr_employee_master', indexName: 'idx_employee_designation', columns: ['pr_designation_id'] },

            // pr_salary_structure
            { table: 'pr_salary_structure', indexName: 'idx_salary_structure_active', columns: ['pr_employee_id', 'pr_is_active'] },
            { table: 'pr_salary_structure', indexName: 'idx_salary_structure_company', columns: ['pr_company_id', 'pr_is_active'] },

            // pr_shift_assignment
            { table: 'pr_shift_assignment', indexName: 'idx_shift_assignment_lookup', columns: ['pr_employee_id', 'pr_from_date', 'pr_to_date'] },
            { table: 'pr_shift_assignment', indexName: 'idx_shift_assignment_company', columns: ['pr_company_id', 'pr_from_date', 'pr_to_date'] },
            { table: 'pr_shift_assignment', indexName: 'idx_shift_assignment_active', columns: ['pr_is_active'] },

            // pr_leave_allocation
            { table: 'pr_leave_allocation', indexName: 'idx_leave_alloc_date', columns: ['pr_employee_id', 'pr_from_date', 'pr_to_date', 'pr_is_active'] },
            { table: 'pr_leave_allocation', indexName: 'idx_leave_alloc_company', columns: ['pr_company_id', 'pr_is_active'] },

            // pr_leave_request
            { table: 'pr_leave_request', indexName: 'idx_leave_req_date', columns: ['pr_employee_id', 'pr_from_date', 'pr_to_date', 'pr_status'] },
            { table: 'pr_leave_request', indexName: 'idx_leave_req_company', columns: ['pr_company_id', 'pr_status'] },

            // pr_permission_entry
            { table: 'pr_permission_entry', indexName: 'idx_permission_date_status', columns: ['pr_employee_id', 'pr_date', 'pr_status'] },
            { table: 'pr_permission_entry', indexName: 'idx_permission_company_date', columns: ['pr_company_id', 'pr_date'] },

            // pr_late_penalty_rules
            { table: 'pr_late_penalty_rules', indexName: 'idx_late_penalty_active', columns: ['pr_company_id', 'pr_is_active'] },

            // pr_deduction
            { table: 'pr_deduction', indexName: 'idx_deduction_lookup', columns: ['pr_employee_id', 'pr_deduction_month'] },
            { table: 'pr_deduction', indexName: 'idx_deduction_company_month', columns: ['pr_company_id', 'pr_deduction_month'] },

            // pr_incentive
            { table: 'pr_incentive', indexName: 'idx_incentive_lookup', columns: ['pr_employee_id', 'pr_incentive_month'] },
            { table: 'pr_incentive', indexName: 'idx_incentive_company_month', columns: ['pr_company_id', 'pr_incentive_month'] },

            // pr_attendance_sessions
            { table: 'pr_attendance_sessions', indexName: 'idx_attendance_sessions_att_id', columns: ['pr_attendance_id'] },

            // payroll_split_history
            { table: 'payroll_split_history', indexName: 'idx_payroll_split_history_emp', columns: ['pr_employee_id'] },
            { table: 'payroll_split_history', indexName: 'idx_payroll_split_history_month', columns: ['pr_payroll_month'] },

            // pr_employee_transfer_history
            { table: 'pr_employee_transfer_history', indexName: 'idx_transfer_emp', columns: ['pr_employee_id'] },
            { table: 'pr_employee_transfer_history', indexName: 'idx_transfer_comp', columns: ['pr_company_id'] },
        ];

        // Load existing columns and indexes for all target tables in 2 queries (instead of 2–3 SHOW queries per index)
        const targetTables = [...new Set(indexesToEnsure.map(i => i.table))];
        const [colRows]: any = await conn.query(
            `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)`,
            [targetTables]
        );
        const [idxRows]: any = await conn.query(
            `SELECT DISTINCT TABLE_NAME AS t, INDEX_NAME AS i FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)`,
            [targetTables]
        );
        const columnsByTable = new Map<string, Set<string>>();
        for (const r of colRows) {
            if (!columnsByTable.has(r.t)) columnsByTable.set(r.t, new Set());
            columnsByTable.get(r.t)!.add(r.c);
        }
        const existingIndexes = new Set<string>(idxRows.map((r: any) => `${r.t}.${r.i}`));

        for (const item of indexesToEnsure) {
            try {
                const colNames = columnsByTable.get(item.table);
                if (!colNames) continue; // table does not exist
                if (existingIndexes.has(`${item.table}.${item.indexName}`)) continue;
                const allColsExist = item.columns.every((c: string) => colNames.has(c));
                if (!allColsExist) continue;

                const colsFormatted = item.columns.map((c: string) => `\`${c}\``).join(', ');
                console.log(`[MySQL] Auto-applying performance index '${item.indexName}' on '${item.table}' (${colsFormatted})...`);
                await conn.query(`ALTER TABLE \`${item.table}\` ADD INDEX \`${item.indexName}\` (${colsFormatted})`);
            } catch (indexErr: any) {
                if (indexErr?.code !== 'ER_DUP_KEYNAME') {
                    console.warn(`[MySQL] Index verification note for '${item.indexName}':`, indexErr?.message || indexErr);
                }
            }
        }
        ensuredPerDbFlags.add(flagKey);
    } catch (e) {
        console.error('Error ensuring performance indexes:', e);
    }
}

/**
 * Resolves a valid pr_company_id from a preferred value or falls back to the first active
 * (or existing) company in pr_company_master. Returns null if no companies exist.
 */
export async function resolveActiveCompanyId(
    preferredCompanyId?: unknown,
    conn?: { query: (sql: string, params?: any[]) => Promise<any> }
): Promise<number | null> {
    const num = Number(preferredCompanyId);
    if (Number.isFinite(num) && num > 0) {
        return num;
    }
    const runner = conn ?? dbWrapper;
    try {
        const [activeRows]: any = await runner.query(
            'SELECT pr_company_id FROM pr_company_master WHERE pr_is_active = 1 ORDER BY pr_company_id ASC LIMIT 1'
        );
        if (activeRows?.[0]?.pr_company_id) {
            return Number(activeRows[0].pr_company_id);
        }
        const [anyRows]: any = await runner.query(
            'SELECT pr_company_id FROM pr_company_master ORDER BY pr_company_id ASC LIMIT 1'
        );
        if (anyRows?.[0]?.pr_company_id) {
            return Number(anyRows[0].pr_company_id);
        }
    } catch {}
    return null;
}

export default dbWrapper;
