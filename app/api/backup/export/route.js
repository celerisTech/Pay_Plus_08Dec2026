import { NextResponse } from 'next/server';
import { spawn } from 'child_process';
import fs from '@/lib/fs-runtime';
import AdmZip from 'adm-zip';
import mysqldumpPkg from 'mysqldump';
import { dbConfig, getActiveTenantDatabase } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

function getMysqldumpBinaryPath() {
    let mysqldumpPath = 'mysqldump';
    if (process.platform === 'win32') {
        const possiblePaths = [
            'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqldump.exe',
            'C:\\Program Files\\MySQL\\MySQL Server 8.1\\bin\\mysqldump.exe',
            'C:\\Program Files\\MySQL\\MySQL Server 8.2\\bin\\mysqldump.exe',
            'C:\\Program Files\\MySQL\\MySQL Server 8.3\\bin\\mysqldump.exe',
            'C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysqldump.exe',
            'C:\\xampp\\mysql\\bin\\mysqldump.exe'
        ];

        for (const p of possiblePaths) {
            if (fs.existsSync(p)) {
                mysqldumpPath = p;
                break;
            }
        }
    }
    return mysqldumpPath;
}

function runMysqldump(binaryPath, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(binaryPath, args, {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });

        const stdoutChunks = [];
        let stderr = '';

        child.stdout.on('data', (chunk) => {
            stdoutChunks.push(chunk);
        });

        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
        });

        child.on('error', (err) => {
            reject(err);
        });

        child.on('close', (code) => {
            if (code === 0) {
                resolve(Buffer.concat(stdoutChunks));
            } else {
                reject(new Error(stderr.trim() || `mysqldump exited with code ${code}`));
            }
        });
    });
}

async function runPureJsDump({ host, port, user, password, database }) {
    const result = await mysqldumpPkg({
        connection: {
            host,
            port: Number(port) || 3306,
            user,
            password: password || '',
            database,
        },
        dump: {
            schema: {
                table: {
                    dropIfExist: true,
                },
            },
            data: {
                maxRowsPerInsertStatement: 100,
            },
        },
    });
    const parts = [
        result?.dump?.schema || '',
        result?.dump?.data || '',
        result?.dump?.trigger || '',
    ].filter(Boolean);
    return Buffer.from(parts.join('\n\n'), 'utf8');
}

export async function GET(request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (authenticated && user) {
            const canExport = (await checkPermission(user, 'BACKUP_RESTORE', 'create')) || (await checkPermission(user, 'BACKUP_RESTORE', 'delete'));
            if (!canExport) {
                return NextResponse.json({ success: false, error: 'Permission denied' }, { status: 403 });
            }
        } else {
            // Preserve Electron main-process daily auto-backup on loopback without browser origin/referer
            const origin = request.headers.get('origin');
            const referer = request.headers.get('referer');
            const host = request.headers.get('host') || '';
            const isInternalLoopback = !origin && !referer && /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host);
            if (!isInternalLoopback) {
                return NextResponse.json({ success: false, error: 'Unauthorized access' }, { status: 401 });
            }
        }
        const dbHost = dbConfig.host;
        const dbPort = dbConfig.port;
        const dbUser = dbConfig.user;
        const dbPassword = dbConfig.password;
        const dbName = getActiveTenantDatabase() || user?.dbName || dbConfig.database;

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `PayPlus_Backup_${timestamp}.sql`;

        const mysqldumpPath = getMysqldumpBinaryPath();
        const dumpArgs = [
            '--single-transaction',
            '--quick',
            '--skip-lock-tables',
            '--no-tablespaces',
            '-h', String(dbHost),
            '-P', String(dbPort),
            '-u', String(dbUser),
        ];
        if (dbPassword) {
            dumpArgs.push(`--password=${dbPassword}`);
        }
        dumpArgs.push(String(dbName));

        let sqlBuffer;
        try {
            sqlBuffer = await runMysqldump(mysqldumpPath, dumpArgs);
        } catch (binErr) {
            console.warn('mysqldump binary failed, falling back to pure-JS dump:', binErr?.message || binErr);
            sqlBuffer = await runPureJsDump({
                host: dbHost,
                port: dbPort,
                user: dbUser,
                password: dbPassword,
                database: String(dbName),
            });
        }

        if (!sqlBuffer || sqlBuffer.length === 0) {
            throw new Error('Dump file was not generated.');
        }

        const zip = new AdmZip();
        zip.addFile(filename, sqlBuffer);
        const zipBuffer = zip.toBuffer();
        const zipFilename = `PayPlus_Backup_${timestamp}.zip`;

        return new NextResponse(zipBuffer, {
            status: 200,
            headers: {
                'Content-Type': 'application/zip',
                'Content-Disposition': `attachment; filename="${zipFilename}"`,
            },
        });

    } catch (error) {
        console.error('Backup export error:', error);
        return NextResponse.json(
            { success: false, error: error?.message || 'Internal server error during backup export' },
            { status: 500 }
        );
    }
}
