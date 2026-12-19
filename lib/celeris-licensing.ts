import mysql from 'mysql2/promise';
import { MYSQL_SCHEMA } from './mysql-schema';
import { getMasterDbConfig } from './db-config';
import { getActiveTenantDatabase, ensureCompanyAutoSundayCol } from './db';

export interface PayrollUser {
    id?: number;
    username: string;
    password?: string;
    full_name?: string;
    mobile?: string;
    email?: string;
    role?: string;
    is_super_admin?: number;
    is_active?: number;
    permissions?: string;
    created_at?: string;
    updated_at?: string;
}

export interface PayrollCompany {
    id?: number;
    company_name: string;
    owner_name?: string;
    phone_number?: string;
    email?: string;
    db_name: string;
    db_user: string;
    db_pass?: string;
    db_host: string;
    created_at?: string;
    updated_at?: string;
}

export interface PayrollBusinessMember {
    id?: number;
    business_id: number;
    user_id: number;
    role?: string;
    permissions?: string;
    is_active?: number;
    created_at?: string;
    updated_at?: string;
}

let masterPool: mysql.Pool | null = null;

interface CachedMasterLookupPool {
    key: string;
    pool: mysql.Pool;
}

declare global {
    var _celerisMasterLookupPool: CachedMasterLookupPool | undefined;
}

export async function ensureCelerisSchema(): Promise<mysql.Pool> {
    if (masterPool) return masterPool;

    const masterDbConfig = getMasterDbConfig();

    try {
        // Connect to server without database to create celeris_payroll if not exists
        try {
            const serverConn = await mysql.createConnection({
                host: masterDbConfig.host,
                port: masterDbConfig.port,
                user: masterDbConfig.user,
                password: masterDbConfig.password,
            });

            console.log(`[Celeris Licensing] Checking/creating master database \`${masterDbConfig.database}\`...`);
            await serverConn.query(`CREATE DATABASE IF NOT EXISTS \`${masterDbConfig.database}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
            await serverConn.end();
        } catch (createDbErr: any) {
            console.warn(`[Celeris Licensing] Notice when ensuring master DB existence (DB may already exist or user lacks CREATE privileges):`, createDbErr.message || createDbErr);
        }

        // Create pool connected to celeris_payroll
        masterPool = mysql.createPool({
            ...masterDbConfig,
            waitForConnections: true,
            connectionLimit: 10,
            queueLimit: 0,
        });

        const conn = await masterPool.getConnection();
        try {
            console.log('[Celeris Licensing] Initializing master tables if missing...');

            // Table 1: payroll_users
            await conn.query(`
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
            await ensureNonUniqueMasterUsernameIndex(conn);

            // Table 2: payroll_companies
            await conn.query(`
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

            // Table 3: payroll_business_members
            await conn.query(`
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
                  KEY \`idx_user_id\` (\`user_id\`),
                  CONSTRAINT \`fk_business_members_company\` FOREIGN KEY (\`business_id\`) REFERENCES \`payroll_companies\` (\`id\`) ON DELETE CASCADE,
                  CONSTRAINT \`fk_business_members_user\` FOREIGN KEY (\`user_id\`) REFERENCES \`payroll_users\` (\`id\`) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
            `);

            console.log('[Celeris Licensing] Master tables ready.');
        } finally {
            conn.release();
        }

        return masterPool!;
    } catch (error) {
        console.error('[Celeris Licensing] Failed to initialize master schema:', error);
        throw error;
    }
}

export interface TenantSeedData {
    companyId?: number;
    companyName: string;
    email?: string;
    phone?: string;
    ownerUsername: string;
    ownerFullName?: string;
    password?: string;
    role?: string;
}

export async function hasBusinessIdColumn(conn: { query: (sql: string, params?: any[]) => Promise<any> }): Promise<boolean> {
    try {
        const [cols]: any = await conn.query("SHOW COLUMNS FROM pr_company_master LIKE 'business_id'");
        return Array.isArray(cols) && cols.length > 0;
    } catch {
        return false;
    }
}

/**
 * Seeds `pr_company_master` and initial owner in `pr_users` for a tenant database.
 * Uses explicit `companyId` (matching Master `payroll_companies.id`) when available
 * so tenant `pr_company_id` stays 1:1 with Master DB without duplicate auto-increment rows.
 */
export async function seedTenantCompanyAndOwner(
    conn: mysql.Connection | mysql.Pool,
    dbName: string,
    seedData: TenantSeedData
): Promise<number> {
    const { companyId, companyName, email, phone, ownerUsername, password, role } = seedData;
    const targetCompId = companyId || 1;
    const targetRole = role || 'Owner';
    const targetUser = (ownerUsername || 'owner').trim();

    // 1. Seed or ensure matching company record in pr_company_master
    let compSeedRes: any = null;
    try {
        await ensureCompanyAutoSundayCol(conn);
        if (companyId) {
            const includeBusinessId = await hasBusinessIdColumn(conn);
            if (includeBusinessId) {
                [compSeedRes] = await conn.query(
                    `INSERT INTO pr_company_master (pr_company_id, business_id, pr_company_name, pr_email, pr_phone, pr_auto_sunday_week_off, pr_created_by, pr_is_active, pr_created_at)
                     VALUES (?, ?, ?, ?, ?, 0, ?, 1, NOW())
                     ON DUPLICATE KEY UPDATE 
                        business_id = COALESCE(business_id, VALUES(business_id)),
                        pr_company_name = VALUES(pr_company_name),
                        pr_email = COALESCE(VALUES(pr_email), pr_email),
                        pr_phone = COALESCE(VALUES(pr_phone), pr_phone)`,
                    [companyId, companyId, companyName, email || null, phone || null, targetUser || 'System']
                );
            } else {
                [compSeedRes] = await conn.query(
                    `INSERT INTO pr_company_master (pr_company_id, pr_company_name, pr_email, pr_phone, pr_auto_sunday_week_off, pr_created_by, pr_is_active, pr_created_at)
                     VALUES (?, ?, ?, ?, 0, ?, 1, NOW())
                     ON DUPLICATE KEY UPDATE 
                        pr_company_name = VALUES(pr_company_name),
                        pr_email = COALESCE(VALUES(pr_email), pr_email),
                        pr_phone = COALESCE(VALUES(pr_phone), pr_phone)`,
                    [companyId, companyName, email || null, phone || null, targetUser || 'System']
                );
            }
        } else {
            const [existingComps]: any = await conn.query(
                'SELECT pr_company_id FROM pr_company_master WHERE pr_company_name = ? LIMIT 1',
                [companyName]
            );
            if (!existingComps || existingComps.length === 0) {
                [compSeedRes] = await conn.query(
                    `INSERT INTO pr_company_master (pr_company_name, pr_email, pr_phone, pr_auto_sunday_week_off, pr_created_by, pr_is_active, pr_created_at)
                     VALUES (?, ?, ?, 0, ?, 1, NOW())`,
                    [companyName, email || null, phone || null, targetUser || 'System']
                );
            }
        }
        if (compSeedRes?.affectedRows === 1) {
            const compRecId = companyId || compSeedRes.insertId;
            await conn.query(
                `INSERT INTO pr_company_master_activity_logs (pr_company_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
                 VALUES (?, 'Company Master', 'pr_company_master', ?, 'INSERT', NULL, ?, ?)`,
                [compRecId, String(compRecId), JSON.stringify({ pr_company_id: compRecId, pr_company_name: companyName, pr_email: email || null, pr_phone: phone || null }), targetUser || 'System']
            ).catch(() => {});
        }
        console.log(`[Celeris Provisioning] Seeded company '${companyName}' into '${dbName}.pr_company_master'.`);
    } catch (compSeedErr: any) {
        console.warn(`[Celeris Provisioning] Notice seeding pr_company_master in '${dbName}': ${compSeedErr.message}`);
    }

    // 2. Seed owner user into pr_users scoped to the resolved company ID
    let resolvedCompId = targetCompId;
    try {
        const [actualComps]: any = companyId
            ? await conn.query('SELECT pr_company_id FROM pr_company_master WHERE pr_company_id = ? LIMIT 1', [companyId])
            : await conn.query('SELECT pr_company_id FROM pr_company_master WHERE pr_company_name = ? ORDER BY pr_company_id ASC LIMIT 1', [companyName]);
        resolvedCompId = actualComps?.[0]?.pr_company_id || targetCompId;

        const [existingUsers]: any = await conn.query('SELECT pr_user_id FROM pr_users WHERE pr_username = ?', [targetUser]);
        if (!existingUsers || existingUsers.length === 0) {
            const [userSeedRes]: any = await conn.query(
                `INSERT INTO pr_users (
                    pr_company_id, pr_username, pr_email, pr_phone, pr_password_hash, pr_role, pr_is_active, pr_created_by, pr_created_at
                ) VALUES (?, ?, ?, ?, ?, ?, 1, 'System/LicenseActivation', NOW())`,
                [resolvedCompId, targetUser, email || null, phone || null, password || '', targetRole]
            );
            await conn.query(
                `INSERT INTO pr_users_activity_logs (pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)
                 VALUES (?, NULL, 'User Management', 'pr_users', ?, 'INSERT', NULL, ?, 'System/LicenseActivation')`,
                [resolvedCompId, String(userSeedRes?.insertId || targetUser), JSON.stringify({ pr_user_id: userSeedRes?.insertId, pr_company_id: resolvedCompId, pr_username: targetUser, pr_email: email || null, pr_phone: phone || null, pr_role: targetRole })]
            ).catch(() => {});
        } else {
            await conn.query(
                `UPDATE pr_users SET 
                    pr_company_id = COALESCE(pr_company_id, ?),
                    pr_email = COALESCE(?, pr_email),
                    pr_phone = COALESCE(?, pr_phone),
                    pr_role = ?
                 WHERE pr_user_id = ?`,
                [resolvedCompId, email || null, phone || null, targetRole, existingUsers[0].pr_user_id]
            );
        }
        console.log(`[Celeris Provisioning] Seeded owner user '${targetUser}' into '${dbName}.pr_users' (companyId: ${resolvedCompId}).`);
    } catch (userSeedErr: any) {
        console.warn(`[Celeris Provisioning] Notice seeding pr_users in '${dbName}': ${userSeedErr.message}`);
    }

    return resolvedCompId;
}

/**
 * Connects to target db_host with target credentials, automatically creates `db_name`
 * and executes `MYSQL_SCHEMA` to set up all tenant tables.
 */
export async function provisionCompanyDatabase(config: {
    db_host: string;
    db_user: string;
    db_pass?: string;
    db_name: string;
    port?: number;
    seedData?: TenantSeedData;
}): Promise<boolean> {
    const { db_host, db_user, db_pass, db_name, port = 3306, seedData } = config;

    console.log(`[Celeris Provisioning] Connecting to host '${db_host}' to create database '${db_name}'...`);

    // Connect to host with admin credentials to create tenant DB if dedicated user lacks global CREATE privileges
    let conn: mysql.Connection;
    try {
        const adminUser = process.env.MYSQL_ADMIN_USER || process.env.ROOT_DB_USER || 'root';
        const adminPass = process.env.MYSQL_ADMIN_PASSWORD ?? process.env.ROOT_DB_PASSWORD ?? '';
        conn = await mysql.createConnection({
            host: db_host,
            port: port,
            user: adminUser,
            password: adminPass,
        });
    } catch {
        conn = await mysql.createConnection({
            host: db_host,
            port: port,
            user: db_user,
            password: db_pass || '',
        });
    }

    try {
        // Step 1: Create company database if not exists (non-fatal if DB already created via Webuzo and user lacks global CREATE)
        try {
            await conn.query(`CREATE DATABASE IF NOT EXISTS \`${db_name}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
            console.log(`[Celeris Provisioning] Database '${db_name}' created or already exists.`);
        } catch (createDbErr: any) {
            console.warn(`[Celeris Provisioning] CREATE DATABASE notice for '${db_name}': ${createDbErr.message}`);
        }

        // Step 2: Switch context to new database
        await conn.changeUser({ database: db_name });

        // Step 3: Check if application tables exist
        const [rows]: any = await conn.query("SHOW TABLES LIKE 'pr_company_master'");
        if (rows.length === 0) {
            console.log(`[Celeris Provisioning] Initializing tenant tables in '${db_name}'...`);
            await conn.query('SET FOREIGN_KEY_CHECKS = 0');
            const statements = MYSQL_SCHEMA.split(';').filter(s => s.trim() !== '');
            for (const statement of statements) {
                try {
                    await conn.query(statement);
                } catch (e: any) {
                    console.warn(`[Celeris Provisioning] Non-fatal schema statement error in '${db_name}': ${e.message}`);
                }
            }
            await conn.query('SET FOREIGN_KEY_CHECKS = 1');
            console.log(`[Celeris Provisioning] Tenant schema created successfully for '${db_name}'.`);
        } else {
            console.log(`[Celeris Provisioning] Tenant database '${db_name}' already initialized.`);
        }

        // Step 4: Seed Company and Owner user into tenant database
        if (seedData) {
            await seedTenantCompanyAndOwner(conn, db_name, seedData);
        }

        return true;
    } catch (error) {
        console.error(`[Celeris Provisioning] Error provisioning tenant database '${db_name}':`, error);
        throw error;
    } finally {
        await conn.end();
    }
}

export async function ensureNonUniqueMasterUsernameIndex(
    conn: { query: (sql: string, params?: any[]) => Promise<any> }
): Promise<void> {
    try {
        const [idxRows]: any = await conn.query(
            "SHOW INDEX FROM payroll_users WHERE Column_name = 'username' AND Non_unique = 0"
        );
        for (const idx of (idxRows || [])) {
            if (idx.Key_name && idx.Key_name !== 'PRIMARY') {
                await conn.query(`ALTER TABLE \`payroll_users\` DROP INDEX \`${idx.Key_name}\``);
            }
        }
    } catch {
        // Ignore if index is already non-unique or user lacks ALTER privilege
    }
}

async function findScopedMasterUserId(
    conn: mysql.Connection | mysql.Pool,
    opts: { trimmedUsername: string; phone10: string; companyId?: number; tenantDbName?: string }
): Promise<number | null> {
    const { trimmedUsername, phone10, companyId, tenantDbName } = opts;

    // 1. Prefer exact tenant DB match via payroll_companies -> payroll_business_members
    if (tenantDbName) {
        const [tenantRows]: any = await conn.query(
            `SELECT u.id, u.username, u.full_name, u.mobile
             FROM payroll_companies c
             INNER JOIN payroll_business_members bm ON bm.business_id = c.id
             INNER JOIN payroll_users u ON bm.user_id = u.id
             WHERE c.db_name = ?
               AND (
                   (? != '' AND (LOWER(u.username) = LOWER(?) OR LOWER(COALESCE(u.full_name, '')) = LOWER(?)))
                   OR (? != '' AND u.mobile IS NOT NULL AND u.mobile != '' AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.mobile, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?)
                   OR (? != '' AND LOWER(COALESCE(u.role, bm.role, '')) IN ('owner', 'superadmin', 'master') AND c.phone_number IS NOT NULL AND c.phone_number != '' AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(c.phone_number, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?)
               )
             ORDER BY (LOWER(u.username) = LOWER(?)) DESC, u.id ASC
             LIMIT 1`,
            [tenantDbName, trimmedUsername, trimmedUsername, trimmedUsername, phone10, phone10, phone10, phone10, trimmedUsername]
        );
        if (tenantRows && tenantRows.length > 0) {
            return tenantRows[0].id;
        }
    }

    // 2. Fallback to explicit companyId membership match
    if (companyId) {
        const [compRows]: any = await conn.query(
            `SELECT u.id
             FROM payroll_business_members bm
             INNER JOIN payroll_users u ON bm.user_id = u.id
             WHERE bm.business_id = ?
               AND (
                   (? != '' AND (LOWER(u.username) = LOWER(?) OR LOWER(COALESCE(u.full_name, '')) = LOWER(?)))
                   OR (? != '' AND u.mobile IS NOT NULL AND u.mobile != '' AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.mobile, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?)
               )
             ORDER BY (LOWER(u.username) = LOWER(?)) DESC, u.id ASC
             LIMIT 1`,
            [companyId, trimmedUsername, trimmedUsername, trimmedUsername, phone10, phone10, trimmedUsername]
        );
        if (compRows && compRows.length > 0) {
            return compRows[0].id;
        }
    }

    // 3. Match by exact 10-digit mobile (never match another client with a different mobile just because name is same)
    if (phone10) {
        const [mobileRows]: any = await conn.query(
            `SELECT id
             FROM payroll_users
             WHERE mobile IS NOT NULL AND mobile != ''
               AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(mobile, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
             ORDER BY (LOWER(username) = LOWER(?) OR LOWER(COALESCE(full_name, '')) = LOWER(?)) DESC, id ASC
             LIMIT 1`,
            [phone10, trimmedUsername, trimmedUsername]
        );
        if (mobileRows && mobileRows.length > 0) {
            return mobileRows[0].id;
        }
        return null;
    }

    // 4. Only if no tenant/company/mobile context exists, match strictly unique username
    if (trimmedUsername) {
        const [userRows]: any = await conn.query(
            'SELECT id FROM payroll_users WHERE LOWER(username) = LOWER(?) LIMIT 2',
            [trimmedUsername]
        );
        if (userRows && userRows.length === 1) {
            return userRows[0].id;
        }
    }

    return null;
}

/**
 * Registers a user, registers a company, links them in business members,
 * and automatically provisions the tenant database.
 */
export async function registerCompanyAndProvision(params: {
    company: {
        company_name: string;
        owner_name?: string;
        phone_number?: string;
        email?: string;
        db_name: string;
        db_user: string;
        db_pass?: string;
        db_host: string;
    };
    user: {
        username: string;
        password?: string;
        full_name?: string;
        mobile?: string;
        email?: string;
        role?: string;
        is_super_admin?: number;
        permissions?: string;
    };
    skipProvision?: boolean;
}) {
    const pool = await ensureCelerisSchema();
    const conn = await pool.getConnection();

    try {
        await conn.beginTransaction();

        // 1. Create or fetch User strictly by 10-digit mobile (same name with different mobile is a DIFFERENT client)
        const requestedUsername = params.user.username.trim();
        const rawMobile = (params.user.mobile || params.company.phone_number || '').trim();
        const cleanDigits = rawMobile.replace(/\D/g, '');
        const phone10 = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : '';

        let userId: number | null = null;
        if (phone10) {
            const [mobileRows]: any = await conn.query(
                `SELECT id
                 FROM payroll_users
                 WHERE mobile IS NOT NULL AND mobile != ''
                   AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(mobile, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                 ORDER BY (LOWER(username) = LOWER(?) OR LOWER(COALESCE(full_name, '')) = LOWER(?)) DESC, id ASC
                 LIMIT 1`,
                [phone10, requestedUsername, requestedUsername]
            );
            if (mobileRows && mobileRows.length > 0) {
                userId = mobileRows[0].id;
            }
        } else {
            const [userRows]: any = await conn.query(
                `SELECT id FROM payroll_users
                 WHERE LOWER(username) = LOWER(?) AND (mobile IS NULL OR mobile = '')
                 LIMIT 1`,
                [requestedUsername]
            );
            if (userRows && userRows.length > 0) {
                userId = userRows[0].id;
            }
        }

        if (!userId) {
            const [insertUserResult]: any = await conn.query(
                `INSERT INTO payroll_users (username, password, full_name, mobile, email, role, is_super_admin, is_active, permissions)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
                [
                    requestedUsername,
                    params.user.password ?? '',
                    params.user.full_name?.trim() || requestedUsername,
                    rawMobile || null,
                    params.user.email?.trim() || null,
                    params.user.role?.trim() || null,
                    params.user.is_super_admin ?? 0,
                    params.user.permissions?.trim() || null
                ]
            );
            userId = insertUserResult.insertId;
        }

        // 2. Create or fetch Company Record from celeris_payroll strictly by db_name (never match another tenant by company_name)
        let companyId: number;
        const [existingCompRows]: any = await conn.query(
            'SELECT id FROM payroll_companies WHERE db_name = ? LIMIT 1',
            [params.company.db_name]
        );

        if (existingCompRows && existingCompRows.length > 0) {
            companyId = existingCompRows[0].id;
            await conn.query(
                `UPDATE payroll_companies SET 
                    company_name = ?, 
                    owner_name = ?, 
                    phone_number = ?, 
                    email = ?
                WHERE id = ?`,
                [
                    params.company.company_name,
                    params.company.owner_name?.trim() || null,
                    params.company.phone_number?.trim() || null,
                    params.company.email?.trim() || null,
                    companyId
                ]
            );
        } else {
            const [insertCompanyResult]: any = await conn.query(
                `INSERT INTO payroll_companies (company_name, owner_name, phone_number, email, db_name, db_user, db_pass, db_host)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    params.company.company_name,
                    params.company.owner_name?.trim() || null,
                    params.company.phone_number?.trim() || null,
                    params.company.email?.trim() || null,
                    params.company.db_name,
                    params.company.db_user,
                    params.company.db_pass ?? '',
                    params.company.db_host
                ]
            );
            companyId = insertCompanyResult.insertId;
        }

        // 3. Link User and Company in payroll_business_members
        const [existingMember]: any = await conn.query(
            'SELECT id FROM payroll_business_members WHERE business_id = ? AND user_id = ? LIMIT 1',
            [companyId, userId]
        );

        if (!existingMember || existingMember.length === 0) {
            await conn.query(
                `INSERT INTO payroll_business_members (business_id, user_id, role, permissions, is_active)
                 VALUES (?, ?, ?, ?, 1)`,
                [
                    companyId,
                    userId,
                    params.user.role?.trim() || null,
                    params.user.permissions?.trim() || null
                ]
            );
        }

        await conn.commit();

        // 4. Automatic Creation of Tenant DB (Post-commit) unless caller is already managing tenant seeding
        if (!params.skipProvision) {
            try {
                await provisionCompanyDatabase({
                    db_host: params.company.db_host,
                    db_user: params.company.db_user,
                    db_pass: params.company.db_pass,
                    db_name: params.company.db_name,
                    seedData: {
                        companyId,
                        companyName: params.company.company_name,
                        email: params.company.email,
                        phone: params.company.phone_number,
                        ownerUsername: params.user.username,
                        ownerFullName: params.user.full_name,
                        password: params.user.password,
                        role: params.user.role || 'Owner',
                    }
                });
            } catch (provErr: any) {
                console.warn(`[Celeris Provisioning] Tenant DB creation notice: ${provErr.message}`);
            }
        }

        return {
            success: true,
            userId,
            companyId,
            db_name: params.company.db_name
        };
    } catch (error) {
        await conn.rollback();
        console.error('[Celeris Licensing] Registration & Provisioning failed:', error);
        throw error;
    } finally {
        conn.release();
    }
}

/**
 * Syncs updated user password to celeris_payroll / sreevathsan_celeris_payroll master database (payroll_users table)
 */
export async function syncUserPasswordToCeleris(
    username: string,
    hashedPassword: string,
    mobile?: string,
    companyId?: number,
    dbName?: string
): Promise<boolean> {
    try {
        const masterPool = await ensureCelerisSchema();
        const cleanMobile = mobile ? String(mobile).trim().replace(/\D/g, '') : '';
        const phone10 = cleanMobile.length >= 10 ? cleanMobile.slice(-10) : '';
        const trimmedUsername = (username || '').trim();
        const tenantDbName = (dbName || getActiveTenantDatabase() || '').trim() || undefined;

        if (!trimmedUsername && !phone10) {
            console.warn('[Celeris Licensing] syncUserPasswordToCeleris skipped: no username or valid mobile provided.');
            return false;
        }

        // Resolve exact master company ID for tenantDbName when available
        let resolvedMasterCompanyId = companyId;
        if (tenantDbName) {
            try {
                const [mcRows]: any = await masterPool.query(
                    'SELECT id FROM payroll_companies WHERE db_name = ? LIMIT 1',
                    [tenantDbName]
                );
                if (mcRows && mcRows.length > 0) {
                    resolvedMasterCompanyId = mcRows[0].id;
                }
            } catch {}
        }

        let masterUserId = await findScopedMasterUserId(masterPool, {
            trimmedUsername,
            phone10,
            companyId: resolvedMasterCompanyId,
            tenantDbName,
        });

        if (masterUserId) {
            await masterPool.query('UPDATE payroll_users SET password = ? WHERE id = ?', [hashedPassword, masterUserId]);
            console.log(`[Celeris Licensing] Synced password to master DB for user ID ${masterUserId} ('${trimmedUsername}')`);
        } else if (trimmedUsername) {
            const [insRes]: any = await masterPool.query(
                `INSERT INTO payroll_users (username, full_name, password, mobile, role, is_active)
                 VALUES (?, ?, ?, ?, 'user', 1)`,
                [trimmedUsername, trimmedUsername, hashedPassword, mobile || '']
            );
            masterUserId = insRes?.insertId || null;
            console.log(`[Celeris Licensing] Inserted new payroll_users record '${trimmedUsername}' in master DB`);
        }

        // Link company membership in payroll_business_members if resolvedMasterCompanyId is known
        if (resolvedMasterCompanyId && masterUserId) {
            try {
                const [existingMb]: any = await masterPool.query(
                    `SELECT id FROM payroll_business_members WHERE business_id = ? AND user_id = ? LIMIT 1`,
                    [resolvedMasterCompanyId, masterUserId]
                );
                if (!existingMb || existingMb.length === 0) {
                    await masterPool.query(
                        `INSERT INTO payroll_business_members (business_id, user_id, role, permissions, is_active)
                         VALUES (?, ?, 'user', '*', 1)`,
                        [resolvedMasterCompanyId, masterUserId]
                    );
                    console.log(`[Celeris Licensing] Linked user ID ${masterUserId} to company ${resolvedMasterCompanyId} in payroll_business_members`);
                }
            } catch (mbErr: any) {
                console.warn(`[Celeris Licensing] Business membership link notice: ${mbErr.message}`);
            }
        }

        // Also sync to local celeris_payroll on localhost if masterHost is remote
        try {
            const masterConfig = getMasterDbConfig();
            if (masterConfig.host !== 'localhost' && masterConfig.host !== '127.0.0.1') {
                const localConn = await mysql.createConnection({
                    host: 'localhost',
                    port: 3306,
                    user: 'root',
                    password: '',
                    database: 'celeris_payroll'
                });
                await ensureNonUniqueMasterUsernameIndex(localConn);
                let localUserId = await findScopedMasterUserId(localConn, {
                    trimmedUsername,
                    phone10,
                    companyId: resolvedMasterCompanyId,
                    tenantDbName,
                });
                if (localUserId) {
                    await localConn.query('UPDATE payroll_users SET password = ? WHERE id = ?', [hashedPassword, localUserId]);
                } else if (trimmedUsername) {
                    const [locIns]: any = await localConn.query(
                        `INSERT INTO payroll_users (username, full_name, password, mobile, role, is_active)
                         VALUES (?, ?, ?, ?, 'user', 1)`,
                        [trimmedUsername, trimmedUsername, hashedPassword, mobile || '']
                    );
                    localUserId = locIns?.insertId || null;
                }
                if (resolvedMasterCompanyId && localUserId) {
                    const [locMb]: any = await localConn.query(
                        `SELECT id FROM payroll_business_members WHERE business_id = ? AND user_id = ? LIMIT 1`,
                        [resolvedMasterCompanyId, localUserId]
                    );
                    if (!locMb || locMb.length === 0) {
                        await localConn.query(
                            `INSERT INTO payroll_business_members (business_id, user_id, role, permissions, is_active)
                             VALUES (?, ?, 'user', '*', 1)`,
                            [resolvedMasterCompanyId, localUserId]
                        );
                    }
                }
                await localConn.end();
                console.log(`[Celeris Licensing] Synced password to local celeris_payroll fallback for user '${trimmedUsername}'`);
            }
        } catch (localErr: any) {
            // Local fallback notice (non-fatal)
        }

        return true;
    } catch (err: any) {
        console.error(`[Celeris Licensing] Warning: Failed to sync password to celeris_payroll:`, err.message || err);
        return false;
    }
}

export interface MasterCompanyInfo {
    company_id: number;
    company_name: string;
    company_code?: string | null;
    phone_number?: string | null;
    owner_name?: string | null;
    db_name: string;
    db_user: string;
    db_pass?: string | null;
    db_host: string;
    user_id?: number | null;
    username?: string | null;
    user_password?: string | null;
    user_role?: string | null;
}

function getMasterCandidateTargets() {
    const masterDbConfig = getMasterDbConfig();
    const isExplicitOffline =
        process.env.IS_OFFLINE === 'true' ||
        process.env.OFFLINE_MODE === 'true' ||
        process.env.NEXT_PUBLIC_LICENSE_TYPE === 'OFFLINE';

    const candidateDatabases = Array.from(new Set([
        masterDbConfig.database,
        'sreevathsan_celeris_payroll',
        'celeris_payroll'
    ].filter(Boolean))) as string[];

    const isConfiguredLocal = masterDbConfig.host === 'localhost' || masterDbConfig.host === '127.0.0.1';
    const isExplicitRemote = !isExplicitOffline && Boolean(process.env.MASTER_DB_HOST?.trim()) && !isConfiguredLocal;

    const candidateHosts = (isExplicitOffline && !process.env.MASTER_DB_HOST?.trim())
        ? [
            { host: 'localhost', port: 3306, user: 'root', password: '', timeout: 800 },
            { host: '127.0.0.1', port: 3306, user: 'root', password: '', timeout: 800 },
        ]
        : isExplicitRemote
            ? [
                // Remote online mode: allow up to 15s for slow WAN/MySQL cold handshake and never leak stale localhost rows
                {
                    host: masterDbConfig.host,
                    port: masterDbConfig.port,
                    user: masterDbConfig.user,
                    password: masterDbConfig.password,
                    timeout: 15000
                },
            ]
            : [
                // Localhost or unconfigured remote host with localhost fallback
                {
                    host: masterDbConfig.host,
                    port: masterDbConfig.port,
                    user: masterDbConfig.user,
                    password: masterDbConfig.password,
                    timeout: isConfiguredLocal ? 800 : 15000
                },
                { host: 'localhost', port: 3306, user: 'root', password: '', timeout: 800 },
                { host: '127.0.0.1', port: 3306, user: 'root', password: '', timeout: 800 },
            ];

    return { candidateHosts, candidateDatabases };
}

function isMasterPoolAlive(pool: mysql.Pool | null | undefined): boolean {
    if (!pool) return false;
    const raw = pool as any;
    return !raw._closed && !raw.ended;
}

function resetMasterLookupPool() {
    const cached = globalThis._celerisMasterLookupPool;
    globalThis._celerisMasterLookupPool = undefined;
    if (cached && isMasterPoolAlive(cached.pool)) {
        try {
            Promise.resolve(cached.pool.end()).catch(() => { });
        } catch { }
    }
}

async function acquireMasterLookupConnection(): Promise<{ conn: mysql.PoolConnection; release: () => void } | null> {
    const { candidateHosts, candidateDatabases } = getMasterCandidateTargets();
    const cached = globalThis._celerisMasterLookupPool;
    const primaryHost = candidateHosts[0];
    const expectedPrefix = primaryHost ? `${primaryHost.host}:${primaryHost.port}:${primaryHost.user}:` : '';

    if (cached && isMasterPoolAlive(cached.pool)) {
        if (!expectedPrefix || cached.key.startsWith(expectedPrefix)) {
            try {
                const conn = await cached.pool.getConnection();
                return { conn, release: () => conn.release() };
            } catch {
                resetMasterLookupPool();
            }
        } else {
            resetMasterLookupPool();
        }
    }

    for (const ch of candidateHosts) {
        if (!ch.host) continue;
        let hostReachable = true;
        for (const dbName of candidateDatabases) {
            if (!hostReachable) break;
            const candidatePool = mysql.createPool({
                host: ch.host,
                port: ch.port,
                user: ch.user,
                password: ch.password,
                database: dbName,
                waitForConnections: true,
                connectionLimit: 5,
                queueLimit: 0,
                enableKeepAlive: true,
                keepAliveInitialDelay: 10000,
                connectTimeout: ch.timeout,
            });
            try {
                const conn = await candidatePool.getConnection();
                const key = `${ch.host}:${ch.port}:${ch.user}:${dbName}`;
                globalThis._celerisMasterLookupPool = { key, pool: candidatePool };
                return { conn, release: () => conn.release() };
            } catch (err: any) {
                candidatePool.end().catch(() => { });
                if (err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' || err.code === 'EACCES' || err.code === 'ENOTFOUND') {
                    hostReachable = false;
                }
            }
        }
    }
    return null;
}

function isMasterConnectionError(err: any): boolean {
    if (!err) return false;
    const code = err.code || err.errno;
    return Boolean(
        err.fatal ||
        code === 'PROTOCOL_CONNECTION_LOST' ||
        code === 'ECONNRESET' ||
        code === 'ECONNABORTED' ||
        code === 'ETIMEDOUT' ||
        code === 'EPIPE'
    );
}

/**
 * Robust helper to obtain a connection to the Master Database (celeris_payroll / sreevathsan_celeris_payroll)
 */
export async function getMasterDatabaseConnection(): Promise<mysql.Connection | null> {
    const { candidateHosts, candidateDatabases } = getMasterCandidateTargets();

    for (const ch of candidateHosts) {
        if (!ch.host) continue;
        let hostReachable = true;
        for (const dbName of candidateDatabases) {
            if (!hostReachable) break;
            try {
                const conn = await mysql.createConnection({
                    host: ch.host,
                    port: ch.port,
                    user: ch.user,
                    password: ch.password,
                    database: dbName,
                    connectTimeout: ch.timeout
                });
                return conn;
            } catch (err: any) {
                // If connection failed due to network / refused / access, skip remaining DBs on this dead host
                if (err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' || err.code === 'EACCES' || err.code === 'ENOTFOUND') {
                    hostReachable = false;
                }
            }
        }
    }
    return null;
}

/**
 * Queries the Master Database for all companies associated with a mobile number or username
 */
export async function findCompaniesByMobileOrUsername(identifier: string): Promise<MasterCompanyInfo[]> {
    const trimmed = (identifier || '').trim();
    if (!trimmed) return [];

    const digits = trimmed.replace(/[\s\-\+]/g, '');
    const phone10 = digits.length >= 10 ? digits.slice(-10) : digits;

    for (let attempt = 0; attempt < 2; attempt++) {
        const acquired = await acquireMasterLookupConnection();
        if (!acquired) {
            console.warn('[findCompaniesByMobileOrUsername] Could not connect to Master DB');
            return [];
        }

        const { conn, release } = acquired;
        let released = false;
        const releaseOnce = () => {
            if (!released) {
                released = true;
                try {
                    release();
                } catch { }
            }
        };
        try {
            // Only associate a mobile number when identifier looks like a username (not already pure digits)
            let associatedMobile = '';
            if (!/^\d{7,}$/.test(digits)) {
                try {
                    const [uRows]: any = await conn.query(
                        'SELECT DISTINCT mobile FROM payroll_users WHERE LOWER(username) = LOWER(?) AND mobile IS NOT NULL AND mobile != "" LIMIT 2',
                        [trimmed]
                    );
                    if (uRows && uRows.length === 1 && uRows[0].mobile) {
                        const uDigits = uRows[0].mobile.replace(/[\s\-\+]/g, '');
                        associatedMobile = uDigits.length >= 10 ? uDigits.slice(-10) : uDigits;
                    }
                } catch { }
            }

            const query = `
                SELECT DISTINCT 
                    c.id AS company_id, 
                    c.company_name, 
                    c.company_code, 
                    c.phone_number, 
                    c.owner_name, 
                    c.db_name, 
                    c.db_user, 
                    c.db_pass, 
                    c.db_host, 
                    u.id AS user_id, 
                    u.username,
                    u.password AS user_password,
                    u.role AS user_role
                FROM payroll_companies c
                LEFT JOIN payroll_business_members bm ON bm.business_id = c.id
                LEFT JOIN payroll_users u ON bm.user_id = u.id
                WHERE (
                    (u.id IS NOT NULL AND (
                        LOWER(u.username) = LOWER(?)
                        OR u.mobile = ?
                        OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.mobile, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                        OR (? != '' AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.mobile, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?)
                    ))
                    OR c.phone_number = ?
                    OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(c.phone_number, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                    OR (? != '' AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(c.phone_number, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?)
                )
                ORDER BY c.company_name ASC
            `;

            const [rows]: any = await conn.query(query, [
                trimmed, trimmed, phone10,
                associatedMobile, associatedMobile,
                trimmed, phone10,
                associatedMobile, associatedMobile
            ]);

            const seen = new Set<string>();
            const uniqueCompanies: MasterCompanyInfo[] = [];

            for (const row of (rows || [])) {
                const key = `${row.company_id}_${row.db_name}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    uniqueCompanies.push(row);
                }
            }

            return uniqueCompanies;
        } catch (err: any) {
            releaseOnce();
            if (attempt === 0 && isMasterConnectionError(err)) {
                resetMasterLookupPool();
                continue;
            }
            console.error('[findCompaniesByMobileOrUsername] Query error:', err.message);
            return [];
        } finally {
            releaseOnce();
        }
    }

    return [];
}

/**
 * Lists all registered companies in the Master Database for fallback tenant lookup.
 */
export async function listAllMasterCompanies(): Promise<MasterCompanyInfo[]> {
    for (let attempt = 0; attempt < 2; attempt++) {
        const acquired = await acquireMasterLookupConnection();
        if (!acquired) {
            return [];
        }

        const { conn, release } = acquired;
        let released = false;
        const releaseOnce = () => {
            if (!released) {
                released = true;
                try {
                    release();
                } catch { }
            }
        };

        try {
            const [rows]: any = await conn.query(
                `SELECT
                    c.id AS company_id,
                    c.company_name,
                    c.company_code,
                    c.phone_number,
                    c.owner_name,
                    c.db_name,
                    c.db_user,
                    c.db_pass,
                    c.db_host
                 FROM payroll_companies c
                 WHERE c.db_name IS NOT NULL AND c.db_name != ''
                 ORDER BY c.id ASC`
            );

            const seen = new Set<string>();
            const uniqueCompanies: MasterCompanyInfo[] = [];
            for (const row of (rows || [])) {
                const key = String(row.db_name || '').toLowerCase().trim();
                if (key && !seen.has(key)) {
                    seen.add(key);
                    uniqueCompanies.push(row);
                }
            }
            return uniqueCompanies;
        } catch (err: any) {
            releaseOnce();
            if (attempt === 0 && isMasterConnectionError(err)) {
                resetMasterLookupPool();
                continue;
            }
            console.warn('[listAllMasterCompanies] Query notice:', err.message);
            return [];
        } finally {
            releaseOnce();
        }
    }

    return [];
}


