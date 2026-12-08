import { NextResponse } from 'next/server';
import mysql, { type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import crypto from 'crypto';
import LICENSE_CONFIG from '@/config/license.config';
import db, { runWithDatabase } from '@/lib/db';
import { verifyAuth, checkPermission } from '@/app/api/utils/auth';
import { findCompaniesByMobileOrUsername } from '@/lib/celeris-licensing';
import { insertLicenseHistoryRow } from '@/lib/license-registry';
import { formatSqlDateTime, toLocalMidnight } from '@/lib/license-status';

export const dynamic = 'force-dynamic';

const SHA256_HASH_REGEX = /^[a-f0-9]{64}$/i;
const LICENSE_KEY_REGEX = /^\d{4}-\d{4}-\d{4}-\d{4}$/;

interface MasterCompanyMatch {
    company_id?: number | string | null;
    db_name?: string | null;
}

function toHashInputOrNull(inputValue: string): string | null {
    const trimmedValue = String(inputValue || '').trim();
    if (SHA256_HASH_REGEX.test(trimmedValue)) {
        return trimmedValue.toLowerCase();
    }
    if (LICENSE_KEY_REGEX.test(trimmedValue)) {
        return crypto.createHash('sha256').update(trimmedValue).digest('hex');
    }
    return null;
}

function isLicenseUsed(usedValue: unknown): boolean {
    const normalized = String(usedValue || '').trim().toLowerCase();
    return normalized === 'yes' || normalized === 'true' || normalized === '1';
}

/**
 * POST /api/license/renew
 * Validates a renewal license key against the remote license server, marks it used,
 * and INSERTS a brand-new active row into `pr_license_registry` while keeping old rows as history.
 */
export async function POST(request: Request) {
    let connection: mysql.Connection | undefined;

    try {
        const body = await request.json();
        const licenseKey = String(body?.licenseKey || '').trim();
        const mobileInput = String(body?.mobile || '').trim();
        const requestedDb = String(
            request.headers.get('x-database-name') ||
            body?.selectedDbName ||
            body?.dbName ||
            ''
        ).trim();

        if (!licenseKey) {
            return NextResponse.json(
                { success: false, message: 'License key is required' },
                { status: 400 }
            );
        }

        const normalizedHash = toHashInputOrNull(licenseKey);
        if (!normalizedHash) {
            return NextResponse.json(
                { success: false, message: 'License key must be a valid SHA-256 hash or hyphenated key (####-####-####-####)' },
                { status: 400 }
            );
        }

        if (!LICENSE_CONFIG.database.url) {
            return NextResponse.json(
                { success: false, message: 'License server database is not configured on the server.' },
                { status: 500 }
            );
        }

        let targetDb = requestedDb;
        let targetCompanyId: number | null = null;

        const { authenticated, user } = verifyAuth(request);
        if (authenticated && user) {
            const roleLower = String(user.role || '').trim().toLowerCase();
            const isOwnerOrAdmin = roleLower === 'owner' || roleLower === 'admin' || roleLower === 'master';
            const canEdit =
                isOwnerOrAdmin ||
                (await checkPermission(user, 'LICENSE', 'edit')) ||
                (await checkPermission(user, 'LICENSE', 'create')) ||
                (await checkPermission(user, 'COMPANY', 'edit'));

            if (!canEdit) {
                return NextResponse.json(
                    { success: false, message: 'Permission denied. You cannot renew the company license.' },
                    { status: 403 }
                );
            }

            targetDb = targetDb || user.dbName || user.selectedDbName || '';
            targetCompanyId = user.companyId ? Number(user.companyId) : null;
        } else {
            // Unauthenticated renewal (when expired at Login screen) requires registered mobile verification
            const cleanDigits = mobileInput.replace(/[\s\-+]/g, '');
            const phone10 = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;
            if (!phone10 || phone10.length < 10) {
                return NextResponse.json(
                    { success: false, message: 'Registered 10-digit mobile number is required to renew an expired company license.' },
                    { status: 400 }
                );
            }

            const matchedCompanies = (await findCompaniesByMobileOrUsername(phone10).catch(() => [])) as MasterCompanyMatch[];
            const matched =
                (targetDb
                    ? matchedCompanies.find((c) => c.db_name?.trim().toLowerCase() === targetDb.toLowerCase())
                    : null) || matchedCompanies[0];

            if (matched?.db_name) {
                targetDb = matched.db_name;
                targetCompanyId = matched.company_id ? Number(matched.company_id) : null;
            } else {
                // Fallback for offline/single-DB mode: verify phone exists in default DB pr_users
                const [userMatch] = await db.query<RowDataPacket[]>(
                    `SELECT pr_user_id, pr_company_id FROM pr_users
                     WHERE RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                     LIMIT 1`,
                    [phone10]
                );
                if (!userMatch || userMatch.length === 0) {
                    return NextResponse.json(
                        { success: false, message: 'No company account found for this mobile number.' },
                        { status: 404 }
                    );
                }
                targetCompanyId = userMatch[0].pr_company_id ? Number(userMatch[0].pr_company_id) : null;
            }
        }

        // Validate against Remote License Server
        connection = await mysql.createConnection(LICENSE_CONFIG.database.url);
        await connection.beginTransaction();

        const [rows] = await connection.execute<RowDataPacket[]>(
            `SELECT id, ${LICENSE_CONFIG.database.columns.expiresAt}, ${LICENSE_CONFIG.database.columns.used}, ${LICENSE_CONFIG.database.columns.recoveryPin}
             FROM ${LICENSE_CONFIG.database.tableName}
             WHERE ${LICENSE_CONFIG.database.columns.keyHash} = ?
             LIMIT 1 FOR UPDATE`,
            [normalizedHash]
        );

        if (!rows || rows.length === 0) {
            await connection.rollback();
            return NextResponse.json(
                { success: false, message: 'Invalid license key' },
                { status: 404 }
            );
        }

        const licenseData = rows[0];
        const expiresAt = licenseData[LICENSE_CONFIG.database.columns.expiresAt] as string | Date;
        const used = licenseData[LICENSE_CONFIG.database.columns.used];
        const rawPin = licenseData[LICENSE_CONFIG.database.columns.recoveryPin];
        const recoveryPin = rawPin !== null && rawPin !== undefined ? Number(rawPin) : null;

        const expiryDay = toLocalMidnight(expiresAt);
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        if (!expiryDay || expiryDay < today) {
            await connection.rollback();
            return NextResponse.json(
                { success: false, message: 'This license key has already expired.' },
                { status: 403 }
            );
        }

        const alreadyUsed = isLicenseUsed(used);
        if (alreadyUsed) {
            // Allow same-key renewal only if this exact company DB already holds this key with an older expiry date
            const checkSameCompanyOwnership = async () => {
                const [existing] = await db.query<RowDataPacket[]>(
                    `SELECT pr_license_id, pr_expiry_date
                     FROM pr_license_registry
                     WHERE pr_license_key = ? OR pr_license_hash = ?
                     ORDER BY pr_license_id DESC
                     LIMIT 1`,
                    [licenseKey, normalizedHash]
                );
                return existing?.[0] || null;
            };

            const existingRow = targetDb
                ? await runWithDatabase(targetDb, checkSameCompanyOwnership)
                : await checkSameCompanyOwnership();

            const existingExpiry = existingRow?.pr_expiry_date ? new Date(existingRow.pr_expiry_date as string | Date) : null;
            const remoteExpiry = new Date(expiresAt);

            if (!existingRow || (existingExpiry && remoteExpiry <= existingExpiry)) {
                await connection.rollback();
                return NextResponse.json(
                    { success: false, message: 'This license key has already been used.' },
                    { status: 409 }
                );
            }
        } else {
            const [updateResult] = await connection.execute<ResultSetHeader>(
                `UPDATE ${LICENSE_CONFIG.database.tableName}
                 SET ${LICENSE_CONFIG.database.columns.used} = 'yes'
                 WHERE id = ?`,
                [licenseData.id]
            );
            if (!updateResult || updateResult.affectedRows !== 1) {
                await connection.rollback();
                return NextResponse.json(
                    { success: false, message: 'Failed to mark license key as used' },
                    { status: 500 }
                );
            }
        }

        await connection.commit();

        const isHashed = SHA256_HASH_REGEX.test(licenseKey);
        const { insertId, validationDays } = await insertLicenseHistoryRow({
            targetDb: targetDb || undefined,
            companyId: targetCompanyId,
            licenseKey: isHashed ? null : licenseKey,
            licenseHash: normalizedHash,
            startDate: now,
            expiryDate: expiresAt,
            recoveryPin,
        });

        // Also update pr_company_master summary columns if present
        try {
            const updateCompanyCols = async () => {
                const expiryDateOnly = formatSqlDateTime(expiresAt)?.slice(0, 10) || null;
                await db.execute(
                    `UPDATE pr_company_master
                     SET pr_license_expiry = ?, pr_license_number = ?
                     ${targetCompanyId ? 'WHERE pr_company_id = ?' : ''}`,
                    targetCompanyId
                        ? [expiryDateOnly, isHashed ? null : licenseKey, targetCompanyId]
                        : [expiryDateOnly, isHashed ? null : licenseKey]
                );
            };
            if (targetDb) {
                await runWithDatabase(targetDb, updateCompanyCols);
            } else {
                await updateCompanyCols();
            }
        } catch {
            // Non-critical if pr_company_master update fails
        }

        return NextResponse.json({
            success: true,
            message: 'License renewed successfully! New license entry added to history.',
            data: {
                licenseId: insertId,
                licenseKey: isHashed ? null : licenseKey,
                startDate: now.toISOString(),
                endDate: expiresAt,
                validationDays,
            },
        });
    } catch (error: unknown) {
        if (connection) {
            try {
                await connection.rollback();
            } catch {}
        }
        const errObj = error as { code?: string; message?: string };
        console.error('[API/License Renew] Error:', error);
        const isNetErr = errObj?.code === 'ETIMEDOUT' || errObj?.code === 'ECONNREFUSED' || errObj?.code === 'ENOTFOUND';
        return NextResponse.json(
            {
                success: false,
                message: isNetErr
                    ? 'Unable to reach license server. Please check your internet connection.'
                    : errObj?.message || 'Failed to renew license',
            },
            { status: isNetErr ? 503 : 500 }
        );
    } finally {
        if (connection) {
            await connection.end().catch(() => {});
        }
    }
}
