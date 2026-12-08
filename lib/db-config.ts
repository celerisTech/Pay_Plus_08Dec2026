/**
 * Central Database Configuration Helper
 * Reads database parameters dynamically from process.env (or process.env.DATABASE_URL)
 * with safe fallback defaults when env variables are not present.
 */

export interface DbConfig {
    host: string;
    port: number;
    user: string;
    password?: string;
    database: string;
    dateStrings?: boolean;
    timezone?: string;
    connectionLimit?: number;
    waitForConnections?: boolean;
    queueLimit?: number;
    enableKeepAlive?: boolean;
    keepAliveInitialDelay?: number;
    connectTimeout?: number;
    maxAllowedPacket?: number;
}

export function getDbConfig(overrides?: Partial<DbConfig>): DbConfig {
    let host = process.env.DB_HOST || process.env.MYSQL_HOST || '';
    let portStr = process.env.DB_PORT || process.env.MYSQL_PORT || '';
    let port = portStr ? parseInt(portStr, 10) : 3306;
    let user = process.env.DB_USER || process.env.MYSQL_USER || '';
    let password = process.env.DB_PASSWORD ?? process.env.MYSQL_PASSWORD ?? '';
    let database = process.env.DB_NAME || process.env.MYSQL_DATABASE || '';

    // If DATABASE_URL is provided in .env, parse connection parameters from it
    const dbUrl = process.env.DATABASE_URL;
    if (dbUrl) {
        try {
            const parsed = new URL(dbUrl);
            if (!host && parsed.hostname) host = parsed.hostname;
            if (!portStr && parsed.port) port = parseInt(parsed.port, 10);
            if (!user && parsed.username) user = decodeURIComponent(parsed.username);
            if (password === '' && parsed.password) password = decodeURIComponent(parsed.password);
            const extractedPath = parsed.pathname ? parsed.pathname.replace(/^\//, '').trim() : '';
            if (!database && extractedPath) {
                database = extractedPath;
            }
        } catch (e) {
            console.error('[DB Config] Failed to parse DATABASE_URL from .env:', e);
        }
    }

    const finalHost = (overrides?.host && overrides.host.trim() !== '') ? overrides.host.trim() : (host || 'localhost');
    const finalUser = (overrides?.user && overrides.user.trim() !== '') ? overrides.user.trim() : (user || 'root');
    const finalDatabase = (overrides?.database !== undefined) ? overrides.database.trim() : (database ? database.trim() : '');
    const finalPort = overrides?.port ?? (isNaN(port) ? 3306 : port);
    const finalPassword = overrides?.password !== undefined ? overrides.password : password;

    return {
        ...overrides,
        host: finalHost,
        port: finalPort,
        user: finalUser,
        password: finalPassword,
        database: finalDatabase,
        dateStrings: true,
        timezone: '+05:30',
        connectionLimit: 25,
        waitForConnections: true,
        queueLimit: 0,
        enableKeepAlive: true,
        keepAliveInitialDelay: 10000,
        connectTimeout: 30000,
        maxAllowedPacket: 67108864, // 64MB buffer for large payloads and slow networks
    };
}

export function getMasterDbConfig(overrides?: Partial<DbConfig>): DbConfig {
    const baseConfig = getDbConfig();
    const masterDbName = process.env.CELERIS_DB_NAME || process.env.MASTER_DB_NAME || 'sreevathsan_celeris_payroll';
    const isMasterHostConfigured = Boolean(process.env.MASTER_DB_HOST && process.env.MASTER_DB_HOST.trim());
    
    // Explicit offline mode or local root user
    const isExplicitOffline = process.env.IS_OFFLINE === 'true' || process.env.OFFLINE_MODE === 'true' || process.env.NEXT_PUBLIC_LICENSE_TYPE === 'OFFLINE';
    const isLocalRootUser = baseConfig.user === 'root' && (baseConfig.host === 'localhost' || baseConfig.host === '127.0.0.1');
    const isOffline = !isMasterHostConfigured && (isExplicitOffline || isLocalRootUser);
    
    const defaultMasterHost = isOffline ? 'localhost' : baseConfig.host;
    
    const masterHost = process.env.MASTER_DB_HOST || defaultMasterHost;
    const masterUser = process.env.MASTER_DB_USER || baseConfig.user;
    const masterPass = process.env.MASTER_DB_PASSWORD ?? (baseConfig.password || '');

    return {
        ...baseConfig,
        host: masterHost,
        user: masterUser,
        password: masterPass,
        database: masterDbName,
        ...overrides,
    };
}
