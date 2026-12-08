import { NextResponse } from 'next/server';
import path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';
import fs from '@/lib/fs-runtime';
import os from 'os';
import AdmZip from 'adm-zip';
import { dbConfig } from '@/lib/db';
import { verifyAuth, checkPermission } from '../../utils/auth';

export const dynamic = 'force-dynamic';

const execAsync = promisify(exec);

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
        const dbName = dbConfig.database;

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `PayPlus_Backup_${timestamp}.sql`;
        const tempDir = os.tmpdir();
        const exportPath = path.join(tempDir, filename);

        // Find mysqldump path dynamically (assuming default install paths on Windows)
        let mysqldumpPath = 'mysqldump';
        if (process.platform === 'win32') {
            const possiblePaths = [
                '"C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqldump.exe"',
                '"C:\\Program Files\\MySQL\\MySQL Server 8.1\\bin\\mysqldump.exe"',
                '"C:\\Program Files\\MySQL\\MySQL Server 8.2\\bin\\mysqldump.exe"',
                '"C:\\Program Files\\MySQL\\MySQL Server 8.3\\bin\\mysqldump.exe"',
                '"C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysqldump.exe"',
                '"C:\\xampp\\mysql\\bin\\mysqldump.exe"'
            ];
            
            for (const p of possiblePaths) {
                if (fs.existsSync(p.replace(/"/g, ''))) {
                    mysqldumpPath = p;
                    break;
                }
            }
        }

        const passwordArg = dbPassword ? `-p"${dbPassword}"` : '';
        const dumpCommand = `${mysqldumpPath} --single-transaction --quick --skip-lock-tables -h ${dbHost} -P ${dbPort} -u ${dbUser} ${passwordArg} ${dbName} > "${exportPath}"`;

        await execAsync(dumpCommand);

        if (!fs.existsSync(exportPath)) {
            throw new Error('Dump file was not generated.');
        }

        const sqlBuffer = fs.readFileSync(exportPath);
        fs.unlinkSync(exportPath); // Cleanup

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
            { success: false, error: 'Internal server error during backup export' },
            { status: 500 }
        );
    }
}
