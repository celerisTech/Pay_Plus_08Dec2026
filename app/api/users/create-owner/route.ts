/**
 * API Endpoint to Create the Application Owner
 * Called after successful license activation
 */

import { NextResponse } from 'next/server';
import db, { ensureCompanyAutoSundayCol } from '@/lib/db';
import { registerCompanyAndProvision, hasBusinessIdColumn } from '@/lib/celeris-licensing';
import { getDbConfig } from '@/lib/db-config';
import { collectMissingFields, toNullableString } from '@/lib/payload-parsers';
import { validateEmail, validatePhone } from '@/lib/validations';
import { logActivity } from '@/lib/activity-logger';
import { verifyAuth } from '@/app/api/utils/auth';

export const dynamic = 'force-dynamic';

/**
 * POST /api/users/create-owner
 * Creates an initial user with the 'Owner' role and syncs to celeris_payroll schema
 */
export async function POST(request: Request) {
    try {
        const body = await request.json();
        const { username, fullName, mobile, email, role, companyName, dbName, licenseKey, expiresAt } = body;

        const missing = collectMissingFields([
            ['Username', username],
            ['Full Name', fullName],
            ['Email', email],
            ['Role', role],
            ['Company Name', companyName],
        ]);
        if (missing.length > 0) {
            return NextResponse.json(
                { success: false, error: `Missing required owner details: ${missing.join(', ')}.` },
                { status: 400 }
            );
        }

        const emailCheck = validateEmail(String(email).trim());
        if (!emailCheck.isValid) {
            return NextResponse.json(
                { success: false, error: emailCheck.message },
                { status: 400 }
            );
        }

        if (mobile !== undefined && mobile !== null && String(mobile).trim() !== '') {
            const phoneCheck = validatePhone(String(mobile).trim());
            if (!phoneCheck.isValid) {
                return NextResponse.json(
                    { success: false, error: 'Mobile number must be numeric and exactly 10 digits.' },
                    { status: 400 }
                );
            }
        }

        const currentDbConfig = getDbConfig();
        const hasExplicitDb = Boolean(dbName && typeof dbName === 'string' && dbName.trim());
        const targetDbName = hasExplicitDb
            ? String(dbName).trim()
            : currentDbConfig.database;

        return await db.runWithDatabase(targetDbName, async () => {
            // Safety guard: never allow creating a different company inside an existing company's populated database
            try {
                const [existingTenantComps]: any = await db.query(
                    'SELECT pr_company_id, pr_company_name FROM pr_company_master WHERE pr_is_active = 1 LIMIT 5'
                );
                if (existingTenantComps && existingTenantComps.length > 0) {
                    const targetCompanyNorm = String(companyName).trim().toLowerCase();
                    const matchesSameCompany = existingTenantComps.some(
                        (c: any) => String(c.pr_company_name || '').trim().toLowerCase() === targetCompanyNorm
                    );
                    if (!matchesSameCompany || !hasExplicitDb) {
                        return NextResponse.json(
                            {
                                success: false,
                                error: `Database '${targetDbName}' already belongs to an existing company ('${existingTenantComps[0].pr_company_name}'). Provision a new dedicated tenant database first.`
                            },
                            { status: 409 }
                        );
                    }
                }
            } catch {
                // If pr_company_master does not exist yet in a fresh DB, continue
            }

            let hasActiveLicense = false;
            try {
                const [licenses]: any = await db.query(
                    'SELECT pr_license_id FROM pr_license_registry WHERE pr_is_active = 1 LIMIT 1'
                );
                if (licenses && licenses.length > 0) {
                    hasActiveLicense = true;
                }
            } catch { }

            if (!hasActiveLicense && licenseKey) {
                try {
                    const formattedExpiry = expiresAt
                        ? new Date(expiresAt).toISOString().slice(0, 19).replace('T', ' ')
                        : null;

                    await db.query(
                        `INSERT INTO pr_license_registry (pr_license_key, pr_expiry_date, pr_is_active, pr_created_at)
                         VALUES (?, ?, 1, NOW())
                         ON DUPLICATE KEY UPDATE pr_is_active = 1`,
                        [licenseKey, formattedExpiry]
                    );
                    hasActiveLicense = true;
                } catch { }
            }

            if (!hasActiveLicense) {
                return NextResponse.json(
                    { success: false, error: 'No active license found in registry. Please activate a valid license key first.' },
                    { status: 403 }
                );
            }

            // If an OWNER already exists in this database, require an authenticated OWNER to create another owner
            try {
                const [existingOwners]: any = await db.query(
                    "SELECT pr_user_id FROM pr_users WHERE UPPER(pr_role) = 'OWNER' LIMIT 1"
                );
                if (Array.isArray(existingOwners) && existingOwners.length > 0) {
                    const { authenticated, user } = verifyAuth(request);
                    if (!authenticated || String(user?.role || '').toUpperCase() !== 'OWNER') {
                        return NextResponse.json(
                            { success: false, error: 'Unauthorized: Owner already exists for this workspace.' },
                            { status: 403 }
                        );
                    }
                }
            } catch { }

            // 1. Sync & Save to celeris_payroll master database schema
            let celerisResult: any = null;
            try {
                celerisResult = await registerCompanyAndProvision({
                    company: {
                        company_name: String(companyName).trim(),
                        owner_name: String(fullName).trim(),
                        phone_number: toNullableString(mobile) ?? undefined,
                        email: email.trim(),
                        db_name: targetDbName,
                        db_user: currentDbConfig.user,
                        db_pass: currentDbConfig.password,
                        db_host: currentDbConfig.host,
                    },
                    user: {
                        username: String(username).trim(),
                        password: '',
                        full_name: String(fullName).trim(),
                        mobile: toNullableString(mobile) ?? undefined,
                        email: email.trim(),
                        role: String(role).trim(),
                        is_super_admin: 1,
                        permissions: '*',
                    }
                });
                console.log(`[Create Owner] Successfully synced owner '${username}' into celeris_payroll with companyId: ${celerisResult?.companyId}.`);
            } catch (celerisErr) {
                console.error('[Create Owner] Warning syncing to celeris_payroll:', celerisErr);
            }

            const companyIdFromCeleris = celerisResult?.companyId || null;

            // Ensure matching company record exists in tenant pr_company_master aligned to Master DB ID
            let compInsertRes: any = null;
            try {
                await ensureCompanyAutoSundayCol(db);
                if (companyIdFromCeleris) {
                    const includeBusinessId = await hasBusinessIdColumn(db);
                    if (includeBusinessId) {
                        [compInsertRes] = await db.execute(
                            `INSERT INTO pr_company_master (pr_company_id, business_id, pr_company_name, pr_email, pr_phone, pr_auto_sunday_week_off, pr_created_by, pr_is_active, pr_created_at)
                             VALUES (?, ?, ?, ?, ?, 0, ?, 1, NOW())
                             ON DUPLICATE KEY UPDATE
                                business_id = COALESCE(business_id, VALUES(business_id)),
                                pr_company_name = VALUES(pr_company_name)`,
                            [companyIdFromCeleris, companyIdFromCeleris, String(companyName).trim(), email.trim(), toNullableString(mobile), String(username).trim()]
                        );
                    } else {
                        [compInsertRes] = await db.execute(
                            `INSERT INTO pr_company_master (pr_company_id, pr_company_name, pr_email, pr_phone, pr_auto_sunday_week_off, pr_created_by, pr_is_active, pr_created_at)
                             VALUES (?, ?, ?, ?, 0, ?, 1, NOW())
                             ON DUPLICATE KEY UPDATE pr_company_name = VALUES(pr_company_name)`,
                            [companyIdFromCeleris, String(companyName).trim(), email.trim(), toNullableString(mobile), String(username).trim()]
                        );
                    }
                } else {
                    [compInsertRes] = await db.execute(
                        `INSERT INTO pr_company_master (pr_company_name, pr_email, pr_phone, pr_auto_sunday_week_off, pr_created_by, pr_is_active, pr_created_at)
                         VALUES (?, ?, ?, 0, ?, 1, NOW())
                         ON DUPLICATE KEY UPDATE pr_company_name = VALUES(pr_company_name)`,
                        [String(companyName).trim(), email.trim(), toNullableString(mobile), String(username).trim()]
                    );
                }
            } catch (compErr) {
                console.warn('[Create Owner] Notice syncing pr_company_master:', compErr);
            }

            const [comps]: any = companyIdFromCeleris
                ? await db.query('SELECT pr_company_id FROM pr_company_master WHERE pr_company_id = ? LIMIT 1', [companyIdFromCeleris])
                : await db.query('SELECT pr_company_id FROM pr_company_master WHERE pr_company_name = ? ORDER BY pr_company_id ASC LIMIT 1', [String(companyName).trim()]);
            const actualCompanyId = comps?.[0]?.pr_company_id || companyIdFromCeleris || 1;
            if (compInsertRes?.affectedRows === 1) {
                await logActivity(
                    actualCompanyId,
                    'Company Master',
                    'pr_company_master',
                    compInsertRes.insertId || actualCompanyId,
                    'INSERT',
                    null,
                    { pr_company_id: actualCompanyId, pr_company_name: String(companyName).trim(), pr_email: email.trim(), pr_phone: toNullableString(mobile) },
                    String(username).trim(),
                    null,
                    'pr_company_master_activity_logs'
                );
            }

            const cleanUsername = String(username).trim();
            const cleanEmail = email.trim();
            const cleanMobile = toNullableString(mobile);
            const cleanRole = String(role).trim();

            // 2. Check existing users strictly scoped by username or this company's owner (never overwrite another company's owner)
            const [existingUsers]: any = await db.query(
                `SELECT pr_user_id, pr_company_id, pr_username, pr_role, pr_password_hash
                 FROM pr_users
                 WHERE LOWER(pr_username) = LOWER(?)
                    OR (pr_company_id = ? AND LOWER(pr_role) = 'owner')`,
                [cleanUsername, actualCompanyId]
            );

            if (existingUsers && existingUsers.length > 0) {
                const usernameMatch = existingUsers.find(
                    (u: any) => String(u.pr_username || '').trim().toLowerCase() === cleanUsername.toLowerCase()
                );

                if (usernameMatch) {
                    if (usernameMatch.pr_company_id && Number(usernameMatch.pr_company_id) !== Number(actualCompanyId)) {
                        return NextResponse.json(
                            { success: false, error: `Username '${cleanUsername}' is already assigned to another company.` },
                            { status: 409 }
                        );
                    }
                    if (usernameMatch.pr_password_hash && String(usernameMatch.pr_password_hash).trim() !== '') {
                        return NextResponse.json(
                            { success: false, error: `Owner account '${cleanUsername}' already exists for this company.` },
                            { status: 409 }
                        );
                    }

                    // Complete unactivated seed record for the exact same owner & company without wiping password
                    await db.execute(
                        `UPDATE pr_users SET
                            pr_company_id = COALESCE(pr_company_id, ?),
                            pr_email = COALESCE(?, pr_email),
                            pr_phone = COALESCE(?, pr_phone)
                         WHERE pr_user_id = ?`,
                        [actualCompanyId, cleanEmail, cleanMobile, usernameMatch.pr_user_id]
                    );

                    return NextResponse.json({
                        success: true,
                        message: 'Owner account updated and synced to celeris_payroll',
                        user: {
                            id: usernameMatch.pr_user_id,
                            companyId: actualCompanyId,
                            username: cleanUsername,
                            email: cleanEmail,
                            role: cleanRole
                        }
                    });
                }

                // A different user already holds the Owner role for this company — refuse to overwrite
                return NextResponse.json(
                    { success: false, error: 'An owner account already exists for this company.' },
                    { status: 409 }
                );
            }

            // 3. Insert into tenant pr_users with pr_company_id from celeris_payroll
            const [result] = await db.execute(
                `INSERT INTO pr_users (
                    pr_company_id,
                    pr_username, 
                    pr_email, 
                    pr_phone, 
                    pr_password_hash, 
                    pr_role,
                    pr_is_active,
                    pr_created_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    actualCompanyId,
                    String(username).trim(),
                    email.trim(),
                    toNullableString(mobile),
                    '',
                    String(role).trim(),
                    1,
                    'System/LicenseActivation'
                ]
            );

            if (result.affectedRows === 1) {
                await logActivity(
                    actualCompanyId,
                    'User Management',
                    'pr_users',
                    result.insertId,
                    'INSERT',
                    null,
                    {
                        pr_user_id: result.insertId,
                        pr_company_id: actualCompanyId,
                        pr_username: String(username).trim(),
                        pr_email: email.trim(),
                        pr_phone: toNullableString(mobile),
                        pr_role: String(role).trim()
                    },
                    'System/LicenseActivation',
                    null,
                    'pr_users_activity_logs'
                );
                const res = NextResponse.json({
                    success: true,
                    message: 'Owner account created and synced to celeris_payroll successfully',
                    user: {
                        id: result.insertId,
                        companyId: actualCompanyId,
                        username,
                        email,
                        role
                    }
                });
                res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                res.headers.set('Pragma', 'no-cache');
                res.headers.set('Expires', '0');
                return res;
            } else {
                throw new Error('Failed to insert user record');
            }
        });

    } catch (error: any) {
        console.error('Error creating owner account:', error);
        const res = NextResponse.json(
            { success: false, error: error.message || 'Internal server error' },
            { status: 500 }
        );
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.headers.set('Pragma', 'no-cache');
        res.headers.set('Expires', '0');
        return res;
    }
}
