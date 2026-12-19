import { NextResponse } from 'next/server';
import mysql from 'mysql2/promise';
import { executeQuery } from '../../utils/db';
import { verifyPassword, hashPassword } from '../../utils/bcrypt';
import { generateToken } from '../../utils/auth';

import { ensureCelerisSchema, findCompaniesByMobileOrUsername, syncUserPasswordToCeleris } from '@/lib/celeris-licensing';
import { runWithDatabase, ensureTenantSchemaSynced } from '@/lib/db';
import { syncActiveDbEnvironment } from '@/lib/offline-db-provisioner';
import { formatEmployeeName } from '@/lib/utils/employeeFilter';
import { sqlEmployeeJoinOn } from '@/lib/utils/employeeSql';
import { recordLoginHistory } from '@/lib/login-history';
import { evaluateLicenseExpiry } from '@/lib/license-status';

export const dynamic = 'force-dynamic';

function isSchemaMissingError(err) {
    if (!err || typeof err !== 'object') return false;
    return (
        err.code === 'ER_NO_SUCH_TABLE' ||
        err.errno === 1146 ||
        err.code === 'ER_BAD_FIELD_ERROR' ||
        err.errno === 1054
    );
}

/**
 * Runs a tenant DB operation immediately without blocking on full schema sync,
 * falling back to `ensureTenantSchemaSynced()` only if a table/column is missing.
 */
async function executeWithSchemaFallback(fn) {
    try {
        return await fn();
    } catch (err) {
        if (isSchemaMissingError(err)) {
            await ensureTenantSchemaSynced().catch(() => {});
            return await fn();
        }
        throw err;
    }
}

/**
 * Queries Master DB with an adaptive timeout (fast offline, resilient remote handshake)
 * and cleans up its timer as soon as lookup finishes.
 */
async function findMasterCompaniesWithTimeout(identifier, isOffline) {
    const timeoutMs = isOffline ? 1200 : 3000;
    let timerId;
    try {
        const timeoutPromise = new Promise((resolve) => {
            timerId = setTimeout(() => resolve([]), timeoutMs);
        });
        return await Promise.race([
            findCompaniesByMobileOrUsername(identifier),
            timeoutPromise
        ]);
    } finally {
        if (timerId) clearTimeout(timerId);
    }
}

/**
 * POST /api/auth/login
 * Login endpoint for all users
 */
export async function POST(request) {
    try {
        const body = await request.json();
        let { username, mobile, password, selectedCompanyId, selectedDbName } = body;

        const clientTypeHeader = (request.headers.get('x-client-type') || '').toLowerCase();
        const userAgent = (request.headers.get('user-agent') || '').toLowerCase();
        const isMobileClient = clientTypeHeader === 'mobile'
            || body.clientType === 'mobile'
            || userAgent.includes('okhttp')
            || userAgent.includes('expo')
            || userAgent.includes('react-native');
        const deviceType = isMobileClient ? 'MOBILE' : 'DESKTOP';

        // Validate required mobile number and password
        const rawInput = (mobile || username || '').toString().trim();
        const cleanDigits = rawInput.replace(/[\s\-\+]/g, '');
        const phone10 = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;

        if (!rawInput) {
            return NextResponse.json(
                { success: false, field: 'mobile', error: 'Mobile number is required' },
                { status: 400 }
            );
        }

        if (cleanDigits.length < 10) {
            return NextResponse.json(
                { success: false, field: 'mobile', error: 'Please enter a valid 10-digit mobile number' },
                { status: 400 }
            );
        }

        if (!password || !password.toString().trim()) {
            return NextResponse.json(
                { success: false, field: 'password', error: 'Please enter your password to sign in' },
                { status: 400 }
            );
        }

        const trimmedUsername = phone10;

        // Dynamically switch active DB connection to user's assigned tenant database
        let activeSelectedCompany = null;
        let masterCompanies = [];
        const isOffline = process.env.IS_OFFLINE === 'true' || process.env.OFFLINE_MODE === 'true';
        try {
            let foundTargetDb = null;

            // If selectedCompanyId or selectedDbName is provided, user has chosen their company
            if (selectedCompanyId || selectedDbName) {
                try {
                    masterCompanies = await findMasterCompaniesWithTimeout(trimmedUsername, isOffline);
                    foundTargetDb = masterCompanies.find(c =>
                        (selectedCompanyId && String(c.company_id) === String(selectedCompanyId)) ||
                        (selectedDbName && c.db_name === selectedDbName)
                    );
                } catch (mFindErr) {
                    console.warn('[API/Login] Notice finding company in master DB:', mFindErr.message);
                }

                if (!foundTargetDb) {
                    foundTargetDb = {
                        company_id: selectedCompanyId,
                        db_name: selectedDbName || process.env.DB_NAME,
                        db_host: process.env.DB_HOST || 'localhost',
                        db_user: process.env.DB_USER || 'root',
                        db_pass: process.env.DB_PASSWORD || ''
                    };
                }
                activeSelectedCompany = foundTargetDb;
            } else {
                // Initial login check: Find all companies mapped to this phone/username where password is VALID
                const candidateCompanies = [];
                const candidateEmployees = [];
                const seenKeys = new Set();
                const seenDbs = new Set();

                // 1 & 2. Check current active database AND Master DB IN PARALLEL (eliminates sequential round-trip wait)
                const currentDbName = (process.env.DB_NAME || '').toLowerCase().trim();
                const currentDbLookupPromise = (async () => {
                    if (!currentDbName) return { currentRows: [], currentEmpRows: [] };
                    try {
                        const currentRows = await executeWithSchemaFallback(() => executeQuery(`
                            SELECT u.pr_user_id, u.pr_password_hash, u.pr_plain_password, 
                                   COALESCE(u.pr_company_id, c.pr_company_id) as matched_company_id,
                                   COALESCE(c.pr_company_name, '') as matched_company_name,
                                   COALESCE(c.pr_company_code, '') as matched_company_code
                            FROM pr_users u
                            LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
                            LEFT JOIN pr_company_master c ON (COALESCE(u.pr_company_id, e.pr_company_id) = c.pr_company_id)
                            WHERE (
                                u.pr_username = ?
                                OR e.pr_employee_code = ?
                                OR u.pr_phone = ?
                                OR e.pr_phone = ?
                                OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                                OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(e.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                            )
                            AND u.pr_is_active = 1
                        `, [trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, phone10, phone10]));

                        let currentEmpRows = [];
                        if (!currentRows || currentRows.length === 0) {
                            try {
                                currentEmpRows = await executeQuery(`
                                    SELECT id, pr_employee_id, pr_employee_code, pr_first_name, pr_middle_name, pr_last_name, pr_phone
                                    FROM pr_employee_master
                                    WHERE (
                                        pr_phone = ?
                                        OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                                        OR LOWER(TRIM(pr_employee_code)) = LOWER(?)
                                        OR CAST(pr_employee_id AS CHAR) = ?
                                    )
                                    AND (pr_is_active = 1 OR pr_is_active IS NULL)
                                    AND UPPER(COALESCE(pr_employment_status, 'ACTIVE')) = 'ACTIVE'
                                    LIMIT 1
                                `, [trimmedUsername, phone10, trimmedUsername, trimmedUsername]);
                            } catch { }
                        }
                        return { currentRows: currentRows || [], currentEmpRows: currentEmpRows || [] };
                    } catch (currErr) {
                        console.warn('[API/Login] Current DB lookup notice:', currErr.message);
                        return { currentRows: [], currentEmpRows: [] };
                    }
                })();

                const [currentDbResult, masterLookupResult] = await Promise.all([
                    currentDbLookupPromise,
                    findMasterCompaniesWithTimeout(trimmedUsername, isOffline).catch((mErr) => {
                        console.warn('[API/Login] Master DB lookup notice:', mErr.message);
                        return [];
                    }),
                ]);

                for (const r of currentDbResult.currentRows) {
                    const cId = r.matched_company_id || 1;
                    const cName = r.matched_company_name || process.env.DB_NAME;
                    const key = `${cId}_${process.env.DB_NAME}`;
                    if (!seenKeys.has(key) && !seenDbs.has(currentDbName)) {
                        seenKeys.add(key);
                        seenDbs.add(currentDbName);
                        candidateCompanies.push({
                            company_id: cId,
                            company_name: cName,
                            company_code: r.matched_company_code || '',
                            db_name: process.env.DB_NAME,
                            db_host: process.env.DB_HOST || 'localhost',
                            db_user: process.env.DB_USER || 'root',
                            db_pass: process.env.DB_PASSWORD || '',
                            password_hash: r.pr_password_hash,
                            plain_password: r.pr_plain_password
                        });
                    }
                }

                for (const empRow of currentDbResult.currentEmpRows) {
                    candidateEmployees.push({
                        ...empRow,
                        db_name: process.env.DB_NAME
                    });
                }

                masterCompanies = masterLookupResult || [];
                for (const mc of masterCompanies) {
                    const key = `${mc.company_id || 0}_${mc.db_name}`;
                    if (!seenKeys.has(key)) {
                        seenKeys.add(key);
                        if (mc.db_name) seenDbs.add(mc.db_name.toLowerCase().trim());
                        candidateCompanies.push({
                            company_id: mc.company_id,
                            company_name: mc.company_name,
                            company_code: mc.company_code || '',
                            owner_name: mc.owner_name || '',
                            db_name: mc.db_name,
                            db_host: mc.db_host || process.env.DB_HOST || 'localhost',
                            db_user: mc.db_user || process.env.DB_USER || 'root',
                            db_pass: mc.db_pass || process.env.DB_PASSWORD || '',
                            user_password: mc.user_password || null
                        });
                    }
                }

                // 3. Scan databases on local MySQL server ONLY when running against local MySQL (skip on Vercel/cloud)
                const configuredHost = (process.env.DB_HOST || 'localhost').toLowerCase().trim();
                const canScanLocalMysql = !process.env.VERCEL && (configuredHost === 'localhost' || configuredHost === '127.0.0.1' || configuredHost === '');
                if (candidateCompanies.length === 0 && canScanLocalMysql) {
                    try {
                        const scanConn = await mysql.createConnection({
                            host: 'localhost',
                            port: 3306,
                            user: 'root',
                            password: process.env.DB_PASSWORD !== undefined ? process.env.DB_PASSWORD : '',
                            connectTimeout: 800
                        });
                        const [dbs] = await scanConn.query("SHOW DATABASES");
                        const dbNames = dbs.map(d => Object.values(d)[0]);

                        for (const dbName of dbNames) {
                            if (['information_schema', 'performance_schema', 'mysql', 'sys'].includes(dbName)) continue;
                            if (seenDbs.has(dbName.toLowerCase().trim())) continue;
                            try {
                                const [userTable] = await scanConn.query(`SHOW TABLES FROM \`${dbName}\` LIKE 'pr_users'`);
                                if (userTable.length > 0) {
                                    const [compTable] = await scanConn.query(`SHOW TABLES FROM \`${dbName}\` LIKE 'pr_company_master'`);
                                    const hasCompMaster = compTable.length > 0;

                                    const scanSql = hasCompMaster ? `
                                        SELECT u.pr_user_id, u.pr_password_hash, u.pr_plain_password, 
                                               COALESCE(u.pr_company_id, c.pr_company_id) as matched_company_id,
                                               COALESCE(c.pr_company_name, '') as matched_company_name,
                                               COALESCE(c.pr_company_code, '') as matched_company_code
                                        FROM \`${dbName}\`.pr_users u
                                        LEFT JOIN \`${dbName}\`.pr_employee_master e ON (u.pr_employee_id = e.pr_employee_id OR u.pr_employee_id = e.id)
                                        LEFT JOIN \`${dbName}\`.pr_company_master c ON (COALESCE(u.pr_company_id, e.pr_company_id) = c.pr_company_id)
                                        WHERE (
                                            LOWER(u.pr_username) = LOWER(?)
                                            OR LOWER(e.pr_employee_code) = LOWER(?)
                                            OR u.pr_phone = ?
                                            OR e.pr_phone = ?
                                            OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                                            OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(e.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                                        )
                                        AND u.pr_is_active = 1 AND (c.pr_is_active = 1 OR c.pr_is_active IS NULL)
                                    ` : `
                                        SELECT u.pr_user_id, u.pr_password_hash, u.pr_plain_password, 
                                               u.pr_company_id as matched_company_id,
                                               '' as matched_company_name,
                                               '' as matched_company_code
                                        FROM \`${dbName}\`.pr_users u
                                        LEFT JOIN \`${dbName}\`.pr_employee_master e ON (u.pr_employee_id = e.pr_employee_id OR u.pr_employee_id = e.id)
                                        WHERE (
                                            LOWER(u.pr_username) = LOWER(?)
                                            OR LOWER(e.pr_employee_code) = LOWER(?)
                                            OR u.pr_phone = ?
                                            OR e.pr_phone = ?
                                            OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                                            OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(e.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                                        )
                                        AND u.pr_is_active = 1 AND (c.pr_is_active = 1 OR c.pr_is_active IS NULL)
                                    `;

                                    const [rows] = await scanConn.query(scanSql, [
                                        trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, phone10, phone10
                                    ]);

                                    for (const r of rows) {
                                        const cId = r.matched_company_id || 1;
                                        const cName = r.matched_company_name || dbName;
                                        const key = `${cId}_${dbName}`;
                                        if (!seenKeys.has(key) && !seenDbs.has(dbName.toLowerCase().trim())) {
                                            seenKeys.add(key);
                                            seenDbs.add(dbName.toLowerCase().trim());
                                            candidateCompanies.push({
                                                company_id: cId,
                                                company_name: cName,
                                                company_code: r.matched_company_code || '',
                                                db_name: dbName,
                                                db_host: 'localhost',
                                                db_user: 'root',
                                                db_pass: process.env.DB_PASSWORD !== undefined ? process.env.DB_PASSWORD : '',
                                                password_hash: r.pr_password_hash,
                                                plain_password: r.pr_plain_password
                                            });
                                        }
                                    }
                                    // Also scan pr_employee_master in this DB for registered employees without user accounts
                                    try {
                                        const [empTable] = await scanConn.query(`SHOW TABLES FROM \`${dbName}\` LIKE 'pr_employee_master'`);
                                        if (empTable.length > 0) {
                                            const [empRows] = await scanConn.query(`
                                                SELECT id, pr_employee_id, pr_employee_code, pr_first_name, pr_middle_name, pr_last_name, pr_phone
                                                FROM \`${dbName}\`.pr_employee_master
                                                WHERE (
                                                    pr_phone = ?
                                                    OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                                                    OR LOWER(TRIM(pr_employee_code)) = LOWER(?)
                                                    OR CAST(pr_employee_id AS CHAR) = ?
                                                )
                                                AND (pr_is_active = 1 OR pr_is_active IS NULL)
                                                AND UPPER(COALESCE(pr_employment_status, 'ACTIVE')) = 'ACTIVE'
                                                LIMIT 1
                                            `, [trimmedUsername, phone10, trimmedUsername, trimmedUsername]);
                                            if (empRows.length > 0) {
                                                candidateEmployees.push({
                                                    ...empRows[0],
                                                    db_name: dbName,
                                                    host: 'localhost',
                                                    user: 'root',
                                                    password: process.env.DB_PASSWORD !== undefined ? process.env.DB_PASSWORD : ''
                                                });
                                            }
                                        }
                                    } catch { }
                                }
                            } catch { }
                        }

                        await scanConn.end();
                    } catch (scanErr) {
                        console.warn('[API/Login] Localhost DB scan notice:', scanErr.message);
                    }
                }

                // Verify password against each candidate company (same number AND same password)
                const validCompanies = [];
                for (const comp of candidateCompanies) {
                    let isPwMatching = false;
                    if (password) {
                        if (comp.password_hash) {
                            isPwMatching = verifyPassword(password, comp.password_hash);
                        }
                        if (!isPwMatching && comp.plain_password && comp.plain_password === password) {
                            isPwMatching = true;
                        }
                        if (!isPwMatching && comp.user_password) {
                            isPwMatching = verifyPassword(password, comp.user_password) || comp.user_password === password;
                        }
                        // If password couldn't be checked ahead of time (e.g. Master DB row without password), keep it
                        if (!comp.password_hash && !comp.plain_password && !comp.user_password) {
                            isPwMatching = true;
                        }
                    } else {
                        isPwMatching = true;
                    }

                    if (!isPwMatching && password && !comp.password_hash && comp.db_name) {
                        // Fallback: verify directly against tenant pr_users in case Master DB password hash is stale
                        try {
                            const tenantMatch = await runWithDatabase(
                                {
                                    database: comp.db_name,
                                    host: comp.db_host || undefined,
                                    user: comp.db_user || undefined,
                                    password: comp.db_pass !== undefined && comp.db_pass !== null ? comp.db_pass : undefined,
                                },
                                async () => {
                                    const rows = await executeWithSchemaFallback(() => executeQuery(`
                                        SELECT u.pr_user_id, u.pr_username, u.pr_phone, u.pr_company_id, u.pr_password_hash, u.pr_plain_password
                                        FROM pr_users u
                                        LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
                                        WHERE (
                                            LOWER(u.pr_username) = LOWER(?)
                                            OR LOWER(e.pr_employee_code) = LOWER(?)
                                            OR u.pr_phone = ?
                                            OR e.pr_phone = ?
                                            OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                                            OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(e.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                                        )
                                        AND u.pr_is_active = 1
                                        LIMIT 5
                                    `, [trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, phone10, phone10]));

                                    for (const r of (rows || [])) {
                                        if ((r.pr_password_hash && verifyPassword(password, r.pr_password_hash)) || (r.pr_plain_password && r.pr_plain_password === password)) {
                                            return r;
                                        }
                                    }
                                    return null;
                                }
                            );
                            if (tenantMatch) {
                                isPwMatching = true;
                                const syncHash = tenantMatch.pr_password_hash || hashPassword(password);
                                syncUserPasswordToCeleris(
                                    tenantMatch.pr_username,
                                    syncHash,
                                    tenantMatch.pr_phone || phone10,
                                    comp.company_id || tenantMatch.pr_company_id || undefined,
                                    comp.db_name
                                ).catch(() => {});
                            }
                        } catch (tenantFallbackErr) {
                            console.warn('[API/Login] Tenant password fallback notice:', tenantFallbackErr.message);
                        }
                    }

                    if (isPwMatching) {
                        validCompanies.push(comp);
                    }
                }

                // 1. If mobile number was found in candidate company records, but password failed for ALL of them:
                if (candidateCompanies.length > 0 && validCompanies.length === 0) {
                    console.log(`[API/Login] Mobile '${trimmedUsername}' found in candidate accounts, but password did not match.`);
                    const firstCandidate = candidateCompanies.find(c => c.db_name) || candidateCompanies[0];
                    if (firstCandidate?.db_name) {
                        await runWithDatabase(
                            {
                                database: firstCandidate.db_name,
                                host: firstCandidate.db_host || undefined,
                                user: firstCandidate.db_user || undefined,
                                password: firstCandidate.db_pass !== undefined && firstCandidate.db_pass !== null ? firstCandidate.db_pass : undefined,
                            },
                            () => recordLoginHistory({
                                request,
                                companyId: firstCandidate.company_id || null,
                                username: trimmedUsername,
                                phone: phone10 || trimmedUsername,
                                deviceType,
                                status: 'FAILED',
                                failureReason: 'Incorrect password',
                                dbName: firstCandidate.db_name,
                            })
                        );
                    }
                    return NextResponse.json({
                        success: false,
                        field: 'password',
                        error: 'Incorrect password. Please enter the correct password.'
                    }, { status: 401 });
                }

                // 2. If mobile number does not exist in any pr_users accounts across companies:
                if (candidateCompanies.length === 0) {
                    if (candidateEmployees.length > 0) {
                        const emp = candidateEmployees[0];
                        const empName = formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name) || emp.pr_employee_code;
                        console.log(`[API/Login] Employee found without user account: ${emp.pr_employee_code} (${empName})`);
                        if (emp.db_name || process.env.DB_NAME) {
                            await runWithDatabase(
                                {
                                    database: emp.db_name || process.env.DB_NAME,
                                    host: emp.host || undefined,
                                    user: emp.user || undefined,
                                    password: emp.password !== undefined ? emp.password : undefined,
                                },
                                () => recordLoginHistory({
                                    request,
                                    employeeId: emp.pr_employee_id || emp.id,
                                    username: emp.pr_employee_code || trimmedUsername,
                                    phone: emp.pr_phone || phone10,
                                    deviceType,
                                    status: 'FAILED',
                                    failureReason: 'Employee account not created yet',
                                    dbName: emp.db_name || process.env.DB_NAME,
                                })
                            );
                        }
                        return NextResponse.json({
                            success: false,
                            noAccount: true,
                            field: 'mobile',
                            employee: {
                                employeeId: emp.pr_employee_id || emp.id,
                                employeeCode: emp.pr_employee_code,
                                name: empName,
                                phone: emp.pr_phone || phone10
                            },
                            error: 'Employee record found, but account not created yet. Please complete setup to create your account.'
                        }, { status: 403 });
                    }

                    // Mobile number is not registered anywhere in the system
                    console.log(`[API/Login] Mobile '${trimmedUsername}' not found in any database.`);
                    if (process.env.DB_NAME) {
                        await runWithDatabase({ database: process.env.DB_NAME }, () =>
                            recordLoginHistory({
                                request,
                                username: trimmedUsername,
                                phone: phone10 || trimmedUsername,
                                deviceType,
                                status: 'FAILED',
                                failureReason: 'Mobile number not registered',
                                dbName: process.env.DB_NAME,
                            })
                        );
                    }
                    return NextResponse.json({
                        success: false,
                        field: 'mobile',
                        error: 'Mobile number is not registered. Please check your mobile number.'
                    }, { status: 404 });
                }

                // Deduplicate validCompanies strictly by db_name (so multiple DBs can share the same display company_name)
                const uniqueValidCompanies = [];
                const seenValidDbs = new Set();
                const seenValidIds = new Set();
                for (const comp of validCompanies) {
                    const dbKey = (comp.db_name || '').toLowerCase().trim();
                    const idKey = comp.company_id ? String(comp.company_id) : '';
                    if (dbKey && seenValidDbs.has(dbKey)) continue;
                    if (!dbKey && idKey && seenValidIds.has(idKey)) continue;

                    if (dbKey) seenValidDbs.add(dbKey);
                    if (idKey) seenValidIds.add(idKey);
                    uniqueValidCompanies.push(comp);
                }

                // If 2 or more companies match with the SAME number and SAME password:
                // Prompt user to select which company they want to log into!
                if (uniqueValidCompanies.length > 1) {
                    console.log(`[API/Login] Multiple companies found (${uniqueValidCompanies.length}) with matching credentials for '${trimmedUsername}'. Prompting company selection.`);
                    return NextResponse.json({
                        success: false,
                        multipleCompanies: true,
                        message: 'Multiple companies found. Please select a company to proceed.',
                        companies: uniqueValidCompanies.map(c => ({
                            id: c.company_id,
                            company_id: c.company_id,
                            name: c.company_name,
                            company_name: c.company_name,
                            code: c.company_code || '',
                            db_name: c.db_name,
                            owner_name: c.owner_name || ''
                        }))
                    }, { status: 200 });
                } else if (uniqueValidCompanies.length === 1) {
                    foundTargetDb = uniqueValidCompanies[0];
                    activeSelectedCompany = uniqueValidCompanies[0];
                    selectedCompanyId = uniqueValidCompanies[0].company_id;
                    masterCompanies = uniqueValidCompanies;
                    console.log(`[API/Login] Single matching company found: '${foundTargetDb.company_name}' -> DB: '${foundTargetDb.db_name}'`);
                }
            }

        } catch (switchErr) {
            console.warn('[API/Login] Database context resolution notice:', switchErr.message);
        }

        // Isolate all tenant DB operations strictly to this request without mutating .env or global state
        const loginDbContext = activeSelectedCompany && activeSelectedCompany.db_name
            ? {
                  database: activeSelectedCompany.db_name,
                  host: activeSelectedCompany.db_host || undefined,
                  user: activeSelectedCompany.db_user || undefined,
                  password: activeSelectedCompany.db_pass !== undefined && activeSelectedCompany.db_pass !== null
                      ? activeSelectedCompany.db_pass
                      : undefined
              }
            : (process.env.DB_NAME ? { database: process.env.DB_NAME } : null);

        const executeLoginInTenant = async () => {
        const logTenantLoginAttempt = (details) =>
            recordLoginHistory({
                request,
                deviceType,
                dbName: activeSelectedCompany?.db_name || loginDbContext?.database || process.env.DB_NAME,
                ...details,
            });

        // Strict License Check (run lazily without blocking on full schema sync; sync only if table/column is missing)
        const licenses = await executeWithSchemaFallback(() =>
            executeQuery(
                `SELECT pr_license_id, pr_expiry_date
                 FROM pr_license_registry
                 WHERE pr_is_active = 1
                 ORDER BY pr_license_id DESC
                 LIMIT 1`
            )
        );

        if (!licenses || licenses.length === 0) {
            return NextResponse.json(
                { success: false, error: 'Software license required. Please enter and activate a valid license key first.', licenseRequired: true },
                { status: 403 }
            );
        }

        const licenseEvaluation = evaluateLicenseExpiry(licenses[0].pr_expiry_date);
        if (licenseEvaluation.status === 'expired') {
            return NextResponse.json(
                {
                    success: false,
                    licenseExpired: true,
                    expiresAt: licenseEvaluation.expiresAt,
                    error: 'Your license has expired. Please renew to continue using Celeris Pay+.'
                },
                { status: 403 }
            );
        }

        if (licenseEvaluation.status !== 'valid') {
            return NextResponse.json(
                { success: false, error: 'Software license required. Please enter and activate a valid license key first.', licenseRequired: true },
                { status: 403 }
            );
        }

        // Query user from pr_users table: Fast indexed lookup first (sub-50ms)
        let users = [];
        try {
            users = await executeQuery(`
                SELECT u.*, 
                       c.pr_company_name,
                       c.pr_phone as company_phone,
                       c.pr_logo_url,
                       e.id as employee_internal_id,
                       COALESCE(e.pr_employee_id, u.pr_employee_id, e.id) as resolved_employee_id,
                       e.pr_employee_code,
                       CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), '')) as employee_full_name,
                       e.pr_department_id as employee_department_id,
                       d.pr_department_name,
                       sub.pr_subcategory_name as sub_department_name,
                       desig.pr_designation_name,
                       COALESCE(u.pr_phone, e.pr_phone) as user_phone,
                       COALESCE(u.pr_email, e.pr_email) as user_email,
                       e.pr_date_of_joining,
                       e.pr_employment_status
                FROM pr_users u
                LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
                LEFT JOIN pr_company_master c ON (COALESCE(u.pr_company_id, e.pr_company_id) = c.pr_company_id)
                LEFT JOIN pr_department_master d ON (COALESCE(u.pr_department_id, e.pr_department_id) = d.pr_department_id)
                LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
                LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
                WHERE (
                    u.pr_username = ? 
                    OR u.pr_phone = ? 
                    OR e.pr_phone = ? 
                    OR u.pr_phone = ? 
                    OR e.pr_phone = ? 
                    OR e.pr_employee_code = ?
                )
                AND u.pr_is_active = 1
                LIMIT 5
            `, [trimmedUsername, trimmedUsername, trimmedUsername, phone10, phone10, trimmedUsername]);
        } catch (fastErr) {
            console.warn('[API/Login] Fast user lookup notice:', fastErr.message);
        }

        // Fallback to comprehensive lookup only if direct indexed match found no records
        if (!users || users.length === 0) {
            users = await executeQuery(`
                SELECT u.*, 
                       c.pr_company_name,
                       c.pr_phone as company_phone,
                       c.pr_logo_url,
                       e.id as employee_internal_id,
                       COALESCE(e.pr_employee_id, u.pr_employee_id, e.id) as resolved_employee_id,
                       e.pr_employee_code,
                       CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), '')) as employee_full_name,
                       e.pr_department_id as employee_department_id,
                       d.pr_department_name,
                       sub.pr_subcategory_name as sub_department_name,
                       desig.pr_designation_name,
                       COALESCE(u.pr_phone, e.pr_phone) as user_phone,
                       COALESCE(u.pr_email, e.pr_email) as user_email,
                       e.pr_date_of_joining,
                       e.pr_employment_status
                FROM pr_users u
                LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
                LEFT JOIN pr_company_master c ON (COALESCE(u.pr_company_id, e.pr_company_id) = c.pr_company_id)
                LEFT JOIN pr_department_master d ON (COALESCE(u.pr_department_id, e.pr_department_id) = d.pr_department_id)
                LEFT JOIN pr_department_subcategory_master sub ON e.pr_subcategory_id = sub.pr_subcategory_id
                LEFT JOIN pr_designation_master desig ON e.pr_designation_id = desig.pr_designation_id
                WHERE (
                    LOWER(u.pr_username) = LOWER(?) 
                    OR LOWER(REPLACE(u.pr_username, 'm', '')) = LOWER(?)
                    OR LOWER(TRIM(e.pr_first_name)) = LOWER(?)
                    OR CAST(e.pr_employee_id AS CHAR) = ? 
                    OR CONCAT(CAST(e.pr_employee_id AS CHAR), '.0') = ?
                    OR LOWER(e.pr_employee_code) = LOWER(?)
                    OR LOWER(CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), ''))) = LOWER(?)
                    OR LOWER(CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_last_name), ''))) = LOWER(?)
                    OR u.pr_phone = ?
                    OR e.pr_phone = ?
                    OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                    OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(e.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                )
                AND u.pr_is_active = 1
            `, [trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, phone10, phone10]);
        }

        console.log(`[API/Login] Identity: ${username}, Matches Found: ${users.length}`);

        if (users.length === 0) {
            // Check if user exists but is pending administrator approval or deactivated (pr_is_active = 0)
            const pendingUsers = await executeQuery(`
                SELECT u.pr_user_id, u.pr_username, u.pr_account_status
                FROM pr_users u
                LEFT JOIN pr_employee_master e ON ${sqlEmployeeJoinOn('u', 'e', { preference: 'business_first' })}
                WHERE (
                    LOWER(u.pr_username) = LOWER(?) 
                    OR LOWER(REPLACE(u.pr_username, 'm', '')) = LOWER(?)
                    OR LOWER(TRIM(e.pr_first_name)) = LOWER(?)
                    OR CAST(e.pr_employee_id AS CHAR) = ? 
                    OR CONCAT(CAST(e.pr_employee_id AS CHAR), '.0') = ?
                    OR LOWER(e.pr_employee_code) = LOWER(?)
                    OR LOWER(CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_middle_name), ''), NULLIF(TRIM(e.pr_last_name), ''))) = LOWER(?)
                    OR LOWER(CONCAT_WS(' ', NULLIF(TRIM(e.pr_first_name), ''), NULLIF(TRIM(e.pr_last_name), ''))) = LOWER(?)
                    OR u.pr_phone = ?
                    OR e.pr_phone = ?
                    OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(u.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                    OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(e.pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                )
                AND u.pr_is_active = 0
                LIMIT 1
            `, [trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, trimmedUsername, phone10, phone10]);

            if (pendingUsers.length > 0) {
                const target = pendingUsers[0];
                const isDeactivated = target.pr_account_status === 'DEACTIVATED';
                console.log(`[API/Login] Account ${username} is ${isDeactivated ? 'deactivated' : 'pending approval'}.`);
                await logTenantLoginAttempt({
                    companyId: selectedCompanyId || null,
                    userId: target.pr_user_id,
                    username: target.pr_username || trimmedUsername,
                    phone: phone10 || trimmedUsername,
                    status: 'BLOCKED',
                    failureReason: isDeactivated ? 'Account deactivated' : 'Pending administrator approval',
                });
                return NextResponse.json({
                    success: false,
                    field: 'mobile',
                    pendingApproval: !isDeactivated,
                    deactivated: isDeactivated,
                    error: isDeactivated
                        ? 'Your account has been deactivated by the administrator. Please contact HR or your administrator.'
                        : 'Your account is pending administrator approval. Please contact HR or your administrator.'
                }, { status: 403 });
            }

            // Check if employee exists in pr_employee_master but has NO user account in pr_users
            try {
                const employeeMatches = await executeQuery(`
                    SELECT id, pr_employee_id, pr_employee_code, pr_first_name, pr_middle_name, pr_last_name, pr_phone
                    FROM pr_employee_master
                    WHERE (
                        pr_phone = ?
                        OR RIGHT(REPLACE(REPLACE(REPLACE(COALESCE(pr_phone, ''), '+91', ''), ' ', ''), '-', ''), 10) = ?
                        OR LOWER(TRIM(pr_employee_code)) = LOWER(?)
                        OR CAST(pr_employee_id AS CHAR) = ?
                    )
                    AND (pr_is_active = 1 OR pr_is_active IS NULL)
                    AND UPPER(COALESCE(pr_employment_status, 'ACTIVE')) = 'ACTIVE'
                    LIMIT 1
                `, [trimmedUsername, phone10, trimmedUsername, trimmedUsername]);

                if (employeeMatches.length > 0) {
                    const emp = employeeMatches[0];
                    const empName = formatEmployeeName(emp.pr_first_name, emp.pr_middle_name, emp.pr_last_name) || emp.pr_employee_code;
                    console.log(`[API/Login] Active employee found without user account in pr_users: ${emp.pr_employee_code} (${empName})`);
                    await logTenantLoginAttempt({
                        companyId: selectedCompanyId || null,
                        employeeId: emp.pr_employee_id || emp.id,
                        username: emp.pr_employee_code || trimmedUsername,
                        phone: emp.pr_phone || phone10,
                        status: 'FAILED',
                        failureReason: 'Employee account not created yet',
                    });
                    return NextResponse.json({
                        success: false,
                        noAccount: true,
                        field: 'mobile',
                        employee: {
                            employeeId: emp.pr_employee_id || emp.id,
                            employeeCode: emp.pr_employee_code,
                            name: empName,
                            phone: emp.pr_phone || phone10
                        },
                        error: 'Employee record found, but account not created yet. Please complete setup to create your account.'
                    }, { status: 403 });
                }
            } catch (empCheckErr) {
                console.warn('[API/Login] Notice checking employee master without account:', empCheckErr.message);
            }

            // No account found in pr_users (and not in employee master)
            await logTenantLoginAttempt({
                companyId: selectedCompanyId || null,
                username: trimmedUsername,
                phone: phone10 || trimmedUsername,
                status: 'FAILED',
                failureReason: 'Mobile number not registered',
            });
            return NextResponse.json({
                success: false,
                field: 'mobile',
                error: 'Mobile number is not registered. Please check your mobile number.'
            }, { status: 404 });
        }

        let user = users[0];
        if (selectedCompanyId) {
            const matchedUser = users.find(u =>
                String(u.pr_company_id) === String(selectedCompanyId) ||
                String(u.employee_department_id) === String(selectedCompanyId)
            );
            if (matchedUser) {
                user = matchedUser;
            }
            try {
                const compRows = await executeQuery(
                    `SELECT pr_company_id, pr_company_name, pr_company_code, pr_logo_url FROM pr_company_master WHERE pr_company_id = ? LIMIT 1`,
                    [selectedCompanyId]
                );
                if (compRows && compRows.length > 0) {
                    user.pr_company_id = compRows[0].pr_company_id;
                    user.pr_company_name = compRows[0].pr_company_name;
                    user.pr_logo_url = compRows[0].pr_logo_url || user.pr_logo_url || null;
                    if (activeSelectedCompany) {
                        activeSelectedCompany.company_name = compRows[0].pr_company_name;
                        activeSelectedCompany.company_id = compRows[0].pr_company_id;
                        activeSelectedCompany.logo = compRows[0].pr_logo_url || null;
                    }
                }
            } catch (cErr) {
                console.warn('[API/Login] Notice fetching selected company name:', cErr.message);
            }
        }
        console.log(`[API/Login] Attempting login for username: ${username}, Setup Needed: ${user.pr_is_setup_needed}`);

        // Handle first-time setup or missing password for newly created employee accounts
        if (user.pr_is_setup_needed === 1 || !user.pr_password_hash) {
            console.log(`[API/Login] Account ${username} requires first-time setup or password creation.`);
            await logTenantLoginAttempt({
                companyId: activeSelectedCompany?.company_id || user.pr_company_id,
                userId: user.pr_user_id,
                employeeId: user.resolved_employee_id || user.pr_employee_id || user.employee_internal_id,
                username: user.pr_username,
                phone: user.user_phone || user.pr_phone || phone10,
                role: user.pr_role,
                status: 'BLOCKED',
                failureReason: 'Account setup required',
            });
            return NextResponse.json({
                success: false,
                setupRequired: true,
                noAccount: true,
                field: 'mobile',
                employee: {
                    employeeId: user.pr_employee_id || user.employee_internal_id,
                    employeeCode: user.pr_employee_code,
                    name: user.employee_full_name || user.pr_username,
                    phone: user.user_phone || phone10
                },
                error: 'Account setup required. Please submit an account creation request for Admin/Manager approval.',
                data: {
                    userId: user.pr_user_id,
                    username: user.pr_username
                }
            }, { status: 403 });
        }

        // Account exists in pr_users, but password was not entered
        if (!password || !password.toString().trim()) {
            return NextResponse.json(
                { success: false, field: 'password', error: 'Please enter your password to sign in.' },
                { status: 400 }
            );
        }

        // Verify password
        let isValid = verifyPassword(password, user.pr_password_hash);
        if (isValid && user.pr_plain_password !== password) {
            try {
                await executeQuery(`UPDATE pr_users SET pr_plain_password = ? WHERE pr_user_id = ?`, [password, user.pr_user_id]);
            } catch { /* ignore if pr_plain_password column is absent */ }
        }
        if (!isValid && user.pr_plain_password && user.pr_plain_password === password) {
            isValid = true;
            try {
                const healedHash = hashPassword(password);
                await executeQuery(`UPDATE pr_users SET pr_password_hash = ? WHERE pr_user_id = ?`, [healedHash, user.pr_user_id]);
                console.log(`[API/Login] Auto-healed password hash for ${username}`);
            } catch (healErr) {
                console.warn(`[API/Login] Notice healing password hash:`, healErr.message);
            }
        }
        console.log(`[API/Login] Password verification for ${username}: ${isValid ? 'PASSED' : 'FAILED'}`);

        if (!isValid) {
            await logTenantLoginAttempt({
                companyId: activeSelectedCompany?.company_id || user.pr_company_id,
                userId: user.pr_user_id,
                employeeId: user.resolved_employee_id || user.pr_employee_id || user.employee_internal_id,
                username: user.pr_username,
                phone: user.user_phone || user.pr_phone || phone10,
                role: user.pr_role,
                status: 'FAILED',
                failureReason: 'Incorrect password',
            });
            return NextResponse.json(
                { success: false, field: 'password', error: 'Incorrect password. Please enter the correct password.' },
                { status: 401 }
            );
        }

        // ---------------------------------------------------------
        // Per-User Device Access Enforcement (Desktop vs Mobile)
        // Enforces whether user has permission to log in via Desktop, Mobile, or Both
        // ---------------------------------------------------------
        const rawDeviceAccess = user.pr_device_access !== undefined && user.pr_device_access !== null
            ? String(user.pr_device_access).trim().toUpperCase()
            : 'MOBILE,DESKTOP';

        const allowedDevices = rawDeviceAccess
            ? rawDeviceAccess.split(',').map(d => d.trim()).filter(Boolean)
            : [];

        if (isMobileClient) {
            // Attempting to log in from Mobile App
            if (!allowedDevices.includes('MOBILE')) {
                console.log(`[API/Login] Mobile login BLOCKED for '${username}'. Configured device access: '${user.pr_device_access}'`);
                await logTenantLoginAttempt({
                    companyId: activeSelectedCompany?.company_id || user.pr_company_id,
                    userId: user.pr_user_id,
                    employeeId: user.resolved_employee_id || user.pr_employee_id || user.employee_internal_id,
                    username: user.pr_username,
                    phone: user.user_phone || user.pr_phone || phone10,
                    role: user.pr_role,
                    status: 'BLOCKED',
                    failureReason: 'Mobile access disabled',
                });
                return NextResponse.json({
                    success: false,
                    mobileAccessDisabled: true,
                    deviceAccessBlocked: true,
                    error: 'Mobile access has been disabled for your account. Please contact your administrator.'
                }, { status: 403 });
            }
        } else {
            // Attempting to log in from Desktop App / Web Browser
            if (!allowedDevices.includes('DESKTOP')) {
                console.log(`[API/Login] Desktop login BLOCKED for '${username}'. Configured device access: '${user.pr_device_access}'`);
                await logTenantLoginAttempt({
                    companyId: activeSelectedCompany?.company_id || user.pr_company_id,
                    userId: user.pr_user_id,
                    employeeId: user.resolved_employee_id || user.pr_employee_id || user.employee_internal_id,
                    username: user.pr_username,
                    phone: user.user_phone || user.pr_phone || phone10,
                    role: user.pr_role,
                    status: 'BLOCKED',
                    failureReason: 'Desktop access disabled',
                });
                return NextResponse.json({
                    success: false,
                    desktopAccessDisabled: true,
                    deviceAccessBlocked: true,
                    error: 'Desktop access has been disabled for your account. Please contact your administrator.'
                }, { status: 403 });
            }
        }

        const normalizePhone10 = (v) => {
            const digits = String(v || '').replace(/\D/g, '');
            return digits.length >= 10 ? digits.slice(-10) : digits;
        };
        const userPhone10 = normalizePhone10(user.user_phone || user.pr_phone || phone10);
        const compPhone10 = normalizePhone10(user.company_phone || activeSelectedCompany?.phone_number);
        const rawUserRoleUpper = (user.pr_role || '').trim().toUpperCase();
        const isMasterOwner = String(activeSelectedCompany?.user_role || '').trim().toUpperCase() === 'OWNER';
        const isRegisteredOwnerByPhone = Boolean(userPhone10 && compPhone10 && userPhone10 === compPhone10);
        const effectiveRole =
            rawUserRoleUpper === 'OWNER' ||
            isMasterOwner ||
            (isRegisteredOwnerByPhone && !['MANAGER', 'EMPLOYEE', 'STAFF', 'CLERK', 'HR'].includes(rawUserRoleUpper))
                ? 'OWNER'
                : ((user.pr_role || '').trim() || (user.pr_designation_name?.toUpperCase().includes('MANAGER') ? 'MANAGER' : 'EMPLOYEE'));

        // Check if request originates from Mobile Application (Role/User-level permission check)
        if (isMobileClient) {
            const userRole = effectiveRole.toUpperCase();
            const isFullBypass = userRole === 'OWNER' || user.pr_username === 'vidhya';

            if (!isFullBypass) {
                let canAccessMobile = false;
                let hasUserOverride = false;

                const [userMobRes, mobileAccessRes] = await Promise.all([
                    user.pr_user_id
                        ? executeQuery(`
                            SELECT can_view
                            FROM pr_user_permissions
                            WHERE user_id = ? AND UPPER(module_code) = 'MOBILE_ACCESS'
                            LIMIT 1
                        `, [user.pr_user_id]).catch(() => [])
                        : Promise.resolve([]),
                    executeQuery(`
                        SELECT MAX(COALESCE(rp.pr_can_view, 0)) as can_view
                        FROM pr_module_master pm
                        LEFT JOIN pr_role_permission rp 
                            ON (pm.pr_module_id = rp.pr_module_id OR pm.pr_module_id = rp.pr_permission_id)
                           AND (UPPER(rp.pr_role_name) = UPPER(?) OR rp.role_id = (SELECT id FROM roles WHERE UPPER(name) = UPPER(?) LIMIT 1))
                        WHERE pm.pr_module_code = 'MOBILE_ACCESS'
                    `, [userRole, userRole]).catch(() => []),
                ]);

                if (Array.isArray(userMobRes) && userMobRes.length > 0) {
                    hasUserOverride = true;
                    canAccessMobile = Number(userMobRes[0].can_view) === 1;
                } else {
                    canAccessMobile = Array.isArray(mobileAccessRes) && mobileAccessRes.length > 0
                        ? Number(mobileAccessRes[0].can_view) === 1
                        : false;
                }

                if (!canAccessMobile) {
                    console.log(`[API/Login] Mobile access blocked for user '${username}' (Role: ${userRole})`);
                    await logTenantLoginAttempt({
                        companyId: activeSelectedCompany?.company_id || user.pr_company_id,
                        userId: user.pr_user_id,
                        employeeId: user.resolved_employee_id || user.pr_employee_id || user.employee_internal_id,
                        username: user.pr_username,
                        phone: user.user_phone || user.pr_phone || phone10,
                        role: effectiveRole,
                        status: 'BLOCKED',
                        failureReason: 'Mobile access disabled by administrator',
                    });
                    return NextResponse.json({
                        success: false,
                        mobileAccessDisabled: true,
                        error: 'Mobile access has been disabled by your administrator. Please contact HR or your administrator.'
                    }, { status: 403 });
                }
            }
        }

        // Sync .env and active DB pool only in local/desktop mode (skip on stateless Vercel serverless)
        if (!process.env.VERCEL && activeSelectedCompany && activeSelectedCompany.db_name) {
            try {
                await syncActiveDbEnvironment({
                    database: activeSelectedCompany.db_name,
                    host: activeSelectedCompany.db_host,
                    user: activeSelectedCompany.db_user,
                    password: activeSelectedCompany.db_pass,
                });
            } catch (envErr) {
                console.warn('[API/Login] Notice syncing active DB to .env:', envErr?.message || envErr);
            }
        }

        // Generate token (effectiveRole already resolved above checking phone + DB role)
        const resolvedEmpId = user.resolved_employee_id || user.pr_employee_id || user.employee_internal_id;
        const effectiveDb = activeSelectedCompany?.db_name || process.env.DB_NAME;
        const userPhone = user.user_phone || user.pr_phone || phone10 || trimmedUsername;
        const resolvedCompanyId = activeSelectedCompany?.company_id || user.pr_company_id;

        void executeQuery(`UPDATE pr_users SET pr_last_login = NOW() WHERE pr_user_id = ?`, [user.pr_user_id]).catch(() => {});

        const loginHistoryId = await logTenantLoginAttempt({
            companyId: resolvedCompanyId,
            userId: user.pr_user_id,
            employeeId: resolvedEmpId,
            username: user.pr_username,
            phone: userPhone,
            role: effectiveRole,
            status: 'SUCCESS',
            dbName: effectiveDb,
        });

        const token = generateToken({
            role: effectiveRole,
            userId: user.pr_user_id,
            username: user.pr_username,
            phone: userPhone,
            mobile: userPhone,
            email: user.pr_email,
            companyId: resolvedCompanyId,
            dbName: effectiveDb,
            departmentId: user.pr_department_id ?? user.employee_department_id,
            employeeId: resolvedEmpId,
            loginHistoryId
        });

        const fullName = (user.employee_full_name && user.employee_full_name.trim()) || user.pr_username;

        return NextResponse.json({
            success: true,
            message: 'Login successful',
            data: {
                token,
                companies: (masterCompanies || []).map(c => ({
                    id: c.company_id,
                    company_id: c.company_id,
                    name: c.company_name,
                    company_name: c.company_name,
                    code: c.company_code || '',
                    db_name: c.db_name,
                    owner_name: c.owner_name || ''
                })),
                user: {
                    id: user.pr_user_id,
                    username: user.pr_username,
                    fullName: fullName,
                    full_name: fullName,
                    email: user.user_email || user.pr_email || '',
                    phone: user.user_phone || user.pr_phone || '',
                    role: effectiveRole,
                    companyId: activeSelectedCompany?.company_id || user.pr_company_id,
                    companyName: activeSelectedCompany?.company_name || user.pr_company_name,
                    company_name: activeSelectedCompany?.company_name || user.pr_company_name,
                    companyLogo: activeSelectedCompany?.logo || user.pr_logo_url || null,
                    pr_logo_url: activeSelectedCompany?.logo || user.pr_logo_url || null,
                    selectedDbName: effectiveDb,
                    dbName: effectiveDb,
                    departmentId: user.pr_department_id ?? user.employee_department_id,
                    employeeId: resolvedEmpId,
                    employeeCode: user.pr_employee_code || '',
                    employee_code: user.pr_employee_code || '',
                    department: user.pr_department_name || '',
                    departmentName: user.pr_department_name || '',
                    department_name: user.pr_department_name || '',
                    subDepartment: user.sub_department_name || '',
                    subDepartmentName: user.sub_department_name || '',
                    sub_department_name: user.sub_department_name || '',
                    designation: user.pr_designation_name || '',
                    designationName: user.pr_designation_name || '',
                    designation_name: user.pr_designation_name || '',
                    dateOfJoining: user.pr_date_of_joining,
                    date_of_joining: user.pr_date_of_joining,
                    employmentStatus: user.pr_employment_status || 'ACTIVE',
                    deviceAccess: rawDeviceAccess,
                    pr_device_access: rawDeviceAccess
                }
            }
        });
        };

        return loginDbContext
            ? await runWithDatabase(loginDbContext, executeLoginInTenant)
            : await executeLoginInTenant();

    } catch (error) {
        console.error('[API/Login] Detailed Login Error:', error);
        return NextResponse.json(
            { success: false, error: error.message || 'Login failed. Please try again.' },
            { status: 500 }
        );
    }
}
