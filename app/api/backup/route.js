import { NextResponse } from 'next/server';
import AdmZip from 'adm-zip';
import path from 'path';
import fs from '@/lib/fs-runtime';
const { existsSync, readdirSync, mkdirSync } = fs;
import { getAppDataDir, checkpointAll } from '../utils/db';
import { verifyAuth, checkPermission } from '../utils/auth';

export async function POST(request) {
    try {
        const { authenticated, user } = verifyAuth(request);
        if (!authenticated) {
            return NextResponse.json({ success: false, error: 'Unauthorized access' }, { status: 401 });
        }
        const canBackup = (await checkPermission(user, 'BACKUP_RESTORE', 'create')) || (await checkPermission(user, 'BACKUP_RESTORE', 'edit')) || (await checkPermission(user, 'BACKUP_RESTORE', 'delete'));
        if (!canBackup) {
            return NextResponse.json({ success: false, error: 'Permission denied' }, { status: 403 });
        }
        const { backup_location } = await request.json();

        if (!backup_location) {
            const res = NextResponse.json({ success: false, error: 'No backup location provided' });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        const dbDir = getAppDataDir();

        if (!existsSync(dbDir)) {
            const res = NextResponse.json({ success: false, error: 'Database directory not found' });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        // Flush SQLite WAL data to disk before backup
        await checkpointAll();

        // Ensure the destination backup directory exists
        if (!existsSync(backup_location)) {
            mkdirSync(backup_location, { recursive: true });
        }

        const zip = new AdmZip();

        // Add all database related files to the zip
        const files = readdirSync(dbDir);
        let addedCount = 0;

        for (const file of files) {
            if (file.endsWith('.sqlite') || file.endsWith('.sqlite-wal') || file.endsWith('.sqlite-shm')) {
                const filePath = path.join(dbDir, file);
                zip.addLocalFile(filePath);
                addedCount++;
            }
        }

        if (addedCount === 0) {
            const res = NextResponse.json({ success: false, error: 'No database files found to backup' });
            res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.headers.set('Pragma', 'no-cache');
            res.headers.set('Expires', '0');
            return res;
        }

        // Generate zip buffer and save it to the specified backup_location
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `PayPlus_AutoBackup_${timestamp}.zip`;
        const destPath = path.join(backup_location, filename);

        zip.writeZip(destPath);

        const res = NextResponse.json({
            success: true,
            message: `Database automatically backed up to ${destPath}`,
            path: destPath
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;

    } catch (error) {
        console.error('Auto Backup error:', error);
        const res = NextResponse.json(
            { success: false, error: 'Failed to create auto backup: ' + error.message },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
