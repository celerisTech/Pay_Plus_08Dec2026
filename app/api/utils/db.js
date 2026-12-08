import pool from '@/lib/db';
import path from 'path';
import os from 'os';

/**
 * Execute a SQL query using the shared database pool
 * Mimics the expected interface for auth routes
 */
export async function executeQuery(sql, params = []) {
    try {
        const [rows] = await pool.query(sql, params);
        return rows;
    } catch (error) {
        console.error('API Database Error:', error);
        throw error;
    }
}

/**
 * Get the application's data directory
 */
export function getAppDataDir() {
    const APP_NAME = 'Pay+';
    const homeDir = os.homedir();
    let baseDir;
    
    switch (process.platform) {
        case 'win32':
            baseDir = path.join(process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), APP_NAME);
            break;
        case 'darwin':
            baseDir = path.join(homeDir, 'Library', 'Application Support', APP_NAME);
            break;
        default:
            baseDir = path.join(homeDir, `.${APP_NAME.toLowerCase()}`);
    }

    // Check for pointer file
    try {
        const pointerPath = path.join(baseDir, 'active_db_pointer.txt');
        const fs = eval('require')('fs');
        if (fs.existsSync(pointerPath)) {
            const folderName = fs.readFileSync(pointerPath, 'utf8').trim();
            const pointerDir = path.join(baseDir, folderName);
            if (fs.existsSync(pointerDir)) {
                return pointerDir;
            }
        }
    } catch (e) {
        console.error('Error reading pointer in API:', e);
    }

    return baseDir;
}

/**
 * Default business ID helper
 * Stubs functionality if needed by routes
 */
export function getDefaultBusinessId() {
    return 1; // Default to main company
}

/**
 * Checkpoint helper (SQLite doesn't need explicit checkpointing for simple usage here)
 */
export async function checkpointAll() {
    return true;
}

/**
 * Close database pool connections
 */
export async function closePool() {
    try {
        if (pool && typeof pool.end === 'function') {
            await pool.end();
        }
    } catch (e) {
        console.error('Error closing pool:', e);
    }
}

/**
 * Get base app data directory
 */
export function getBaseAppDataDir() {
    return getAppDataDir();
}
