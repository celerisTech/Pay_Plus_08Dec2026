import mysql from 'mysql2/promise';
import { MYSQL_SCHEMA } from './mysql-schema';
import { ensureCelerisSchema } from './celeris-licensing';
import { getDbConfig } from './db-config';

// Database configuration loaded dynamically from env
const dbConfig = getDbConfig();

let pool: mysql.Pool | null = null;

export async function resetMysqlDbPool() {
    if (pool) {
        try {
            await pool.end();
        } catch {}
        pool = null;
    }
}

async function getPool() {
    if (!pool) {
        try {
            const currentConfig = getDbConfig();
            // First, ensure central celeris_payroll master schema & 3 tables exist
            try {
                await ensureCelerisSchema();
            } catch (celerisErr) {
                console.warn('[MySQL] Could not initialize celeris_payroll master schema:', celerisErr);
            }

            // Next, try to connect without a database to create tenant DB if it doesn't exist
            const connection = await mysql.createConnection({
                host: currentConfig.host,
                port: currentConfig.port,
                user: currentConfig.user,
                password: currentConfig.password,
            });

            if (currentConfig.database && currentConfig.database.trim() !== '') {
                console.log(`[MySQL] Ensuring database '${currentConfig.database}' exists...`);
                await connection.query(`CREATE DATABASE IF NOT EXISTS \`${currentConfig.database}\``);
            }
            await connection.end();

            // Create the pool with the database specified
            pool = mysql.createPool(currentConfig);

            // Test connection and initialize schema
            const conn = await pool.getConnection();
            try {
                console.log('[MySQL] Connected to database. Initializing schema if needed...');

                // Check if a sample table exists
                const [rows]: any = await conn.query("SHOW TABLES LIKE 'pr_company_master'");
                if (rows.length === 0) {
                    console.log('[MySQL] Initializing new MySQL database schema...');
                    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
                    const statements = MYSQL_SCHEMA.split(';').filter(s => s.trim() !== '');
                    for (const statement of statements) {
                        if (statement.trim()) {
                            await conn.query(statement);
                        }
                    }
                    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
                    console.log('[MySQL] Database schema initialized successfully.');
                } else {
                    console.log('[MySQL] Database already initialized.');
                }
            } finally {
                conn.release();
            }
        } catch (error) {
            console.error('[MySQL] Critical Error during DB initialization:', error);
            throw error;
        }
    }
    return pool;
}

// Mimic the interface from the existing lib/db.ts
const dbWrapper = {
    async query<T = any>(sql: string, params: any[] = []): Promise<[T, any]> {
        const pool = await getPool();
        try {
            // Replace SQLite specific "INSERT OR IGNORE" with MySQL "INSERT IGNORE"
            const mysqlSql = sql.replace(/INSERT OR IGNORE/gi, 'INSERT IGNORE');

            // Replace "?" with correctly handled MySQL parameters (mysql2 does this automatically)
            const [rows, fields] = await pool.query(mysqlSql, params);
            return [rows as unknown as T, fields];
        } catch (error) {
            console.error('[MySQL] Database Query Error:', sql, params, error);
            throw error;
        }
    },

    async execute<T = any>(sql: string, params: any[] = []): Promise<[T, any]> {
        const pool = await getPool();
        try {
            const mysqlSql = sql.replace(/INSERT OR IGNORE/gi, 'INSERT IGNORE');
            const [result, fields] = await pool.execute(mysqlSql, params);
            return [result as unknown as T, fields];
        } catch (error) {
            console.error('[MySQL] Database Execute Error:', sql, params, error);
            throw error;
        }
    },

    async beginTransaction() {
        const pool = await getPool();
        const connection = await pool.getConnection();
        await connection.beginTransaction();
        return connection;
    },

    async commit(connection: mysql.PoolConnection) {
        await connection.commit();
        connection.release();
    },

    async rollback(connection: mysql.PoolConnection) {
        await connection.rollback();
        connection.release();
    },

    async getConnection() {
        const pool = await getPool();
        const connection = await pool.getConnection();
        return {
            execute: async (sql: string, params?: any[]) => {
                const mysqlSql = sql.replace(/INSERT OR IGNORE/gi, 'INSERT IGNORE');
                return await connection.execute(mysqlSql, params);
            },
            query: async (sql: string, params?: any[]) => {
                const mysqlSql = sql.replace(/INSERT OR IGNORE/gi, 'INSERT IGNORE');
                return await connection.query(mysqlSql, params);
            },
            beginTransaction: () => connection.beginTransaction(),
            commit: () => connection.commit(),
            rollback: () => connection.rollback(),
            release: () => connection.release()
        };
    }
};

export default dbWrapper;
