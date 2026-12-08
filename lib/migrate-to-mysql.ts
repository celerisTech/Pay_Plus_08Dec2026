import mysql from 'mysql2/promise';
import Database from 'better-sqlite3';
import path from 'path';
import os from 'os';
import fs from 'fs';

import { MYSQL_SCHEMA } from './mysql-schema';
import { getDbConfig } from './db-config';

// Configuration (Must match what's in lib/db.ts for SQLite)
const APP_NAME = 'Pay+';
const DB_NAME = 'payroll.sqlite';

const getAppDataPath = () => {
    const homeDir = os.homedir();
    switch (process.platform) {
        case 'win32':
            return path.join(process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), APP_NAME);
        case 'darwin':
            return path.join(homeDir, homeDir.startsWith('/Users') ? 'Library/Application Support' : 'Library/Application Support', APP_NAME);
        default:
            return path.join(homeDir, `.${APP_NAME.toLowerCase()}`);
    }
};

const appDataDir = getAppDataPath();
const sqlitePath = path.join(appDataDir, DB_NAME);

// MySQL config dynamically loaded from env
const mysqlConfig = getDbConfig();

async function migrate() {
    if (!fs.existsSync(sqlitePath)) {
        console.error('[Migration] SQLite database file not found at:', sqlitePath);
        return;
    }

    const sqlite = new Database(sqlitePath);
    let mysqlConn;
    try {
        // First connect without database to ensure it exists
        const tempConn = await mysql.createConnection({
            host: mysqlConfig.host,
            port: mysqlConfig.port,
            user: mysqlConfig.user,
            password: mysqlConfig.password
        });
        await tempConn.query(`CREATE DATABASE IF NOT EXISTS \`${mysqlConfig.database}\``);
        await tempConn.end();

        // Now connect with database
        mysqlConn = await mysql.createConnection(mysqlConfig);

        console.log('[Migration] Checking and initializing schema...');
        const [rows]: any = await mysqlConn.query("SHOW TABLES LIKE 'pr_company_master'");
        if (rows.length === 0) {
            console.log('[Migration] Table pr_company_master not found. Initializing schema...');
            const statements = MYSQL_SCHEMA.split(';').filter(s => s.trim() !== '');
            for (const statement of statements) {
                if (statement.trim()) {
                    await mysqlConn.query(statement);
                }
            }
            console.log('[Migration] Schema initialized successfully.');
        }

        console.log('[Migration] Starting migration from SQLite to MySQL...');

        // Disable foreign key checks for migration
        await mysqlConn.query('SET FOREIGN_KEY_CHECKS = 0');

        // Get all tables from SQLite
        const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'biometric_logs'").all();

        for (const tableRow of tables as any[]) {
            const tableName = tableRow.name;
            console.log(`[Migration] Migrating table: ${tableName}...`);

            // Check if table exists in MySQL
            const [mysqlTables]: any = await mysqlConn.query(`SHOW TABLES LIKE '${tableName}'`);
            if (mysqlTables.length === 0) {
                console.warn(`[Migration] Table ${tableName} does not exist in MySQL. Skipping...`);
                continue;
            }

            // Get data from SQLite
            const data = sqlite.prepare(`SELECT * FROM ${tableName}`).all();
            if (data.length === 0) {
                console.log(`[Migration] Table ${tableName} is empty.`);
                continue;
            }

            // Get columns from MySQL to ensure we only insert what exists
            const [mysqlColumnsRows]: any = await mysqlConn.query(`SHOW COLUMNS FROM ${tableName}`);
            const mysqlColumns = mysqlColumnsRows.map((c: any) => c.Field);

            // Filter columns to only those that exist in both
            const sqliteColumns = Object.keys(data[0] as object);
            const commonColumns = sqliteColumns.filter(col => mysqlColumns.includes(col));

            if (commonColumns.length === 0) {
                console.warn(`[Migration] No common columns found for table ${tableName}. Skipping...`);
                continue;
            }

            console.log(`[Migration] Transferring columns: ${commonColumns.join(', ')}`);

            // Prepare for batch insert into MySQL
            const values = data.map((row: any) => commonColumns.map(col => row[col]));

            // MySQL replacement for better formatting
            const mysqlSql = `INSERT INTO ${tableName} (${commonColumns.join(',')}) VALUES ?`;

            // Clear existing data in MySQL table before migration
            await mysqlConn.query(`DELETE FROM ${tableName}`);
            await mysqlConn.query(mysqlSql, [values]);

            console.log(`[Migration] Migrated ${data.length} rows into ${tableName}.`);
        }

        // Special handling for biometric_logs (might be large)
        const bioLogsCount = sqlite.prepare("SELECT count(*) as count FROM biometric_logs").get() as any;
        if (bioLogsCount && bioLogsCount.count > 0) {
            console.log(`[Migration] Migrating biometric_logs (${bioLogsCount.count} rows)...`);

            // Get columns from MySQL for biometric_logs
            const [bioColsRows]: any = await mysqlConn.query("SHOW COLUMNS FROM biometric_logs");
            const bioMysqlCols = bioColsRows.map((c: any) => c.Field);

            // Batch process biometric logs
            const batchSize = 1000;
            for (let i = 0; i < bioLogsCount.count; i += batchSize) {
                const logs = sqlite.prepare(`SELECT * FROM biometric_logs LIMIT ${batchSize} OFFSET ${i}`).all();
                const sqliteCols = Object.keys(logs[0] as object);
                const commonCols = sqliteCols.filter(col => bioMysqlCols.includes(col));

                const values = logs.map((row: any) => commonCols.map(col => row[col]));
                await mysqlConn.query(`INSERT IGNORE INTO biometric_logs (${commonCols.join(',')}) VALUES ?`, [values]);
            }
        }

        await mysqlConn.query('SET FOREIGN_KEY_CHECKS = 1');
        console.log('[Migration] Migration completed successfully.');
    } catch (error) {
        console.error('[Migration] Migration failed:', error);
    } finally {
        sqlite.close();
        if (mysqlConn) await mysqlConn.end();
    }
}

migrate();
