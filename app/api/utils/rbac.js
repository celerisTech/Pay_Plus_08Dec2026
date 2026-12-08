import { executeQuery } from './db';

/**
 * Ensures user-specific permissions table exists.
 */
export async function ensureUserPermissionsTable() {
    try {
        await executeQuery(`
            CREATE TABLE IF NOT EXISTS pr_user_permissions (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                pr_company_id INT DEFAULT NULL,
                module_code VARCHAR(100) NOT NULL,
                permission_id INT NULL,
                can_view TINYINT(1) DEFAULT 0,
                can_create TINYINT(1) DEFAULT 0,
                can_edit TINYINT(1) DEFAULT 0,
                can_delete TINYINT(1) DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY uk_user_module (user_id, module_code),
                KEY idx_user_id (user_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        `);
    } catch (err) {
        console.warn('ensureUserPermissionsTable warning:', err);
    }
}

/**
 * Ensures RBAC tables (roles, pr_role_permission, user_roles, pr_user_permissions) exist in MySQL.
 * Uses global singleton promise and fast table existence checks to avoid pool starvation and deadlocks.
 */
export async function ensureRbacTables() {
    await ensureUserPermissionsTable();
    if (globalThis._rbacInitialized) return;
    if (globalThis._rbacInitPromise) {
        return globalThis._rbacInitPromise;
    }

    globalThis._rbacInitPromise = (async () => {
        try {
            // Fast check: if roles and pr_role_permission exist and are populated, we are done
            try {
                const check = await executeQuery("SELECT 1 FROM pr_role_permission LIMIT 1");
                if (Array.isArray(check) && check.length > 0) {
                    globalThis._rbacInitialized = true;
                    return;
                }
            } catch (fastCheckErr) {
                // Table might not exist yet, proceed with setup
            }

            // 1. Roles table
            await executeQuery(`
                CREATE TABLE IF NOT EXISTS roles (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    name VARCHAR(100) NOT NULL UNIQUE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
            `);

            // Insert default roles if empty
            const roleCount = await executeQuery('SELECT COUNT(*) as cnt FROM roles');
            if (roleCount[0]?.cnt === 0) {
                await executeQuery(`
                    INSERT IGNORE INTO roles (name) VALUES ('OWNER');
                `);
            }

            // 2. Ensure core modules exist in pr_module_master
            try {
                await executeQuery(`
                    INSERT INTO pr_module_master (pr_module_code, pr_module_name, pr_is_active) 
                    SELECT 'MY_LEAVE', 'Personal Leave (My Leave)', 1 
                    FROM DUAL 
                    WHERE NOT EXISTS (SELECT 1 FROM pr_module_master WHERE pr_module_code = 'MY_LEAVE')
                `);
                await executeQuery(`
                    INSERT INTO pr_module_master (pr_module_code, pr_module_name, pr_is_active) 
                    SELECT 'MOBILE_ACCESS', 'Allow Employee Mobile Access', 1 
                    FROM DUAL 
                    WHERE NOT EXISTS (SELECT 1 FROM pr_module_master WHERE pr_module_code = 'MOBILE_ACCESS')
                `);
                await executeQuery(`
                    INSERT INTO pr_module_master (pr_module_code, pr_module_name, pr_is_active) 
                    SELECT 'MOBILE_REGISTRATION', 'Allow Mobile App Account Creation', 1 
                    FROM DUAL 
                    WHERE NOT EXISTS (SELECT 1 FROM pr_module_master WHERE pr_module_code = 'MOBILE_REGISTRATION')
                `);
                await executeQuery(`
                    UPDATE pr_module_master 
                    SET pr_module_name = 'Allow Mobile App Account Creation' 
                    WHERE pr_module_code = 'MOBILE_REGISTRATION'
                `);
            } catch (modErr) {}

            // 3. Role Permissions table
            await executeQuery(`
                CREATE TABLE IF NOT EXISTS pr_role_permission (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    role_id INT NULL,
                    pr_role_name VARCHAR(100) NOT NULL,
                    pr_permission_id INT NOT NULL,
                    pr_can_view TINYINT(1) DEFAULT 0,
                    pr_can_create TINYINT(1) DEFAULT 0,
                    pr_can_edit TINYINT(1) DEFAULT 0,
                    pr_can_delete TINYINT(1) DEFAULT 0,
                    UNIQUE KEY uk_role_perm (pr_role_name, pr_permission_id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
            `);

            // Migration: Ensure pr_permission_id and pr_module_id columns exist on pre-existing pr_role_permission table
            try {
                const cols = await executeQuery("SHOW COLUMNS FROM pr_role_permission");
                if (Array.isArray(cols)) {
                    const hasPrPermId = cols.some((c) => c.Field === 'pr_permission_id');
                    const hasPermId = cols.some((c) => c.Field === 'permission_id');
                    const hasPrModId = cols.some((c) => c.Field === 'pr_module_id');
                    const hasRoleId = cols.some((c) => c.Field === 'role_id');

                    if (!hasRoleId) {
                        const idCol = cols.some((c) => c.Field === 'id') ? 'id' : (cols.some((c) => c.Field === 'pr_role_permission_id') ? 'pr_role_permission_id' : null);
                        await executeQuery(`ALTER TABLE pr_role_permission ADD COLUMN role_id INT NULL ${idCol ? `AFTER ${idCol}` : ''}`);
                    }

                    if (!hasPrPermId) {
                        await executeQuery("ALTER TABLE pr_role_permission ADD COLUMN pr_permission_id INT NULL AFTER pr_role_name");
                        if (hasPermId) {
                            await executeQuery("UPDATE pr_role_permission SET pr_permission_id = permission_id WHERE pr_permission_id IS NULL");
                        }
                    }

                    if (!hasPrModId) {
                        await executeQuery("ALTER TABLE pr_role_permission ADD COLUMN pr_module_id INT NULL AFTER pr_permission_id");
                    }
                }
            } catch (migErr) {
                console.warn('[RBAC Migration Notice]:', migErr.message);
            }

            // 4. User Roles table
            await executeQuery(`
                CREATE TABLE IF NOT EXISTS user_roles (
                    user_id INT NOT NULL,
                    role_id INT NOT NULL,
                    PRIMARY KEY (user_id, role_id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
            `);

            // 5. Seed initial role permissions in bulk if table is empty
            const rpCount = await executeQuery('SELECT COUNT(*) as cnt FROM pr_role_permission');
            if (rpCount[0]?.cnt === 0) {
                const defaultRoles = ['OWNER'];
                for (const rName of defaultRoles) {
                    await executeQuery('INSERT IGNORE INTO roles (name) VALUES (?)', [rName]);
                }
                const allRoles = await executeQuery('SELECT id, name FROM roles');
                const allModules = await executeQuery('SELECT pr_module_id, pr_module_code FROM pr_module_master');

                if (Array.isArray(allRoles) && Array.isArray(allModules) && allModules.length > 0) {
                    const values = [];
                    for (const r of allRoles) {
                        const rName = (r.name || '').toUpperCase();
                        const isManagement = rName === 'OWNER';
                        for (const m of allModules) {
                            const isMobile = ['MOBILE_ACCESS', 'MOBILE_REGISTRATION'].includes(m.pr_module_code);
                            // Mobile login and self-registration default to disabled until explicitly enabled per role
                            const defaultView = isMobile ? 0 : (isManagement ? 1 : 0);
                            const defaultAct = isMobile ? 0 : (isManagement ? 1 : 0);
                            values.push([r.id, rName, m.pr_module_id, m.pr_module_id, defaultView, defaultAct, defaultAct, defaultAct]);
                        }
                    }
                    if (values.length > 0) {
                        for (let i = 0; i < values.length; i += 100) {
                            const chunk = values.slice(i, i + 100);
                            const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
                            const flatValues = chunk.flat();
                            await executeQuery(
                                `INSERT IGNORE INTO pr_role_permission (role_id, pr_role_name, pr_permission_id, pr_module_id, pr_can_view, pr_can_create, pr_can_edit, pr_can_delete) VALUES ${placeholders}`,
                                flatValues
                            );
                        }
                    }
                }
            }

            globalThis._rbacInitialized = true;
        } catch (e) {
            console.error('[RBAC Init Notice]:', e);
        } finally {
            globalThis._rbacInitPromise = null;
        }
    })();

    return globalThis._rbacInitPromise;
}

/**
 * Removes obsolete module codes from pr_role_permission and pr_module_master.
 */
export async function cleanupRemovedModules(moduleCodes) {
    if (!moduleCodes || moduleCodes.length === 0) return;
    try {
        const placeholders = moduleCodes.map(() => '?').join(',');
        const rows = await executeQuery(
            `SELECT pr_module_id FROM pr_module_master WHERE pr_module_code IN (${placeholders})`,
            moduleCodes
        );
        if (Array.isArray(rows) && rows.length > 0) {
            const ids = rows.map(r => r.pr_module_id);
            const idPlaceholders = ids.map(() => '?').join(',');
            await executeQuery(
                `DELETE FROM pr_role_permission WHERE pr_module_id IN (${idPlaceholders}) OR pr_permission_id IN (${idPlaceholders})`,
                [...ids, ...ids]
            );
            await executeQuery(
                `DELETE FROM pr_module_master WHERE pr_module_id IN (${idPlaceholders})`,
                ids
            );
        }
    } catch {}
}
