/**
 * License Validation API Endpoint
 * Validates license keys against remote MySQL database
 */

import { NextResponse } from 'next/server';
import mysql from 'mysql2/promise';
import crypto from 'crypto';
import LICENSE_CONFIG from '@/config/license.config';
import db from '@/lib/db';
import { insertLicenseHistoryRow } from '@/lib/license-registry';


const SHA256_HASH_REGEX = /^[a-f0-9]{64}$/i;
const LICENSE_KEY_REGEX = /^\d{4}-\d{4}-\d{4}-\d{4}$/;

function toHashInputOrNull(inputValue) {
    const trimmedValue = String(inputValue || '').trim();

    if (SHA256_HASH_REGEX.test(trimmedValue)) {
        return trimmedValue.toLowerCase();
    }

    if (LICENSE_KEY_REGEX.test(trimmedValue)) {
        // Automatically hash the hyphenated key with SHA-256
        return crypto.createHash('sha256').update(trimmedValue).digest('hex');
    }

    return null;
}

function isLicenseUsed(usedValue) {
    const normalized = String(usedValue || '').trim().toLowerCase();
    return normalized === 'yes' || normalized === 'true' || normalized === '1';
}

/**
 * POST /api/license/validate
 * Validates a license key against the database
 */
export async function POST(request) {
    let connection;

    try {
        const body = await request.json();
        const { licenseKey, markUsed = false, dbName, selectedDbName } = body;
        const targetDb = request.headers.get('x-database-name')?.trim()
            || (typeof selectedDbName === 'string' ? selectedDbName.trim() : '')
            || (typeof dbName === 'string' ? dbName.trim() : '')
            || '';

        if (!licenseKey) {
            return NextResponse.json(
                { valid: false, message: 'License key is required' },
                { status: 400 }
            );
        }

        const normalizedHash = toHashInputOrNull(licenseKey);

        if (!normalizedHash) {
            return NextResponse.json(
                {
                    valid: false,
                    message: 'License key must be a valid SHA-256 hash or hyphenated key (####-####-####-####)'
                },
                { status: 400 }
            );
        }

        if (typeof markUsed !== 'boolean') {
            return NextResponse.json(
                { valid: false, message: 'markUsed must be a boolean value' },
                { status: 400 }
            );
        }

        if (!LICENSE_CONFIG.database.url) {
            return NextResponse.json(
                { valid: false, message: 'License server database is not configured on the server.' },
                { status: 500 }
            );
        }

        // Connect to MySQL database
        connection = await mysql.createConnection(LICENSE_CONFIG.database.url);

        if (markUsed) {
            await connection.beginTransaction();
        }

        const [rows] = await connection.execute(
            `SELECT id, ${LICENSE_CONFIG.database.columns.expiresAt}, ${LICENSE_CONFIG.database.columns.used}, ${LICENSE_CONFIG.database.columns.edition}, ${LICENSE_CONFIG.database.columns.recoveryPin}, ${LICENSE_CONFIG.database.columns.storage || 'storage'}
       FROM ${LICENSE_CONFIG.database.tableName}
       WHERE ${LICENSE_CONFIG.database.columns.keyHash} = ?
       LIMIT 1${markUsed ? ' FOR UPDATE' : ''}`,
            [normalizedHash]
        );

        if (rows.length === 0) {
            if (markUsed) {
                await connection.rollback();
            }
            return NextResponse.json(
                { valid: false, message: 'Invalid license key' },
                { status: 404 }
            );
        }

        const licenseData = rows[0];
        const expiresAt = licenseData[LICENSE_CONFIG.database.columns.expiresAt];
        const used = licenseData[LICENSE_CONFIG.database.columns.used];
        const edition = (licenseData[LICENSE_CONFIG.database.columns.edition] || 'trial').toLowerCase();
        const storageMode = String(licenseData[LICENSE_CONFIG.database.columns.storage] || licenseData.storage || '').toLowerCase();
        const recoveryPin = licenseData[LICENSE_CONFIG.database.columns.recoveryPin] ?? null;

        if (isLicenseUsed(used)) {
            if (markUsed) {
                await connection.rollback();
            }
            return NextResponse.json(
                {
                    valid: false,
                    message: 'Your license already used',
                    expiresAt: expiresAt,
                    used: used
                },
                { status: 409 }
            );
        }

        // Check if license is expired
        const now = new Date();
        const expiryDate = new Date(expiresAt);

        // Normalize time to midnight for accurate date comparison
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const expiryDay = new Date(expiryDate.getFullYear(), expiryDate.getMonth(), expiryDate.getDate());

        if (expiryDay < today) {
            if (markUsed) {
                await connection.rollback();
            }
            return NextResponse.json(
                {
                    valid: false,
                    message: 'License has expired',
                    expiresAt: expiresAt
                },
                { status: 403 }
            );
        }

        if (markUsed) {
            const [updateResult] = await connection.execute(
                `UPDATE ${LICENSE_CONFIG.database.tableName}
         SET ${LICENSE_CONFIG.database.columns.used} = 'yes'
         WHERE id = ?`,
                [licenseData.id]
            );

            if (!updateResult || updateResult.affectedRows !== 1) {
                await connection.rollback();
                return NextResponse.json(
                    {
                        valid: false,
                        message: 'Failed to mark license as used'
                    },
                    { status: 500 }
                );
            }

            await connection.commit();

            // Sync to local MySQL registry by inserting a new history row (preserving previous licenses)
            try {
                const isHashed = SHA256_HASH_REGEX.test(licenseKey);
                await insertLicenseHistoryRow({
                    targetDb: targetDb || undefined,
                    licenseKey: isHashed ? null : licenseKey,
                    licenseHash: normalizedHash,
                    startDate: new Date(),
                    expiryDate: expiresAt,
                    recoveryPin,
                });
                console.log('[License] New license row inserted into pr_license_registry successfully');
            } catch (dbError) {
                console.warn('[License] Local registry sync failed (non-critical):', dbError.message);
            }
        }

        // License is valid: Determine licenseType from storage column ('offline' vs 'online')
        const isOffline = storageMode.includes('offline') || edition.includes('offline');
        const derivedType = isOffline ? 'OFFLINE' : 'ONLINE';
        return NextResponse.json({
            valid: true,
            message: markUsed ? 'License activated successfully' : 'License is valid',
            expiresAt: expiresAt,
            used: markUsed ? 'yes' : used,
            edition: edition,
            storage: storageMode,
            licenseType: derivedType,
            recoveryPin
        });

    } catch (error) {
        console.error('License validation error:', error);

        if (connection) {
            try {
                await connection.rollback();
            } catch {
                // ignore rollback errors
            }
        }

        let statusCode = 500;
        let message = 'Failed to validate license';

        // Handle network/connection errors specifically
        if (error.code === 'ETIMEDOUT' || error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND') {
            statusCode = 503; // Service Unavailable
            message = 'Unable to reach license server. Please check your internet connection.';
        }

        const res = NextResponse.json(
            {
                valid: false,
                message: message,
                error: error.message
            },
            { status: statusCode }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    } finally {
        if (connection) {
            await connection.end();
        }
    }
}
