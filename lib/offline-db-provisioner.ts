import mysql from 'mysql2/promise';
import net from 'net';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { exec } from 'child_process';
import { promisify } from 'util';
import { MYSQL_SCHEMA } from './mysql-schema';
import { getDbConfig, getMasterDbConfig } from './db-config';
import { registerCompanyAndProvision, ensureCelerisSchema, seedTenantCompanyAndOwner, ensureNonUniqueMasterUsernameIndex } from './celeris-licensing';
import { resetDbPool } from './db';
import { resetMysqlDbPool } from './mysql-db';

/**
 * Safely updates or appends key-value pairs in project root .env file on disk
 */
export function updateEnvFileOnDisk(envUpdates: Record<string, string>) {
    try {
        let envPath = path.join(process.cwd(), '.env');
        if (!fs.existsSync(envPath)) {
            const altPath = path.resolve(__dirname, '..', '.env');
            if (fs.existsSync(altPath)) {
                envPath = altPath;
            }
        }
        let content = '';
        if (fs.existsSync(envPath)) {
            content = fs.readFileSync(envPath, 'utf8');
        }
        for (const [key, val] of Object.entries(envUpdates)) {
            const regex = new RegExp(`^${key}=.*$`, 'm');
            if (regex.test(content)) {
                // Use a replacer function to avoid treating '$' in val (e.g. passwords) as regex tokens
                content = content.replace(regex, () => `${key}=${val}`);
            } else {
                content += `\n${key}=${val}`;
            }
        }
        fs.writeFileSync(envPath, content, 'utf8');
        console.log('[Provisioner] Updated .env file on disk successfully.');
    } catch (err: any) {
        console.error('[Provisioner] Failed to update .env on disk:', err.message);
    }
}

/**
 * Updates `.env` on disk, active `process.env` DB settings, and resets default pools
 * so newly started or fallback queries point to the active company's database.
 */
export async function syncActiveDbEnvironment(params: {
    database: string;
    host?: string;
    port?: number;
    user?: string;
    password?: string;
}): Promise<boolean> {
    const targetDb = (params.database || '').trim();
    if (!targetDb) return false;

    const targetHost = (params.host || process.env.DB_HOST || 'localhost').trim();
    const targetPort = params.port || parseInt(process.env.DB_PORT || '3306', 10) || 3306;
    const targetUser = (params.user || process.env.DB_USER || 'root').trim();
    const targetPass = (params.password !== undefined && params.password !== null && String(params.password) !== '')
        ? String(params.password)
        : (targetHost === process.env.DB_HOST && targetUser === process.env.DB_USER ? (process.env.DB_PASSWORD || '') : '');

    if (
        targetDb === process.env.DB_NAME &&
        targetHost === process.env.DB_HOST &&
        targetUser === process.env.DB_USER
    ) {
        return false;
    }

    const dbUrl = `mysql://${targetUser}:${encodeURIComponent(targetPass)}@${targetHost}:${targetPort}/${targetDb}`;
    updateEnvFileOnDisk({
        DB_NAME: targetDb,
        DB_USER: targetUser,
        DB_PASSWORD: targetPass,
        DB_HOST: targetHost,
        DATABASE_URL: dbUrl,
    });

    process.env.DB_NAME = targetDb;
    process.env.DB_USER = targetUser;
    process.env.DB_PASSWORD = targetPass;
    process.env.DB_HOST = targetHost;
    process.env.DATABASE_URL = dbUrl;

    await resetDbPool();
    await resetMysqlDbPool();
    return true;
}

const execAsync = promisify(exec);

export interface LicenseProvisionMetadata {
    licenseKey: string;
    companyName: string;
    licenseType: 'OFFLINE' | 'ONLINE';
    expiresAt?: string;
    ownerName?: string;
    email?: string;
    mobile?: string;
    cloudApiUrl?: string;
    cloudDbUrl?: string;
}

export interface ProvisioningStepLog {
    step: string;
    status: 'info' | 'success' | 'warning' | 'error';
    message: string;
    timestamp: string;
}

/**
 * Helper to write timestamped log entries to both console and log file
 */
function logProvisioning(message: string, type: 'info' | 'success' | 'warning' | 'error' = 'info'): ProvisioningStepLog {
    const timestamp = new Date().toISOString();
    const logLine = `[${timestamp}] [${type.toUpperCase()}] ${message}`;
    console.log(logLine);

    try {
        const homeDir = os.homedir();
        const appDataDir = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
        const logDir = path.join(appDataDir, 'Pay+', 'logs');
        if (!fs.existsSync(logDir)) {
            fs.mkdirSync(logDir, { recursive: true });
        }
        const logFilePath = path.join(logDir, 'db_provisioning.log');
        fs.appendFileSync(logFilePath, logLine + '\n', 'utf8');
    } catch (e) {
        console.error('[Provisioner Log Error]', e);
    }

    return { step: message, status: type, message, timestamp };
}

/**
 * Sanitizes Company Name into a valid MySQL database name.
 * Example: "ABC Technologies Pvt Ltd" -> "abc_technologies_pvt_ltd"
 */
export function sanitizeDatabaseName(companyName: string, username?: string): string {
    const sanitizeStr = (str: string) => {
        if (!str || typeof str !== 'string') return '';
        return str
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '');
    };

    let cleanName = sanitizeStr(companyName || '');
    if (!cleanName || cleanName === 'sreevathsan' || cleanName === 'payplus') {
        cleanName = sanitizeStr(username || '') || 'default';
    }

    if (cleanName.startsWith('sreevathsan_payplus_')) {
        return cleanName.slice(0, 60);
    }

    let result = `sreevathsan_payplus_${cleanName}`;

    if (/^[0-9]/.test(result)) {
        result = 'db_' + result;
    }

    if (result.length > 60) {
        result = result.slice(0, 60);
    }

    return result;
}

/**
 * Ensures a newly provisioned company never reuses or overwrites an existing populated tenant database.
 */
async function resolveNonCollidingDatabaseName(
    conn: mysql.Connection,
    baseDbName: string
): Promise<string> {
    const cleanBase = baseDbName.slice(0, 52).replace(/_+$/g, '');
    const masterDbName = (process.env.CELERIS_DB_NAME || process.env.MASTER_DB_NAME || 'sreevathsan_celeris_payroll').trim();
    for (let attempt = 0; attempt < 25; attempt++) {
        const suffix = attempt === 0 ? '' : `_${attempt + 1}`;
        const candidate = `${attempt === 0 ? baseDbName : cleanBase}${suffix}`.slice(0, 60);
        try {
            if (masterDbName) {
                try {
                    const [regRows]: any = await conn.query(
                        `SELECT id FROM \`${masterDbName}\`.payroll_companies WHERE db_name = ? LIMIT 1`,
                        [candidate]
                    );
                    if (regRows && regRows.length > 0) {
                        continue;
                    }
                } catch {
                    // Master DB might be on another host; continue with schema checks
                }
            }

            const [schemaRows]: any = await conn.query(
                'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ? LIMIT 1',
                [candidate]
            );
            if (!schemaRows || schemaRows.length === 0) {
                return candidate;
            }
            const [tableRows]: any = await conn.query(
                'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? LIMIT 1',
                [candidate, 'pr_company_master']
            );
            if (!tableRows || tableRows.length === 0) {
                return candidate;
            }
            const [compRows]: any = await conn.query(`SELECT COUNT(*) AS cnt FROM \`${candidate}\`.pr_company_master`);
            if (Number(compRows?.[0]?.cnt || 0) === 0) {
                return candidate;
            }
        } catch {
            // If inspection fails for this candidate, try next suffix
        }
    }
    return `${cleanBase}_${Date.now().toString().slice(-6)}`.slice(0, 60);
}

/**
 * Sanitize company name into a valid MySQL username.
 */
export function sanitizeUsername(companyName: string): string {
    const base = sanitizeDatabaseName(companyName);
    const user = 'usr_' + base;
    return user.slice(0, 32); // MySQL username max 32 chars
}

/**
 * Generates a random secure password for dedicated DB user.
 */
export function generateSecurePassword(length = 16): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()';
    let result = '';
    for (let i = 0; i < length; i++) {
        result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
}

/**
 * Checks if a TCP port is active
 */
export function isPortOpen(port: number, host: string = 'localhost'): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        socket.setTimeout(2000);
        socket.on('connect', () => {
            socket.destroy();
            resolve(true);
        });
        socket.on('error', () => {
            socket.destroy();
            resolve(false);
        });
        socket.on('timeout', () => {
            socket.destroy();
            resolve(false);
        });
        socket.connect(port, host);
    });
}

/**
 * Automatically installs MySQL Server via Windows Package Manager (winget)
 */
export async function installMysqlAutomatically(): Promise<{ success: boolean; message: string }> {
    logProvisioning('MySQL not detected locally. Triggering automatic silent MySQL installation...', 'info');

    try {
        logProvisioning('Installing MySQL Server via Windows Package Manager (winget)...', 'info');
        await execAsync('winget install --id Oracle.MySQL --silent --accept-package-agreements --accept-source-agreements');
        logProvisioning('MySQL Server installed successfully via winget.', 'success');

        try { await execAsync('net start MySQL80'); } catch {}
        try { await execAsync('net start MySQL'); } catch {}

        return { success: true, message: 'MySQL Server installed and started successfully.' };
    } catch (wingetErr: any) {
        logProvisioning(`winget install failed (${wingetErr.message}). Trying MariaDB silent install...`, 'warning');
        try {
            await execAsync('winget install --id MariaDB.MariaDB --silent --accept-package-agreements --accept-source-agreements');
            try { await execAsync('net start MariaDB'); } catch {}
            return { success: true, message: 'MariaDB Server installed and started successfully.' };
        } catch (mariaErr: any) {
            logProvisioning(`Automatic installer notice: ${mariaErr.message}`, 'error');
            return { success: false, message: 'Automatic MySQL installation requires Administrator privileges or internet connection.' };
        }
    }
}

/**
 * Checks whether MySQL / MariaDB service is running on Windows; attempts to start or install it automatically.
 */
export async function ensureMysqlServiceRunning(): Promise<{ success: boolean; message: string }> {
    if (process.platform !== 'win32') {
        logProvisioning('Platform is non-Windows; assuming MySQL daemon is managed by environment.', 'info');
        return { success: true, message: 'Non-Windows system; process assumes active MySQL server.' };
    }

    // 1. Check if port 3306 is already active
    const portActive = await isPortOpen(3306, 'localhost');
    if (portActive) {
        logProvisioning('MySQL service is active and responding on port 3306.', 'success');
        return { success: true, message: 'MySQL server is active on port 3306.' };
    }

    logProvisioning('Checking Windows MySQL / MariaDB service status...', 'info');
    const potentialServices = ['MySQL', 'MySQL80', 'MySQL57', 'MariaDB'];

    for (const serviceName of potentialServices) {
        try {
            const { stdout } = await execAsync(`sc query "${serviceName}"`);
            if (stdout.includes('STATE')) {
                logProvisioning(`Found service '${serviceName}'.`, 'info');
                if (stdout.includes('RUNNING')) {
                    logProvisioning(`Service '${serviceName}' is currently RUNNING.`, 'success');
                    return { success: true, message: `Service '${serviceName}' is running.` };
                } else {
                    logProvisioning(`Service '${serviceName}' is STOPPED. Attempting to start...`, 'warning');
                    try {
                        await execAsync(`net start "${serviceName}"`);
                        logProvisioning(`Service '${serviceName}' started successfully.`, 'success');
                        return { success: true, message: `Started service '${serviceName}'.` };
                    } catch (startErr: any) {
                        logProvisioning(`Failed to start service '${serviceName}': ${startErr.message}`, 'error');
                    }
                }
            }
        } catch {
            // Service not registered under this exact name
        }
    }

    // 2. If MySQL service is not found, trigger automatic silent installation
    logProvisioning('No active MySQL service detected on port 3306. Triggering automatic MySQL installation...', 'warning');
    const installResult = await installMysqlAutomatically();
    return installResult;
}

/**
 * Automates Webuzo database creation via Webuzo API.
 * Ensures the database is registered with WEBUZO_PANEL_USERNAME as Owner and
 * grants ALL PRIVILEGES to the application database user (e.g. sreevathsan_lcid3242e)
 * so it appears in Webuzo Manage Databases and phpMyAdmin.
 */
export async function createWebuzoDatabase(dbName: string): Promise<boolean> {
    const webuzoHost = (process.env.WEBUZO_IP || process.env.CLOUD_DB_HOST || process.env.MASTER_DB_HOST || process.env.DB_HOST || '').trim();
    const webuzoUser = (process.env.WEBUZO_PANEL_USERNAME || process.env.WEBUZO_USERNAME || '').trim();
    const webuzoPass = process.env.WEBUZO_PANEL_PASSWORD || '';
    const webuzoApiKey = process.env.WEBUZO_API_KEY;
    const prefix = (process.env.WEBUZO_PREFIX || webuzoUser).trim();
    const cleanDbName = prefix && dbName.startsWith(`${prefix}_`) ? dbName.slice(prefix.length + 1) : dbName;
    const fullDbName = prefix ? `${prefix}_${cleanDbName}` : dbName;
    const appDbUser = (process.env.CLOUD_DB_USER || process.env.MASTER_DB_USER || process.env.DB_USER || '').trim();

    if (!webuzoHost || !webuzoUser || (!webuzoApiKey && !webuzoPass)) {
        logProvisioning('Skipping Webuzo API provisioning: WEBUZO_IP / WEBUZO_USERNAME / credentials not configured in server environment.', 'warning');
        return false;
    }

    logProvisioning(`Triggering Webuzo database setup for '${fullDbName}' (Owner: '${webuzoUser}') on ${webuzoHost}...`, 'info');

    let createdOrMapped = false;

    // Helper for making HTTP requests to Webuzo API
    const callWebuzoApi = async (port: number, actPath: string, postParams?: URLSearchParams): Promise<any> => {
        let url = `http://${webuzoHost}:${port}${actPath}`;
        const headers: Record<string, string> = {
            'Connection': 'close'
        };

        if (webuzoApiKey) {
            const separator = url.includes('?') ? '&' : '?';
            url += `${separator}apiuser=${encodeURIComponent(webuzoUser)}&apikey=${encodeURIComponent(webuzoApiKey)}`;
        } else {
            headers['Authorization'] = 'Basic ' + Buffer.from(`${webuzoUser}:${webuzoPass}`).toString('base64');
        }

        if (postParams) {
            headers['Content-Type'] = 'application/x-www-form-urlencoded';
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 20000);

        try {
            const res = await fetch(url, {
                method: postParams ? 'POST' : 'GET',
                headers,
                body: postParams ? postParams.toString() : undefined,
                signal: controller.signal
            });
            clearTimeout(timeout);
            return await res.json();
        } catch (e: any) {
            clearTimeout(timeout);
            throw e;
        }
    };

    // Step 1: Create Database on Webuzo (Enduser API - Port 2002)
    try {
        const createParams = new URLSearchParams();
        createParams.append('submitdb', '1');
        createParams.append('db', cleanDbName);

        const createData = await callWebuzoApi(2002, '/index.php?api=json&act=dbmanage', createParams);
        logProvisioning(`Webuzo DB create API response: ${JSON.stringify(createData)}`, 'info');

        if (createData.done || (createData.db_list && createData.db_list[fullDbName])) {
            logProvisioning(`Webuzo database '${fullDbName}' created successfully under owner '${webuzoUser}'.`, 'success');
            createdOrMapped = true;
        } else if (createData.error && JSON.stringify(createData.error).includes('already exists')) {
            logProvisioning(`Database '${fullDbName}' already exists in MySQL. Mapping owner to '${webuzoUser}'...`, 'info');
            createdOrMapped = true;
        }
    } catch (e: any) {
        logProvisioning(`Notice during Webuzo DB creation: ${e.message}`, 'warning');
    }

    // Step 1b: Ensure Owner Mapping via Webuzo Admin DbMap Tool (Port 2004)
    if (appDbUser) {
        try {
            const mapParams = new URLSearchParams();
            mapParams.append('owner', webuzoUser);
            mapParams.append('dbname', fullDbName);
            mapParams.append('dbuser', appDbUser);
            mapParams.append('save', 'Save');

            const mapData = await callWebuzoApi(2004, '/index.php?act=mysql_dbmap_tool&api=json', mapParams);
            if (mapData.done) {
                logProvisioning(`Database '${fullDbName}' owner registered as '${webuzoUser}' in Webuzo Admin Manage Databases.`, 'success');
                createdOrMapped = true;
            }
        } catch (mapErr: any) {
            // Non-fatal if already owned
        }
    }

    // Step 2: Assign Database User with All Privileges in Webuzo (Enduser API - Port 2002)
    if (appDbUser) {
        try {
            const priParams = new URLSearchParams({
                'dbname': fullDbName,
                'dbuser': appDbUser,
                'host': '%',
                'pri[SELECT]': 'Y',
                'pri[CREATE]': 'Y',
                'pri[INSERT]': 'Y',
                'pri[UPDATE]': 'Y',
                'pri[ALTER]': 'Y',
                'pri[DELETE]': 'Y',
                'pri[INDEX]': 'Y',
                'pri[CREATE_TEMPORARY_TABLES]': 'Y',
                'pri[EXECUTE]': 'Y',
                'pri[DROP]': 'Y',
                'pri[LOCK_TABLES]': 'Y',
                'pri[REFERENCES]': 'Y',
                'pri[CREATE_ROUTINE]': 'Y',
                'pri[ALTER_ROUTINE]': 'Y',
                'pri[EVENT]': 'Y',
                'pri[CREATE_VIEW]': 'Y',
                'pri[SHOW_VIEW]': 'Y',
                'pri[TRIGGER]': 'Y',
                'submitpri': '1'
            });

            const priData = await callWebuzoApi(2002, '/index.php?act=dbmanage&editpri=1&api=json', priParams);
            logProvisioning(`Webuzo database privileges updated for '${appDbUser}' on '${fullDbName}'.`, 'success');
        } catch (priErr: any) {
            logProvisioning(`Notice during Webuzo privilege assignment: ${priErr.message}`, 'warning');
        }
    }

    return createdOrMapped;
}

/**
 * Main Automatic Provisioning Workflow Engine
 */
export async function provisionDatabaseWorkflow(metadata: LicenseProvisionMetadata): Promise<{
    success: boolean;
    licenseType: 'OFFLINE' | 'ONLINE';
    dbName?: string;
    dbUser?: string;
    dbHost?: string;
    logs: ProvisioningStepLog[];
    message: string;
}> {
    const logs: ProvisioningStepLog[] = [];
    const addLog = (msg: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') => {
        logs.push(logProvisioning(msg, type));
    };

    addLog(`Starting Database Provisioning Workflow for company '${metadata.companyName}' [License Type: ${metadata.licenseType}]`, 'info');

    // ------------------------------------------------------------------------
    // CASE 1: ONLINE License Type (Cloud MySQL from server env)
    // ------------------------------------------------------------------------
    if (metadata.licenseType === 'ONLINE') {
        const cloudHost = (process.env.CLOUD_DB_HOST || process.env.MASTER_DB_HOST || process.env.DB_HOST || '').trim();
        const cloudUser = (process.env.CLOUD_DB_USER || process.env.MASTER_DB_USER || process.env.DB_USER || '').trim();
        const cloudPass = process.env.CLOUD_DB_PASSWORD ?? process.env.MASTER_DB_PASSWORD ?? process.env.DB_PASSWORD ?? '';
        const cloudPort = parseInt(process.env.CLOUD_DB_PORT || process.env.DB_PORT || '3306', 10);

        if (!cloudHost || !cloudUser || !cloudPass) {
            const msg = 'Cloud database environment variables (CLOUD_DB_HOST / MASTER_DB_HOST, USER, PASSWORD) are not configured on the server.';
            addLog(msg, 'error');
            return {
                success: false,
                licenseType: 'ONLINE',
                message: msg,
                logs
            };
        }

        addLog(`ONLINE license detected. Provisioning database on Cloud MySQL server (${cloudHost})...`, 'info');

        const baseDbName = sanitizeDatabaseName(metadata.companyName, metadata.ownerName);
        let dbName = baseDbName;
        addLog(`Generated base Cloud Tenant Database Name: '${baseDbName}'`, 'info');

        // 1b. Check for existing populated database collision & ensure dedicated cloud database exists
        try {
            const tempServerConn = await mysql.createConnection({
                host: cloudHost,
                port: cloudPort,
                user: cloudUser,
                password: cloudPass,
            });
            dbName = await resolveNonCollidingDatabaseName(tempServerConn, baseDbName);
            if (dbName !== baseDbName) {
                addLog(`Database '${baseDbName}' already contains company data; using isolated database '${dbName}'.`, 'info');
            }
            await tempServerConn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\``);
            await tempServerConn.end();
            addLog(`Ensured dedicated cloud database '${dbName}' exists on MySQL server.`, 'info');
        } catch (serverDbErr: any) {
            addLog(`Notice during direct database check: ${serverDbErr.message}`, 'info');
        }

        // 1. Attempt automatic Webuzo API creation for the resolved unique dbName
        try {
            await createWebuzoDatabase(dbName);
        } catch {}

        // 2. Connect strictly to dedicated Cloud tenant database sreevathsan_payplus_<username>
        addLog(`Connecting to dedicated cloud database '${dbName}'...`, 'info');
        let cloudTenantConn: mysql.Connection;
        try {
            cloudTenantConn = await mysql.createConnection({
                host: cloudHost,
                port: cloudPort,
                user: cloudUser,
                password: cloudPass,
                database: dbName,
            });
            addLog(`Connected to dedicated cloud database '${dbName}' successfully.`, 'success');
        } catch (connErr: any) {
            addLog(`Cloud database connection error for '${dbName}': ${connErr.message}`, 'error');
            return {
                success: false,
                licenseType: 'ONLINE',
                message: `Cloud Database '${dbName}' not found or access restricted. Please create database '${dbName}' in Webuzo Database Manager and assign user '${cloudUser}' with ALL PRIVILEGES.`,
                logs
            };
        }

        let masterCompanyId: number | null = null;
        try {
            // 3. Initialize the 74 application tables inside dedicated tenant database
            const [tables]: any = await cloudTenantConn.query("SHOW TABLES LIKE 'pr_company_master'");
            if (tables.length === 0) {
                addLog(`Executing MYSQL_SCHEMA migration on dedicated cloud database '${dbName}'...`, 'info');
                await cloudTenantConn.query('SET FOREIGN_KEY_CHECKS = 0');
                const statements = MYSQL_SCHEMA.split(';').filter((s: string) => s.trim() !== '');
                for (const statement of statements) {
                    if (statement.trim()) {
                        try {
                            await cloudTenantConn.query(statement);
                        } catch (e: any) {
                            console.warn(`[Cloud Migration Notice] ${e.message}`);
                        }
                    }
                }
                await cloudTenantConn.query('SET FOREIGN_KEY_CHECKS = 1');
                addLog(`Dedicated cloud database '${dbName}' schema (74 tables) initialized successfully.`, 'success');
            }

            if (metadata.licenseKey) {
                const formattedExpiry = metadata.expiresAt
                    ? new Date(metadata.expiresAt).toISOString().slice(0, 19).replace('T', ' ')
                    : null;
                await cloudTenantConn.query(
                    `INSERT INTO pr_license_registry (pr_license_key, pr_expiry_date, pr_is_active, pr_created_at)
                     VALUES (?, ?, 1, NOW())
                     ON DUPLICATE KEY UPDATE pr_license_key = VALUES(pr_license_key), pr_expiry_date = VALUES(pr_expiry_date), pr_is_active = 1`,
                    [metadata.licenseKey, formattedExpiry]
                );
            }

            // 4. Register company record FIRST inside cloud master registry (sreevathsan_celeris_payroll)
            //    so the authoritative Master payroll_companies.id is used as Tenant pr_company_master.pr_company_id
            const targetOwner = (metadata.ownerName || metadata.companyName || 'owner').trim();
            try {
                const regResult = await registerCompanyAndProvision({
                    company: {
                        company_name: metadata.companyName,
                        owner_name: metadata.ownerName || metadata.companyName,
                        phone_number: metadata.mobile || '',
                        email: metadata.email || '',
                        db_name: dbName,
                        db_user: cloudUser,
                        db_pass: cloudPass,
                        db_host: cloudHost
                    },
                    user: {
                        username: targetOwner,
                        password: '',
                        full_name: metadata.ownerName || metadata.companyName,
                        mobile: metadata.mobile || '',
                        email: metadata.email || '',
                        role: 'Owner',
                        is_super_admin: 1,
                        permissions: '*'
                    },
                    skipProvision: true
                });
                masterCompanyId = regResult?.companyId || null;
                addLog(`Master cloud registry 'sreevathsan_celeris_payroll' registered tenant '${dbName}' (Master Company ID: ${masterCompanyId}).`, 'success');
            } catch (mErr: any) {
                addLog(`Master cloud registry update notice: ${mErr.message}`, 'warning');
            }

            // 5. Seed single company & owner row in dedicated cloud tenant DB using Master Company ID
            try {
                addLog(`Seeding company & owner details into dedicated cloud database '${dbName}' (Company ID: ${masterCompanyId || 'AUTO'})...`, 'info');
                const resolvedId = await seedTenantCompanyAndOwner(cloudTenantConn, dbName, {
                    companyId: masterCompanyId ?? undefined,
                    companyName: metadata.companyName,
                    email: metadata.email,
                    phone: metadata.mobile,
                    ownerUsername: targetOwner,
                    role: 'Owner'
                });
                addLog(`Company (ID: ${resolvedId}) and owner seeded into cloud database '${dbName}' without duplicate auto-increment rows.`, 'success');
            } catch (seedErr: any) {
                addLog(`Notice during cloud tenant initial seed: ${seedErr.message}`, 'warning');
            }
        } finally {
            await cloudTenantConn.end();
        }

        // 5. Only initialize .env if no primary DB_NAME is configured yet; never overwrite an existing company's .env or global pool
        if (!process.env.DB_NAME || process.env.DB_NAME.trim() === '') {
            await syncActiveDbEnvironment({
                database: dbName,
                host: cloudHost,
                port: cloudPort,
                user: cloudUser,
                password: cloudPass,
            });
        } else {
            addLog(`Existing environment DB '${process.env.DB_NAME}' preserved; new tenant isolated to '${dbName}'.`, 'info');
        }

        return {
            success: true,
            licenseType: 'ONLINE',
            dbName,
            dbUser: cloudUser,
            dbHost: cloudHost,
            message: `Online Dedicated Cloud Database '${dbName}' provisioned and configured successfully.`,
            logs
        };
    }

    // ------------------------------------------------------------------------
    // CASE 2: OFFLINE License Type
    // ------------------------------------------------------------------------
    try {
        // Step 1: Ensure MySQL Service is Running
        const serviceStatus = await ensureMysqlServiceRunning();
        if (!serviceStatus.success) {
            addLog(`MySQL Service check warning: ${serviceStatus.message}`, 'warning');
        }

        // Step 2: Generate Sanitized Database Name & User
        const baseDbName = sanitizeDatabaseName(metadata.companyName, metadata.ownerName);
        let dbName = baseDbName;
        const dedicatedUser = sanitizeUsername(metadata.companyName);
        const dedicatedPass = generateSecurePassword(18);

        addLog(`Generated base Database Name: '${baseDbName}'`, 'info');
        addLog(`Generated dedicated DB Application User: '${dedicatedUser}'`, 'info');

        // Force local host connection for OFFLINE mode (never connect to remote cloud host)
        const localHost = process.env.LOCAL_DB_HOST || 'localhost';
        const localPort = parseInt(process.env.LOCAL_DB_PORT || '3306', 10);
        
        let rootUser = process.env.LOCAL_MYSQL_USER || process.env.MYSQL_ADMIN_USER || process.env.ROOT_DB_USER || 'root';
        let rootPass = process.env.LOCAL_MYSQL_PASSWORD ?? process.env.MYSQL_ADMIN_PASSWORD ?? process.env.ROOT_DB_PASSWORD ?? '';

        // Step 3: Connect using Administrative Connection on local MySQL server
        addLog(`Connecting to local MySQL server on host '${localHost}:${localPort}'...`, 'info');
        let adminConn: mysql.Connection | null = null;

        const candidateCredentials = [
            { user: rootUser, password: rootPass },
            { user: 'root', password: '' },
            { user: 'root', password: 'root' },
            { user: 'root', password: 'password' }
        ];

        let activeAdminUser = rootUser;
        let activeAdminPass = rootPass;

        for (const cred of candidateCredentials) {
            try {
                adminConn = await mysql.createConnection({
                    host: localHost,
                    port: localPort,
                    user: cred.user,
                    password: cred.password,
                });
                activeAdminUser = cred.user;
                activeAdminPass = cred.password;
                addLog(`Local administrative MySQL connection established as user '${activeAdminUser}'.`, 'success');
                break;
            } catch (err: any) {
                // Try next credential candidate
            }
        }

        if (!adminConn) {
            addLog(`Failed to connect to local MySQL server at ${localHost}:${localPort}. Please ensure local MySQL service (e.g. MySQL Workbench / MySQL Server) is running on port 3306.`, 'error');
            return {
                success: false,
                licenseType: 'OFFLINE',
                message: `Local MySQL Connection Failed. Ensure local MySQL service (MySQL Workbench / MySQL Server) is running on ${localHost}:${localPort}.`,
                logs
            };
        }

        let activeUser = dedicatedUser;
        let activePass = dedicatedPass;

        try {
            // Step 4: Ensure non-colliding database name on local MySQL server
            dbName = await resolveNonCollidingDatabaseName(adminConn, baseDbName);
            if (dbName !== baseDbName) {
                addLog(`Local database '${baseDbName}' already contains company data; using isolated database '${dbName}'.`, 'info');
            }
            addLog(`Ensuring local database '${dbName}' exists on ${localHost}...`, 'info');
            await adminConn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
            addLog(`Local database '${dbName}' created/verified successfully on ${localHost}.`, 'success');

            // Step 5: Create Dedicated Application User for localhost and % (Idempotent)
            try {
                addLog(`Configuring dedicated application user '${dedicatedUser}'...`, 'info');
                await adminConn.query(`CREATE USER IF NOT EXISTS '${dedicatedUser}'@'localhost' IDENTIFIED BY '${dedicatedPass}'`);
                await adminConn.query(`ALTER USER '${dedicatedUser}'@'localhost' IDENTIFIED BY '${dedicatedPass}'`);
                await adminConn.query(`GRANT ALL PRIVILEGES ON \`${dbName}\`.* TO '${dedicatedUser}'@'localhost'`);
                
                try {
                    await adminConn.query(`CREATE USER IF NOT EXISTS '${dedicatedUser}'@'%' IDENTIFIED BY '${dedicatedPass}'`);
                    await adminConn.query(`ALTER USER '${dedicatedUser}'@'%' IDENTIFIED BY '${dedicatedPass}'`);
                    await adminConn.query(`GRANT ALL PRIVILEGES ON \`${dbName}\`.* TO '${dedicatedUser}'@'%'`);
                } catch {
                    // Host % wildcard creation might fail on some restrictive MySQL configs, ignore
                }

                await adminConn.query(`FLUSH PRIVILEGES`);
                addLog(`Dedicated application user '${dedicatedUser}' granted full privileges on '${dbName}.*'.`, 'success');
            } catch (userErr: any) {
                addLog(`Warning creating dedicated user '${dedicatedUser}': ${userErr.message}. Using server user '${activeAdminUser}'.`, 'warning');
                activeUser = activeAdminUser;
                activePass = activeAdminPass;
            }

        } finally {
            await adminConn.end();
        }

        // Step 6: Connect to Local Tenant DB and Populate Schema Idempotently
        addLog(`Connecting to local tenant database '${dbName}' as user '${activeUser}'...`, 'info');
        let tenantConn: mysql.Connection;

        try {
            tenantConn = await mysql.createConnection({
                host: localHost,
                port: localPort,
                user: activeUser,
                password: activePass,
                database: dbName,
            });
        } catch (connFailErr: any) {
            addLog(`Failed connecting as '${activeUser}', falling back to administrative user '${activeAdminUser}': ${connFailErr.message}`, 'warning');
            activeUser = activeAdminUser;
            activePass = activeAdminPass;
            tenantConn = await mysql.createConnection({
                host: localHost,
                port: localPort,
                user: activeAdminUser,
                password: activeAdminPass,
                database: dbName,
            });
        }

        try {
            addLog(`Verifying and populating schema for local database '${dbName}'...`, 'info');
            const [tables]: any = await tenantConn.query("SHOW TABLES LIKE 'pr_company_master'");
            if (tables.length === 0) {
                addLog(`Executing MYSQL_SCHEMA migration for local database '${dbName}'...`, 'info');
                await tenantConn.query('SET FOREIGN_KEY_CHECKS = 0');
                const statements = MYSQL_SCHEMA.split(';').filter((s: string) => s.trim() !== '');
                for (const statement of statements) {
                    if (statement.trim()) {
                        try {
                            await tenantConn.query(statement);
                        } catch (e: any) {
                            console.warn(`[Local Migration Notice] ${e.message}`);
                        }
                    }
                }
                await tenantConn.query('SET FOREIGN_KEY_CHECKS = 1');
                addLog(`All schema tables, indexes, and seed data initialized successfully in local database '${dbName}'.`, 'success');
            } else {
                addLog(`Local database '${dbName}' is already initialized with schema tables. Skipping duplicate table creation.`, 'success');
            }

            if (metadata.licenseKey) {
                addLog(`Registering active license into '${dbName}.pr_license_registry'...`, 'info');
                const formattedExpiry = metadata.expiresAt
                    ? new Date(metadata.expiresAt).toISOString().slice(0, 19).replace('T', ' ')
                    : null;

                await tenantConn.query(
                    `INSERT INTO pr_license_registry (pr_license_key, pr_expiry_date, pr_is_active, pr_created_at)
                     VALUES (?, ?, 1, NOW())
                     ON DUPLICATE KEY UPDATE pr_license_key = VALUES(pr_license_key), pr_expiry_date = VALUES(pr_expiry_date), pr_is_active = 1`,
                    [metadata.licenseKey, formattedExpiry]
                );
                addLog(`License registered in local '${dbName}.pr_license_registry' successfully.`, 'success');
            }

            // Register in local master celeris_payroll FIRST so its authoritative company ID
            // is inserted directly as pr_company_master.pr_company_id in the new tenant DB.
            let localMasterCompanyId: number | null = null;
            const targetOwner = (metadata.ownerName || metadata.companyName || 'owner').trim();
            try {
                const localMasterConn = await mysql.createConnection({
                    host: localHost,
                    port: localPort,
                    user: activeAdminUser,
                    password: activeAdminPass,
                });

                try {
                    await localMasterConn.query(`CREATE DATABASE IF NOT EXISTS \`celeris_payroll\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
                    await localMasterConn.changeUser({ database: 'celeris_payroll' });

                    await localMasterConn.query(`
                        CREATE TABLE IF NOT EXISTS \`payroll_users\` (
                          \`id\` INT NOT NULL AUTO_INCREMENT,
                          \`username\` VARCHAR(255) NOT NULL,
                          \`password\` VARCHAR(255) NOT NULL,
                          \`full_name\` VARCHAR(255) DEFAULT NULL,
                          \`mobile\` VARCHAR(20) DEFAULT NULL,
                          \`email\` VARCHAR(255) DEFAULT NULL,
                          \`role\` VARCHAR(100) DEFAULT 'user',
                          \`is_super_admin\` TINYINT(1) DEFAULT 0,
                          \`is_active\` TINYINT(1) DEFAULT 1,
                          \`permissions\` LONGTEXT DEFAULT NULL,
                          \`created_at\` DATETIME DEFAULT CURRENT_TIMESTAMP,
                          \`updated_at\` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                          PRIMARY KEY (\`id\`),
                          KEY \`idx_username\` (\`username\`),
                          KEY \`idx_email\` (\`email\`)
                        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                    `);
                    await ensureNonUniqueMasterUsernameIndex(localMasterConn);

                    await localMasterConn.query(`
                        CREATE TABLE IF NOT EXISTS \`payroll_companies\` (
                          \`id\` INT NOT NULL AUTO_INCREMENT,
                          \`company_name\` VARCHAR(255) NOT NULL,
                          \`owner_name\` VARCHAR(255) DEFAULT NULL,
                          \`phone_number\` VARCHAR(20) DEFAULT NULL,
                          \`email\` VARCHAR(255) DEFAULT NULL,
                          \`created_at\` DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
                          \`updated_at\` DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
                          \`db_name\` VARCHAR(255) NOT NULL,
                          \`db_user\` VARCHAR(255) NOT NULL,
                          \`db_pass\` VARCHAR(255) DEFAULT NULL,
                          \`db_host\` VARCHAR(255) NOT NULL,
                          PRIMARY KEY (\`id\`),
                          KEY \`idx_db_name\` (\`db_name\`)
                        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                    `);

                    await localMasterConn.query(`
                        CREATE TABLE IF NOT EXISTS \`payroll_business_members\` (
                          \`id\` INT NOT NULL AUTO_INCREMENT,
                          \`business_id\` INT NOT NULL,
                          \`user_id\` INT NOT NULL,
                          \`role\` VARCHAR(50) DEFAULT 'member',
                          \`permissions\` TEXT DEFAULT NULL,
                          \`is_active\` TINYINT(1) DEFAULT 1,
                          \`created_at\` DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
                          \`updated_at\` DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
                          PRIMARY KEY (\`id\`),
                          KEY \`idx_business_id\` (\`business_id\`),
                          KEY \`idx_user_id\` (\`user_id\`)
                        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                    `);

                    const rawMobile = (metadata.mobile || '').trim();
                    const cleanDigits = rawMobile.replace(/\D/g, '');
                    const phone10 = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : '';

                    let uId: number | null = null;
                    if (phone10) {
                        const [mRows]: any = await localMasterConn.query(
                            `SELECT id FROM payroll_users
                             WHERE mobile IS NOT NULL AND mobile != ''
                               AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(mobile, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                             LIMIT 1`,
                            [phone10]
                        );
                        if (mRows && mRows.length > 0) uId = mRows[0].id;
                    } else {
                        const [uRows]: any = await localMasterConn.query(
                            `SELECT id FROM payroll_users WHERE LOWER(username) = LOWER(?) AND (mobile IS NULL OR mobile = '') LIMIT 1`,
                            [targetOwner]
                        );
                        if (uRows && uRows.length > 0) uId = uRows[0].id;
                    }

                    if (!uId) {
                        const [uIns]: any = await localMasterConn.query(
                            `INSERT INTO payroll_users (username, password, full_name, mobile, email, role, is_super_admin, is_active, permissions)
                             VALUES (?, '', ?, ?, ?, 'Owner', 1, 1, '*')`,
                            [targetOwner, targetOwner, rawMobile || '', metadata.email || '']
                        );
                        uId = uIns.insertId;
                    }

                    const [existingComp]: any = await localMasterConn.query(
                        'SELECT id FROM payroll_companies WHERE db_name = ? LIMIT 1',
                        [dbName]
                    );
                    if (existingComp && existingComp.length > 0) {
                        localMasterCompanyId = existingComp[0].id;
                    } else {
                        const [cIns]: any = await localMasterConn.query(
                            `INSERT INTO payroll_companies (company_name, owner_name, phone_number, email, db_name, db_user, db_pass, db_host)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                            [metadata.companyName, metadata.ownerName || '', metadata.mobile || '', metadata.email || '', dbName, activeUser, activePass, localHost]
                        );
                        localMasterCompanyId = cIns.insertId;
                    }

                    if (localMasterCompanyId && uId) {
                        const [existingMem]: any = await localMasterConn.query(
                            'SELECT id FROM payroll_business_members WHERE business_id = ? AND user_id = ? LIMIT 1',
                            [localMasterCompanyId, uId]
                        );
                        if (!existingMem || existingMem.length === 0) {
                            await localMasterConn.query(
                                `INSERT INTO payroll_business_members (business_id, user_id, role, permissions, is_active)
                                 VALUES (?, ?, 'Owner', '*', 1)`,
                                [localMasterCompanyId, uId]
                            );
                        }
                    }

                    addLog(`Local master 'celeris_payroll' updated with tenant '${dbName}' (Master Company ID: ${localMasterCompanyId}).`, 'success');
                } finally {
                    await localMasterConn.end();
                }
            } catch (masterErr: any) {
                addLog(`Notice while updating local celeris_payroll master: ${masterErr.message}`, 'warning');
            }

            // Seed single company & owner row in local tenant DB using Master Company ID
            try {
                addLog(`Seeding initial company & owner details into local database '${dbName}' (Company ID: ${localMasterCompanyId || 'AUTO'})...`, 'info');
                const resolvedId = await seedTenantCompanyAndOwner(tenantConn, dbName, {
                    companyId: localMasterCompanyId ?? undefined,
                    companyName: metadata.companyName,
                    email: metadata.email,
                    phone: metadata.mobile,
                    ownerUsername: targetOwner,
                    role: 'Owner'
                });
                addLog(`Initial company (ID: ${resolvedId}) and owner seeded into local database '${dbName}'.`, 'success');
            } catch (seedErr: any) {
                addLog(`Notice during local tenant initial seed: ${seedErr.message}`, 'warning');
            }
        } finally {
            await tenantConn.end();
        }

        // Step 7: Preserve existing environment DB or initialize .env on first install
        addLog(`Persisting new local connection settings to environment...`, 'info');

        // Only initialize .env if no primary DB_NAME is configured yet; never overwrite an existing company's .env
        if (!process.env.DB_NAME || process.env.DB_NAME.trim() === '') {
            await syncActiveDbEnvironment({
                database: dbName,
                host: localHost,
                port: localPort,
                user: activeUser,
                password: activePass,
            });
        } else {
            addLog(`Existing environment DB '${process.env.DB_NAME}' preserved; new local tenant isolated to '${dbName}'.`, 'info');
        }

        addLog(`Offline Database provisioning workflow completed successfully for database '${dbName}'.`, 'success');

        return {
            success: true,
            licenseType: 'OFFLINE',
            dbName,
            dbUser: activeUser,
            dbHost: localHost,
            logs,
            message: `Database '${dbName}' provisioned and initialized successfully.`
        };

    } catch (error: any) {
        addLog(`Critical Error during Database Provisioning: ${error.message}`, 'error');
        return {
            success: false,
            licenseType: 'OFFLINE',
            message: error.message || 'Database provisioning failed',
            logs
        };
    }
}
