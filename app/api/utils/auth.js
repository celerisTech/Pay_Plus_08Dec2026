import crypto from 'crypto';
import { executeQuery } from './db';
import { enterDatabaseContext, getActiveTenantDatabase } from '@/lib/db';

function getJwtSecret() {
    const secret = process.env.JWT_SECRET?.trim();
    if (!secret) {
        throw new Error('JWT_SECRET environment variable is not configured on the server.');
    }
    return secret;
}

/**
 * Generate a simple signed token
 */
export function generateToken(payload) {
    const secretKey = getJwtSecret();
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64');
    const now = new Date();
    // 30 days validity for mobile/desktop persistent sessions
    const expiry = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    const body = Buffer.from(JSON.stringify({
        ...payload,
        dbName: payload.dbName || payload.selectedDbName || undefined,
        iat: Math.floor(now.getTime() / 1000),
        exp: Math.floor(expiry.getTime() / 1000)
    })).toString('base64');

    const signature = crypto
        .createHmac('sha256', secretKey)
        .update(`${header}.${body}`)
        .digest('base64');

    return `${header}.${body}.${signature}`;
}

function normalizeSig(s) {
    if (!s) return '';
    return s.replace(/-/g, '+').replace(/_/g, '/').replace(/=/g, '');
}

export function verifyToken(token) {
    try {
        if (!token || typeof token !== 'string') return null;
        token = token.replace(/^["']|["']$/g, '').trim();
        const parts = token.split('.');
        if (parts.length !== 3) {
            return null;
        }

        const [header, body, signature] = parts;
        const normalizedInputSig = normalizeSig(signature);

        const candidateSecrets = Array.from(new Set([
            process.env.JWT_SECRET?.trim()
        ])).filter(Boolean);

        let isValid = false;
        for (const secret of candidateSecrets) {
            const sigB64 = crypto
                .createHmac('sha256', secret)
                .update(`${header}.${body}`)
                .digest('base64');
            const sigB64Url = crypto
                .createHmac('sha256', secret)
                .update(`${header}.${body}`)
                .digest('base64url');

            if (normalizeSig(sigB64) === normalizedInputSig || normalizeSig(sigB64Url) === normalizedInputSig) {
                isValid = true;
                break;
            }
        }

        // Decode payload supporting base64url and standard base64
        let payload;
        try {
            payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        } catch {
            const bodyClean = body.replace(/-/g, '+').replace(/_/g, '/');
            payload = JSON.parse(Buffer.from(bodyClean, 'base64').toString('utf8'));
        }

        if (!isValid) return null;

        // 30 days validity/grace window for active client sessions
        const isExpired = payload.exp && (payload.exp < Math.floor(Date.now() / 1000) - (30 * 24 * 60 * 60));
        if (isExpired) {
            console.warn('[Auth] Token expired for user:', payload.username || payload.userId);
            return null;
        }

        return payload;
    } catch (e) {
        console.error('[Auth] Token verification error:', e);
        return null;
    }
}

export function verifyAuth(request) {
    try {
        let token = null;

        // 1. Authorization header (case-insensitive Bearer check)
        const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
        if (authHeader) {
            const cleanHeader = authHeader.trim();
            if (/^bearer\s+/i.test(cleanHeader)) {
                token = cleanHeader.replace(/^bearer\s+/i, '').trim();
            } else {
                token = cleanHeader;
            }
        }

        // 2. Cookie header
        if (!token && request.cookies && typeof request.cookies.get === 'function') {
            token = request.cookies.get('token')?.value;
        }

        if (!token && request.headers.get('cookie')) {
            const cookieStr = request.headers.get('cookie');
            const match = cookieStr.match(/token=([^;]+)/);
            if (match) token = match[1];
        }

        // 3. Query string token
        if (!token && request.url) {
            try {
                const { searchParams } = new URL(request.url);
                token = searchParams.get('token');
            } catch {}
        }

        if (token) {
            token = token.replace(/^["']|["']$/g, '').trim();
            const payload = verifyToken(token);
            if (payload) {
                const headerDbName = request.headers.get('x-database-name');
                const reqCompanyId = request.headers.get('x-company-id') || request.headers.get('x-business-id');
                const effectiveDbName = headerDbName || payload.dbName || payload.selectedDbName;
                if (effectiveDbName) {
                    try {
                        enterDatabaseContext(effectiveDbName);
                    } catch {}
                }
                return {
                    authenticated: true,
                    user: {
                        ...payload,
                        dbName: effectiveDbName,
                        companyId: reqCompanyId ? parseInt(reqCompanyId) : payload.companyId
                    }
                };
            }
        }

        return { authenticated: false, error: 'No valid authentication token provided' };
    } catch (e) {
        return { authenticated: false, error: 'Authentication verification failed' };
    }
}

// Short-lived per-process caches: avoid 1–2 remote DB round trips per request.
// Cleared by role/permission/user mutation routes via clearPermissionCache(); TTL bounds staleness otherwise.
const PERMISSION_CACHE_TTL_MS = 30 * 1000;
const permissionCache = globalThis._permissionCache ??= { users: new Map(), perms: new Map() };

function getCached(map, key) {
    const hit = map.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
        map.delete(key);
        return undefined;
    }
    return hit.value;
}

function setCached(map, key, value) {
    map.set(key, { value, expires: Date.now() + PERMISSION_CACHE_TTL_MS });
}

export function clearPermissionCache() {
    permissionCache.users.clear();
    permissionCache.perms.clear();
}

/**
 * Backend permission gate
 */
export async function checkPermission(userIdOrUser, moduleName, action) {
    try {
        let user = typeof userIdOrUser === 'object' && userIdOrUser !== null ? userIdOrUser : null;
        let userId = user ? (user.userId || user.id || user.pr_user_id) : userIdOrUser;

        const roleUpper = (user?.role || user?.pr_role || '').toUpperCase();

        // Owner Bypass
        if (roleUpper === 'OWNER') {
            return true;
        }

        // Always resolve the latest role from DB when userId is present so role changes take effect immediately
        const activeDbKey = user?.dbName || getActiveTenantDatabase() || process.env.DB_NAME || '';
        let dbUserRole = roleUpper;
        if (userId) {
            const userKey = `${activeDbKey}:${userId}`;
            let dbUser = getCached(permissionCache.users, userKey);
            if (dbUser === undefined) {
                [dbUser] = await executeQuery('SELECT pr_username, pr_role FROM pr_users WHERE pr_user_id = ?', [userId]);
                setCached(permissionCache.users, userKey, dbUser || null);
            }
            if (dbUser && dbUser.pr_role) {
                dbUserRole = dbUser.pr_role.trim().toUpperCase();
                if (dbUserRole === 'OWNER') {
                    return true;
                }
            }
        }

        const normalizedAction = action === 'read' ? 'view' : action;
        const actionColumn = `pr_can_${normalizedAction}`;
        const userActionCol = `can_${normalizedAction}`;
        let modCode = (moduleName || '').trim().toUpperCase();

        if (modCode === 'INCENTIVE') modCode = 'CALCULATE_PAYROLL';
        else if (modCode === 'OT_RULES' || modCode === 'ADD_EMPLOYEE') modCode = 'EMPLOYEE';
        else if (modCode === 'ITD') modCode = 'PAYROLL';
        else if (modCode === 'OT_MANAGEMENT') modCode = 'OVERTIME_HOURS';
        else if (modCode === 'USER' || modCode === 'USER_MANAGEMENT') modCode = 'USERS';
        else if (modCode === 'HOLIDAY') modCode = 'LEAVE_ALLOCATION';
        else if (modCode === 'SETTINGS') modCode = 'RULES';

        const modCandidates = modCode === 'ATTENDANCE'
            ? ['ATTENDANCE', 'MANUAL_ATTENDANCE', 'ATTENDANCE_RECORDS']
            : modCode === 'USERS'
                ? ['USERS', 'USER', 'USER_MANAGEMENT']
                : modCode === 'LEAVE_ALLOCATION'
                    ? ['LEAVE_ALLOCATION', 'HOLIDAY']
                    : [modCode];
        const placeholders = modCandidates.map(() => '?').join(', ');

        // 1. Check custom user-level permissions first if userId is available
        if (userId) {
            const userPermKey = `${activeDbKey}:user:${userId}:${modCandidates.join('|')}:${userActionCol}`;
            let userPermVal = getCached(permissionCache.perms, userPermKey);
            if (userPermVal === undefined) {
                try {
                    const uRows = await executeQuery(`
                        SELECT MAX(${userActionCol}) as allowed, COUNT(*) as cnt
                        FROM pr_user_permissions
                        WHERE user_id = ? AND UPPER(module_code) IN (${placeholders})
                    `, [userId, ...modCandidates]);
                    userPermVal = uRows && uRows[0] && Number(uRows[0].cnt) > 0
                        ? (Number(uRows[0].allowed) === 1 ? 1 : 0)
                        : null;
                    setCached(permissionCache.perms, userPermKey, userPermVal);
                } catch (_) {
                    userPermVal = null;
                }
            }
            if (userPermVal !== null) {
                return userPermVal === 1;
            }
        }

        const effectiveRole = dbUserRole || 'EMPLOYEE';
        const permKey = userId
            ? `${activeDbKey}:roles:${userId}:${effectiveRole}:${modCandidates.join('|')}:${actionColumn}`
            : `${activeDbKey}:${effectiveRole}:${modCandidates.join('|')}:${actionColumn}`;
        let results = getCached(permissionCache.perms, permKey);

        // Query permissions from pr_role_permission and pr_module_master (cache miss only)
        if (results === undefined) {
            if (userId) {
                results = await executeQuery(`
                    SELECT MAX(rp.${actionColumn}) as allowed
                    FROM pr_module_master pm
                    LEFT JOIN pr_role_permission rp
                        ON (pm.pr_module_id = rp.pr_module_id OR pm.pr_module_id = rp.pr_permission_id)
                       AND (
                           UPPER(rp.pr_role_name) = UPPER(?)
                           OR rp.role_id = (SELECT id FROM roles WHERE UPPER(name) = UPPER(?) LIMIT 1)
                           OR rp.role_id IN (SELECT ur.role_id FROM user_roles ur WHERE ur.user_id = ?)
                           OR UPPER(rp.pr_role_name) IN (
                               SELECT UPPER(r.name) FROM user_roles ur JOIN roles r ON ur.role_id = r.id WHERE ur.user_id = ?
                           )
                       )
                    WHERE UPPER(pm.pr_module_code) IN (${placeholders})
                `, [effectiveRole, effectiveRole, userId, userId, ...modCandidates]);
            } else {
                results = await executeQuery(`
                    SELECT MAX(rp.${actionColumn}) as allowed
                    FROM pr_module_master pm
                    LEFT JOIN pr_role_permission rp
                        ON (pm.pr_module_id = rp.pr_module_id OR pm.pr_module_id = rp.pr_permission_id)
                       AND (UPPER(rp.pr_role_name) = UPPER(?) OR rp.role_id = (SELECT id FROM roles WHERE UPPER(name) = UPPER(?) LIMIT 1))
                    WHERE UPPER(pm.pr_module_code) IN (${placeholders})
                `, [effectiveRole, effectiveRole, ...modCandidates]);
            }
            setCached(permissionCache.perms, permKey, results);
        }

        if (results && results[0] && results[0].allowed !== null && results[0].allowed !== undefined) {
            return Number(results[0].allowed) === 1;
        }

        return false;
    } catch (error) {
        console.error('[Auth/Permission] DB check error:', error);
        return false;
    }
}
