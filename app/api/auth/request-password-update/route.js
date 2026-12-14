import { NextResponse } from 'next/server';
import mysql from 'mysql2/promise';
import { executeQuery } from '../../utils/db';
import { hashPassword, verifyPassword } from '../../utils/bcrypt';
import { createNotification } from '../../utils/notifications';
import { runWithDatabase } from '@/lib/db';
import {
    findCompaniesByMobileOrUsername,
    listAllMasterCompanies,
    syncUserPasswordToCeleris,
} from '@/lib/celeris-licensing';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';

export const dynamic = 'force-dynamic';

const OWNER_ROLES = new Set(['owner', 'superadmin', 'super_admin', 'super admin', 'master']);

function isOwnerRole(role) {
    return OWNER_ROLES.has(String(role || '').trim().toLowerCase());
}

async function withTimeout(promise, timeoutMs, fallbackValue) {
    let timerId;
    try {
        const timeoutPromise = new Promise((resolve) => {
            timerId = setTimeout(() => resolve(fallbackValue), timeoutMs);
        });
        return await Promise.race([promise, timeoutPromise]);
    } finally {
        if (timerId) clearTimeout(timerId);
    }
}

async function getPrUsersColumnSet() {
    try {
        const cols = await executeQuery('SHOW COLUMNS FROM pr_users');
        if (Array.isArray(cols)) {
            return new Set(cols.map((c) => c.Field));
        }
    } catch { }
    return new Set();
}

async function findUserInActiveDb(trimmedIdentifier, phone10, masterHints = null) {
    const users = await executeQuery(`
        SELECT u.*, e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name,
               e.pr_phone AS pr_employee_phone,
               COALESCE(NULLIF(TRIM(u.pr_phone), ''), NULLIF(TRIM(e.pr_phone), ''), NULLIF(TRIM(c.pr_phone), '')) AS resolved_phone
        FROM pr_users u
        LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
        LEFT JOIN pr_company_master c ON u.pr_company_id = c.pr_company_id
        WHERE (
            LOWER(u.pr_username) = LOWER(?)
            OR LOWER(TRIM(COALESCE(e.pr_employee_code, ''))) = LOWER(?)
            OR e.pr_phone = ?
            OR u.pr_phone = ?
            OR (? != '' AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?)
            OR (? != '' AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(e.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?)
            OR (? != '' AND LOWER(TRIM(COALESCE(u.pr_role, ''))) IN ('owner', 'superadmin', 'super_admin', 'super admin', 'master')
                AND RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(c.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?)
        )
        ORDER BY (LOWER(u.pr_username) = LOWER(?)) DESC, (COALESCE(u.pr_is_active, 1) = 1) DESC, u.pr_user_id ASC
        LIMIT 1
    `, [
        trimmedIdentifier,
        trimmedIdentifier,
        trimmedIdentifier,
        trimmedIdentifier,
        phone10,
        phone10,
        phone10,
        phone10,
        phone10,
        phone10,
        trimmedIdentifier,
    ]);

    if (users && users.length > 0) {
        return users[0];
    }

    // Fallback when Master DB linked this tenant DB to the identifier/phone (e.g. Owner row has blank pr_phone)
    if (masterHints) {
        const masterUsername = (masterHints.masterUsername || '').trim();
        const masterPhone = (masterHints.companyPhone || '').replace(/\D/g, '').slice(-10);
        if (masterUsername) {
            const byMasterUser = await executeQuery(`
                SELECT u.*, e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name,
                       e.pr_phone AS pr_employee_phone,
                       COALESCE(NULLIF(TRIM(u.pr_phone), ''), NULLIF(TRIM(e.pr_phone), '')) AS resolved_phone
                FROM pr_users u
                LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
                WHERE LOWER(u.pr_username) = LOWER(?)
                ORDER BY (COALESCE(u.pr_is_active, 1) = 1) DESC, u.pr_user_id ASC
                LIMIT 1
            `, [masterUsername]);
            if (byMasterUser && byMasterUser.length > 0) {
                return byMasterUser[0];
            }
        }
        if (phone10 && masterPhone && phone10 === masterPhone) {
            const ownerRows = await executeQuery(`
                SELECT u.*, e.pr_employee_code, e.pr_first_name, e.pr_middle_name, e.pr_last_name,
                       e.pr_phone AS pr_employee_phone,
                       COALESCE(NULLIF(TRIM(u.pr_phone), ''), NULLIF(TRIM(e.pr_phone), ''), ?) AS resolved_phone
                FROM pr_users u
                LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
                WHERE LOWER(TRIM(COALESCE(u.pr_role, ''))) IN ('owner', 'superadmin', 'super_admin', 'super admin', 'master')
                ORDER BY (COALESCE(u.pr_is_active, 1) = 1) DESC, u.pr_user_id ASC
                LIMIT 1
            `, [masterPhone]);
            if (ownerRows && ownerRows.length > 0) {
                return ownerRows[0];
            }
        }
    }

    return null;
}

async function applyImmediateOwnerPasswordUpdate(user, newPassword, newHash, trimmedIdentifier, phone10, dbName) {
    const cols = await getPrUsersColumnSet();
    const setClauses = ['pr_password_hash = ?'];
    const params = [newHash];

    if (cols.has('pr_is_setup_needed')) {
        setClauses.push('pr_is_setup_needed = 0');
    }
    if (cols.has('pr_plain_password')) {
        setClauses.push('pr_plain_password = ?');
        params.push(newPassword);
    }
    if (cols.has('pr_pending_password_hash')) {
        setClauses.push('pr_pending_password_hash = NULL');
    }
    if (cols.has('pr_pending_plain_password')) {
        setClauses.push('pr_pending_plain_password = NULL');
    }
    if (cols.has('pr_password_update_status')) {
        setClauses.push("pr_password_update_status = 'NONE'");
    }
    if (cols.has('pr_updated_at')) {
        setClauses.push('pr_updated_at = NOW()');
    }
    if (cols.has('pr_is_active') && String(user.pr_account_status || '').toUpperCase() !== 'DEACTIVATED') {
        setClauses.push('pr_is_active = 1');
    }

    params.push(user.pr_user_id);

    await executeQuery(
        `UPDATE pr_users SET ${setClauses.join(', ')} WHERE pr_user_id = ?`,
        params
    );

    const syncMobile = user.resolved_phone || user.pr_phone || user.pr_employee_phone || phone10 || trimmedIdentifier;
    await syncUserPasswordToCeleris(
        user.pr_username,
        newHash,
        syncMobile,
        user.pr_company_id || undefined,
        dbName || undefined
    );
}

async function queueEmployeePasswordApproval(user, newPassword, pendingHash, verifiedCurrentPassword = null) {
    const cols = await getPrUsersColumnSet();
    const setClauses = [];
    const params = [];

    if (cols.has('pr_pending_password_hash')) {
        setClauses.push('pr_pending_password_hash = ?');
        params.push(pendingHash);
    }
    if (cols.has('pr_pending_plain_password')) {
        setClauses.push('pr_pending_plain_password = ?');
        params.push(newPassword);
    }
    if (verifiedCurrentPassword && user.pr_plain_password !== verifiedCurrentPassword && cols.has('pr_plain_password')) {
        setClauses.push('pr_plain_password = ?');
        params.push(verifiedCurrentPassword);
    }
    if (cols.has('pr_password_update_status')) {
        setClauses.push("pr_password_update_status = 'PENDING'");
    }
    if (cols.has('pr_password_update_requested_at')) {
        setClauses.push('pr_password_update_requested_at = NOW()');
    }
    if (cols.has('pr_updated_at')) {
        setClauses.push('pr_updated_at = NOW()');
    }

    if (setClauses.length > 0) {
        params.push(user.pr_user_id);
        await executeQuery(
            `UPDATE pr_users SET ${setClauses.join(', ')} WHERE pr_user_id = ?`,
            params
        );
    }

    // Send notification to both Admins and Managers
    try {
        const adminManagers = user.pr_company_id
            ? await executeQuery(`
                SELECT pr_user_id, pr_employee_id, pr_role 
                FROM pr_users 
                WHERE (
                    LOWER(pr_role) IN ('admin', 'owner', 'master', 'superadmin', 'manager', 'hr')
                    OR pr_role LIKE '%MANAGER%'
                ) AND pr_user_id != ? AND pr_is_active = 1
                  AND (pr_company_id = ? OR pr_company_id IS NULL)
            `, [user.pr_user_id, user.pr_company_id])
            : await executeQuery(`
                SELECT pr_user_id, pr_employee_id, pr_role 
                FROM pr_users 
                WHERE (
                    LOWER(pr_role) IN ('admin', 'owner', 'master', 'superadmin', 'manager', 'hr')
                    OR pr_role LIKE '%MANAGER%'
                ) AND pr_user_id != ? AND pr_is_active = 1
            `, [user.pr_user_id]);

        const empName = formatEmployeeName(user.pr_first_name, user.pr_middle_name, user.pr_last_name) || user.pr_username;
        const empCode = user.pr_employee_code || user.pr_username;
        const userRole = (user.pr_role || 'Employee').toUpperCase();

        for (const am of (adminManagers || [])) {
            await createNotification({
                userId: am.pr_user_id,
                employeeId: am.pr_employee_id,
                companyId: user.pr_company_id || 1,
                category: 'APPROVAL',
                title: 'Password Reset Request',
                message: `${userRole} ${empName} (${empCode}) requested a password reset. Awaiting approval.`,
                relatedId: `pw-reset-${user.pr_user_id}-${Date.now()}`,
                actionRoute: '/user'
            });
        }
    } catch (notifErr) {
        console.error('[Notification System] Could not dispatch reset notifications to admin/manager:', notifErr);
    }
}

/**
 * Resolves all candidate tenant DB records matching a username, mobile number, or employee code.
 * Shared by GET (button mode check) and POST (password update submission) so they stay consistent.
 */
async function resolveCandidatePasswordTargets(trimmedIdentifier, targetDb = '') {
    const cleanDigits = trimmedIdentifier.replace(/\D/g, '');
    const phone10 = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : '';
    const isOffline = process.env.IS_OFFLINE === 'true' || process.env.OFFLINE_MODE === 'true';
    const masterTimeoutMs = isOffline ? 1500 : 18000;

    // Gather candidate tenant DB contexts
    const candidateContexts = [];
    const checkedDbs = new Set();

    const addCandidate = (ctx) => {
        const dbKey = (ctx?.database || '').toLowerCase().trim();
        if (!dbKey || checkedDbs.has(dbKey)) return;
        checkedDbs.add(dbKey);
        candidateContexts.push(ctx);
    };

    if (targetDb) {
        addCandidate({ database: targetDb });
    } else {
        if (process.env.DB_NAME) {
            addCandidate({ database: process.env.DB_NAME });
        }

        try {
            const masterCompanies = await withTimeout(
                findCompaniesByMobileOrUsername(trimmedIdentifier),
                masterTimeoutMs,
                []
            );
            for (const mc of (masterCompanies || [])) {
                if (!mc.db_name) continue;
                addCandidate({
                    database: mc.db_name,
                    host: mc.db_host || undefined,
                    user: mc.db_user || undefined,
                    password: mc.db_pass !== undefined && mc.db_pass !== null ? mc.db_pass : undefined,
                    masterHints: {
                        masterUsername: mc.username || mc.owner_name || '',
                        companyPhone: mc.phone_number || '',
                    },
                });
            }
        } catch (mErr) {
            console.warn('[API/RequestPasswordUpdate] Master DB lookup notice:', mErr.message);
        }
    }

    // Search candidate DBs for matching user
    const matchedTargets = [];
    const searchCandidate = async (ctx) => {
        try {
            const foundUser = await runWithDatabase(
                {
                    database: ctx.database,
                    host: ctx.host,
                    user: ctx.user,
                    password: ctx.password,
                },
                () => findUserInActiveDb(trimmedIdentifier, phone10, ctx.masterHints || null)
            );
            if (foundUser) {
                matchedTargets.push({ ctx, user: foundUser });
            }
        } catch (dbErr) {
            console.warn(`[API/RequestPasswordUpdate] Lookup notice in DB '${ctx.database}':`, dbErr.message);
        }
    };

    for (const ctx of candidateContexts) {
        await searchCandidate(ctx);
    }

    // Fallback when no explicit targetDb and primary lookup found nothing:
    // check remaining registered Master DB companies (e.g. employee codes not in payroll_users)
    // and localhost databases in offline/local environments.
    if (matchedTargets.length === 0 && !targetDb) {
        try {
            const allMaster = await withTimeout(listAllMasterCompanies(), masterTimeoutMs, []);
            for (const mc of (allMaster || [])) {
                if (!mc.db_name) continue;
                const dbKey = mc.db_name.toLowerCase().trim();
                if (checkedDbs.has(dbKey)) continue;
                checkedDbs.add(dbKey);
                await searchCandidate({
                    database: mc.db_name,
                    host: mc.db_host || undefined,
                    user: mc.db_user || undefined,
                    password: mc.db_pass !== undefined && mc.db_pass !== null ? mc.db_pass : undefined,
                    masterHints: {
                        masterUsername: mc.owner_name || '',
                        companyPhone: mc.phone_number || '',
                    },
                });
                if (matchedTargets.length > 0) break;
            }
        } catch (allErr) {
            console.warn('[API/RequestPasswordUpdate] Fallback master scan notice:', allErr.message);
        }

        if (matchedTargets.length === 0 && (isOffline || !process.env.MASTER_DB_HOST?.trim())) {
            try {
                const scanConn = await mysql.createConnection({
                    host: 'localhost',
                    port: 3306,
                    user: 'root',
                    password: process.env.DB_PASSWORD !== undefined ? process.env.DB_PASSWORD : '',
                    connectTimeout: 800,
                });
                const [dbs] = await scanConn.query('SHOW DATABASES');
                const dbNames = dbs.map((d) => Object.values(d)[0]);
                await scanConn.end();

                for (const localDb of dbNames) {
                    if (['information_schema', 'performance_schema', 'mysql', 'sys'].includes(localDb)) continue;
                    const dbKey = String(localDb).toLowerCase().trim();
                    if (checkedDbs.has(dbKey)) continue;
                    checkedDbs.add(dbKey);
                    await searchCandidate({
                        database: localDb,
                        host: 'localhost',
                        user: 'root',
                        password: process.env.DB_PASSWORD !== undefined ? process.env.DB_PASSWORD : '',
                    });
                    if (matchedTargets.length > 0) break;
                }
            } catch (scanErr) {
                console.warn('[API/RequestPasswordUpdate] Localhost DB scan notice:', scanErr.message);
            }
        }
    }

    return { phone10, matchedTargets };
}

/**
 * GET /api/auth/request-password-update?username=<mobile>&dbName=<optional>
 * Returns only whether a matching forgot-password account requires approval (true for non-owners)
 * or resets immediately (false for Owner/SuperAdmin/Master).
 */
export async function GET(request) {
    const noStoreHeaders = { 'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate' };
    try {
        const { searchParams } = new URL(request.url);
        const rawIdentifier =
            searchParams.get('username')
            || searchParams.get('mobile')
            || searchParams.get('phone')
            || '';
        const targetDb =
            request.headers.get('x-database-name')?.trim()
            || searchParams.get('dbName')?.trim()
            || searchParams.get('selectedDbName')?.trim()
            || '';

        const trimmedIdentifier = String(rawIdentifier).trim();
        if (trimmedIdentifier.length < 3) {
            return NextResponse.json(
                { success: true, found: false, requiresApproval: false },
                { headers: noStoreHeaders }
            );
        }

        const { matchedTargets } = await resolveCandidatePasswordTargets(trimmedIdentifier, targetDb);
        const found = matchedTargets.length > 0;
        const requiresApproval = found
            ? matchedTargets.some((target) => !isOwnerRole(target.user.pr_role))
            : false;

        return NextResponse.json(
            { success: true, found, requiresApproval },
            { headers: noStoreHeaders }
        );
    } catch (error) {
        console.warn('[API/RequestPasswordUpdate][GET] Mode check notice:', error.message);
        return NextResponse.json(
            { success: false, found: false, requiresApproval: false },
            { status: 500, headers: noStoreHeaders }
        );
    }
}

/**
 * POST /api/auth/request-password-update
 * Submits a password update or forgot-password request.
 * Owner/SuperAdmin/Master forgot-password updates take effect immediately (and sync to Master DB);
 * employee/staff requests are queued for administrator/manager approval.
 */
export async function POST(request) {
    try {
        const body = await request.json();
        const {
            username,
            currentPassword,
            newPassword,
            isForgotPassword,
            selectedDbName,
            dbName,
            selectedCompanyId,
            companyId,
            pr_company_id,
        } = body;
        const targetDb = request.headers.get('x-database-name')?.trim()
            || (typeof selectedDbName === 'string' ? selectedDbName.trim() : '')
            || (typeof dbName === 'string' ? dbName.trim() : '')
            || '';
        const rawCompanyId = selectedCompanyId ?? companyId ?? pr_company_id ?? request.headers.get('x-company-id') ?? null;
        const targetCompanyId = rawCompanyId !== null && rawCompanyId !== '' && Number.isFinite(Number(rawCompanyId))
            ? Number(rawCompanyId)
            : null;

        if (!username || !newPassword) {
            return NextResponse.json({
                success: false,
                message: 'Account identifier (Username/Phone/Code) and new password are required'
            }, { status: 400 });
        }

        if (String(newPassword).length < 6) {
            return NextResponse.json({
                success: false,
                message: 'New password must contain at least 6 digits'
            }, { status: 400 });
        }

        const trimmedIdentifier = String(username).trim();
        const { phone10, matchedTargets } = await resolveCandidatePasswordTargets(trimmedIdentifier, targetDb);

        let scopedTargets = matchedTargets;
        if (targetCompanyId !== null) {
            const companyFiltered = matchedTargets.filter(
                (t) => Number(t.user?.pr_company_id) === targetCompanyId
            );
            if (companyFiltered.length > 0) {
                scopedTargets = companyFiltered;
            }
        }

        if (scopedTargets.length === 0) {
            return NextResponse.json({
                success: false,
                message: 'Account not found with this Username, Mobile number, or Employee code'
            }, { status: 404 });
        }

        // If NOT forgot-password, verify current password
        let targetsToProcess = scopedTargets;
        if (!isForgotPassword) {
            if (!currentPassword) {
                return NextResponse.json({
                    success: false,
                    message: 'Current password is required to change password'
                }, { status: 400 });
            }

            targetsToProcess = matchedTargets.filter(({ user }) => (
                verifyPassword(currentPassword, user.pr_password_hash)
                || (user.pr_plain_password && user.pr_plain_password === currentPassword)
            ));

            if (targetsToProcess.length === 0) {
                return NextResponse.json({
                    success: false,
                    message: 'Current password does not match. Please verify and try again.'
                }, { status: 401 });
            }
        }

        const newHash = hashPassword(newPassword);

        const immediateTargets = isForgotPassword
            ? targetsToProcess.filter((target) => isOwnerRole(target.user.pr_role))
            : [];
        const queuedTargets = isForgotPassword
            ? targetsToProcess.filter((target) => !isOwnerRole(target.user.pr_role))
            : targetsToProcess;

        for (const target of immediateTargets) {
            await runWithDatabase(
                {
                    database: target.ctx.database,
                    host: target.ctx.host,
                    user: target.ctx.user,
                    password: target.ctx.password,
                },
                () => applyImmediateOwnerPasswordUpdate(
                    target.user,
                    newPassword,
                    newHash,
                    trimmedIdentifier,
                    phone10,
                    target.ctx.database
                )
            );
        }

        for (const target of queuedTargets) {
            await runWithDatabase(
                {
                    database: target.ctx.database,
                    host: target.ctx.host,
                    user: target.ctx.user,
                    password: target.ctx.password,
                },
                () => queueEmployeePasswordApproval(
                    target.user,
                    newPassword,
                    newHash,
                    !isForgotPassword ? currentPassword : null
                )
            );
        }

        const primary = immediateTargets[0] || targetsToProcess[0];
        const hasImmediate = immediateTargets.length > 0;
        const hasQueued = queuedTargets.length > 0;

        let responseMessage = 'Password reset request submitted successfully. Awaiting approval from Administrator or Manager.';
        if (hasImmediate && !hasQueued) {
            responseMessage = 'Password updated successfully! You can now sign in with your new password.';
        } else if (hasImmediate && hasQueued) {
            responseMessage = 'Owner password updated immediately! Employee/staff account requests are awaiting approval from Administrator or Manager.';
        }

        const res = NextResponse.json({
            success: true,
            pendingApproval: hasQueued,
            passwordUpdated: hasImmediate,
            message: responseMessage,
            data: {
                userId: primary.user.pr_user_id,
                username: primary.user.pr_username,
                employeeCode: primary.user.pr_employee_code || primary.user.pr_username,
                role: primary.user.pr_role || (hasImmediate ? 'Owner' : 'EMPLOYEE'),
                status: hasQueued ? 'PENDING' : 'UPDATED',
                companyId: primary.user.pr_company_id || targetCompanyId || null,
                dbName: primary.ctx.database,
            }
        });
        res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        return res;
    } catch (error) {
        console.error('Error requesting password update:', error);
        return NextResponse.json({
            success: false,
            message: 'Failed to request password update',
            error: error?.message
        }, { status: 500 });
    }
}
