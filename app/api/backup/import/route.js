import { NextResponse } from 'next/server';
import path from 'path';
import { spawn } from 'child_process';
import fs from '@/lib/fs-runtime';
import os from 'os';
import AdmZip from 'adm-zip';
import { closePool } from '../../utils/db';
import { dbConfig, resetDbPool } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

function getMysqlBinaryPath() {
    let mysqlPath = 'mysql';
    if (process.platform === 'win32') {
        const possiblePaths = [
            'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe',
            'C:\\Program Files\\MySQL\\MySQL Server 8.1\\bin\\mysql.exe',
            'C:\\Program Files\\MySQL\\MySQL Server 8.2\\bin\\mysql.exe',
            'C:\\Program Files\\MySQL\\MySQL Server 8.3\\bin\\mysql.exe',
            'C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysql.exe',
            'C:\\xampp\\mysql\\bin\\mysql.exe'
        ];

        for (const p of possiblePaths) {
            if (fs.existsSync(p)) {
                mysqlPath = p;
                break;
            }
        }
    }
    return mysqlPath;
}

function runMysqlCommand(binaryPath, args, inputStream = null) {
    return new Promise((resolve, reject) => {
        const child = spawn(binaryPath, args, {
            windowsHide: true,
            stdio: [inputStream ? 'pipe' : 'ignore', 'pipe', 'pipe']
        });

        let stderr = '';
        let stdout = '';

        if (child.stdout) {
            child.stdout.on('data', data => {
                stdout += data.toString();
            });
        }

        if (child.stderr) {
            child.stderr.on('data', data => {
                stderr += data.toString();
            });
        }

        if (inputStream && child.stdin) {
            inputStream.pipe(child.stdin);
            inputStream.on('error', err => {
                child.kill();
                reject(err);
            });
        }

        child.on('close', code => {
            if (code === 0) {
                resolve({ stdout, stderr });
            } else {
                reject(new Error(stderr.trim() || `MySQL process exited with error code ${code}`));
            }
        });

        child.on('error', err => {
            reject(err);
        });
    });
}

export async function POST(request) {
    let importPath = null;
    try {
        const { authenticated, user } = verifyAuth(request);
        if (authenticated && user) {
            const canRestore = (await checkPermission(user, 'BACKUP_RESTORE', 'edit')) || (await checkPermission(user, 'BACKUP_RESTORE', 'delete'));
            if (!canRestore) {
                return NextResponse.json({ success: false, error: 'Permission denied' }, { status: 403 });
            }
        }
        const formData = await request.formData();
        const file = formData.get('file');

        if (!file) {
            return NextResponse.json(
                { success: false, error: 'No backup file provided' },
                { status: 400 }
            );
        }

        const fileName = (file.name || '').toLowerCase();
        const arrayBuffer = await file.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        if (!buffer || buffer.length === 0) {
            return NextResponse.json(
                { success: false, error: 'The uploaded file is empty' },
                { status: 400 }
            );
        }

        const tempDir = os.tmpdir();
        importPath = path.join(tempDir, `restore_${Date.now()}.sql`);

        let sqlBuffer = null;

        // Check if buffer is a ZIP archive (ZIP files start with PK magic bytes 0x50, 0x4B)
        const isZipMagic = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
        const isZipFile = isZipMagic || fileName.endsWith('.zip');

        if (isZipFile) {
            try {
                const zip = new AdmZip(buffer);
                const zipEntries = zip.getEntries();
                const sqlEntry = zipEntries.find(entry => entry.entryName.toLowerCase().endsWith('.sql'));

                if (!sqlEntry) {
                    return NextResponse.json(
                        { success: false, error: 'Invalid backup format. No .sql file found inside the ZIP archive.' },
                        { status: 400 }
                    );
                }

                sqlBuffer = sqlEntry.getData();
            } catch (zipErr) {
                // If AdmZip fails, check if the file was actually plain text SQL despite zip extension or magic
                const textHeader = buffer.slice(0, 500).toString('utf8');
                const looksLikeSql = textHeader.includes('CREATE') || textHeader.includes('INSERT') || textHeader.includes('--') || textHeader.includes('/*');
                if (looksLikeSql) {
                    sqlBuffer = buffer;
                } else {
                    return NextResponse.json(
                        { success: false, error: `Invalid ZIP archive: ${zipErr.message}` },
                        { status: 400 }
                    );
                }
            }
        } else {
            // Direct .sql file
            sqlBuffer = buffer;
        }

        if (!sqlBuffer || sqlBuffer.length === 0) {
            return NextResponse.json(
                { success: false, error: 'Could not extract SQL content from the backup file.' },
                { status: 400 }
            );
        }

        fs.writeFileSync(importPath, sqlBuffer);

        // Close any existing database pool connections before restore
        await closePool();
        await resetDbPool();

        const dbHost = dbConfig.host || 'localhost';
        const dbPort = dbConfig.port || 3306;
        const dbUser = dbConfig.user || 'root';
        const dbPassword = dbConfig.password || '';
        const dbName = dbConfig.database || 'payroll_db';

        const mysqlBinary = getMysqlBinaryPath();

        // 1. Ensure database exists
        const createDbArgs = [
            '-h', String(dbHost),
            '-P', String(dbPort),
            '-u', String(dbUser),
        ];
        if (dbPassword) {
            createDbArgs.push(`--password=${dbPassword}`);
        }
        createDbArgs.push('-e', `CREATE DATABASE IF NOT EXISTS \`${dbName}\`;`);

        await runMysqlCommand(mysqlBinary, createDbArgs);

        // 2. Restore database by piping SQL file to mysql process
        const restoreArgs = [
            '-h', String(dbHost),
            '-P', String(dbPort),
            '-u', String(dbUser),
        ];
        if (dbPassword) {
            restoreArgs.push(`--password=${dbPassword}`);
        }
        restoreArgs.push('--default-character-set=utf8mb4');
        restoreArgs.push(dbName);

        const fileStream = fs.createReadStream(importPath);
        await runMysqlCommand(mysqlBinary, restoreArgs, fileStream);

        return NextResponse.json({
            success: true,
            message: 'Backup restored successfully! Application restarting...'
        });

    } catch (error) {
        console.error('Backup import error:', error);
        return NextResponse.json(
            { success: false, error: error.message || 'Internal server error during backup import' },
            { status: 500 }
        );
    } finally {
        if (importPath && fs.existsSync(importPath)) {
            try {
                fs.unlinkSync(importPath);
            } catch (cleanupErr) {
                console.error('Failed to cleanup temp import file:', cleanupErr);
            }
        }
    }
}
