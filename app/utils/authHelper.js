/**
 * Client-side Authentication Helper
 * Handles token storage and API calls with authentication
 */

const TOKEN_KEY = 'auth_token';
const USER_KEY = 'auth_user';

/**
 * Store authentication token and user info
 * @param {string} token - JWT token
 * @param {Object} user - User object
 */
export function setAuth(token, user) {
    if (typeof window !== 'undefined') {
        const keysToRemove = [
            'sidebar-company-info',
            'cached_permissions_user',
            'setup_user_id',
            'setup_username',
            'setup_db_name',
            'user',
            'currentUser'
        ];
        keysToRemove.forEach(key => localStorage.removeItem(key));
        const today = new Date().toISOString().slice(0, 10);
        localStorage.setItem('auth_date', today);
        localStorage.setItem(TOKEN_KEY, token);
        localStorage.setItem(USER_KEY, JSON.stringify(user));

        if (user && (user.companyId || user.companyName || user.selectedDbName || user.dbName)) {
            const compId = Number(user.companyId || 1);
            const compName = user.companyName || user.company_name || '';
            const dbName = user.selectedDbName || user.dbName || '';
            const compLogo = user.companyLogo || user.logo || user.pr_logo_url || '';
            const compPayload = {
                id: compId,
                name: compName,
                code: user.companyCode || user.employeeCode || '',
                db_name: dbName,
                ...(compLogo ? { pr_logo_url: compLogo } : {})
            };
            localStorage.setItem('selectedBusiness', JSON.stringify(compPayload));
            localStorage.setItem('selectedCompanyId', String(compId));
            localStorage.setItem('businessName', compName);
            if (dbName) localStorage.setItem('selectedDbName', dbName);
            if (compLogo) localStorage.setItem('company_logo', compLogo);
        }

        window.dispatchEvent(new CustomEvent('auth-change'));
    }
}

/**
 * Get stored authentication token
 * @returns {string|null} Token or null if not found
 */
export function getToken() {
    if (typeof window !== 'undefined') {
        const storedDate = localStorage.getItem('auth_date');
        const today = new Date().toISOString().slice(0, 10);
        if (storedDate && storedDate !== today) {
            clearAuth();
            return null;
        }
        return localStorage.getItem(TOKEN_KEY);
    }
    return null;
}

/**
 * Get stored user info
 * @returns {Object|null} User object or null if not found
 */
export function getUser() {
    if (typeof window !== 'undefined') {
        const userStr = localStorage.getItem(USER_KEY);
        return userStr ? JSON.parse(userStr) : null;
    }
    return null;
}

/**
 * Get stored user role
 * @returns {string} User role or empty string if not found
 */
export function getUserRole() {
    if (typeof window === 'undefined') return '';
    try {
        const user = getUser();
        if (user && (user.role || user.pr_role || user.role_name || user.user_role)) {
            const role = user.role || user.pr_role || user.role_name || user.user_role;
            if (typeof role === 'string' && role.trim()) return role.trim();
        }
        const cached = localStorage.getItem('cached_permissions_user');
        if (cached) {
            const parsed = JSON.parse(cached);
            if (parsed && (parsed.role || parsed.pr_role || parsed.role_name)) {
                const role = parsed.role || parsed.pr_role || parsed.role_name;
                if (typeof role === 'string' && role.trim()) return role.trim();
            }
        }
        const token = getToken();
        if (token && token.includes('.')) {
            const parts = token.split('.');
            if (parts.length >= 2) {
                const base64Url = parts[1];
                const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
                const jsonPayload = decodeURIComponent(
                    atob(base64)
                        .split('')
                        .map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
                        .join('')
                );
                const payload = JSON.parse(jsonPayload);
                if (payload && payload.role && typeof payload.role === 'string') {
                    return payload.role.trim();
                }
            }
        }
    } catch (e) {
        // ignore
    }
    return '';
}

/**
 * Clear authentication data and all cached company & session items
 */
export function clearAuth() {
    if (typeof window !== 'undefined') {
        const keysToRemove = [
            TOKEN_KEY,
            USER_KEY,
            'auth_date',
            'sidebar-company-info',
            'selectedBusiness',
            'selectedBusinessName',
            'businessName',
            'selectedCompanyId',
            'selectedDbName',
            'companyOwnerName',
            'availableCompanies',
            'cached_permissions_user',
            'setup_user_id',
            'setup_username',
            'setup_db_name',
            'user',
            'currentUser'
        ];
        keysToRemove.forEach(key => localStorage.removeItem(key));
        window.dispatchEvent(new CustomEvent('auth-change'));
    }
}

/**
 * Check if user is authenticated
 * @returns {boolean} True if authenticated
 */
export function isAuthenticated() {
    return !!getToken();
}

/**
 * Check if user is owner
 * @returns {boolean} True if user is owner
 */
export function isOwner() {
    const user = getUser();
    return user && user.role && user.role.toLowerCase() === 'owner';
}

/**
 * Check if user is admin
 * @returns {boolean} True if user is admin
 */
export function isAdmin() {
    const user = getUser();
    return user && user.role && user.role.toLowerCase() === 'admin';
}

/**
 * Check if user can manage users (Owner or Admin)
 * @returns {boolean} True if user is owner or admin
 */
export function canManageUsers(user = getUser()) {
    if (!user || !user.role) return false;
    const role = user.role.toLowerCase();
    return role === 'owner' || role === 'admin' || role === 'master';
}

/**
 * Make authenticated API call (includes X-Business-Id when selected business is in localStorage)
 * @param {string} url - API endpoint
 * @param {Object} options - Fetch options
 * @returns {Promise<Response>} Fetch response
 */
export async function authenticatedFetch(url, options = {}) {
    const token = getToken();

    const headers = {
        ...options.headers,
    };

    // ONLY default to application/json if it's NOT a FormData body
    if (!(options.body instanceof FormData) && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
    }

    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    }

    // Send selected business so business-scoped APIs (sales, ledgers, etc.) use correct database
    if (typeof window !== 'undefined' && window.localStorage) {
        try {
            const saved = window.localStorage.getItem('selectedBusiness');
            if (saved) {
                const business = JSON.parse(saved);
                if (business && business.id) {
                    headers['X-Business-Id'] = business.id.toString();
                    headers['x-company-id'] = business.id.toString();
                }
                if (business && (business.db_name || business.selectedDbName)) {
                    headers['x-database-name'] = business.db_name || business.selectedDbName;
                }
            }
            const savedDbName = window.localStorage.getItem('selectedDbName');
            if (savedDbName && !headers['x-database-name']) {
                headers['x-database-name'] = savedDbName;
            }
            const user = getUser();
            if (user && (user.selectedDbName || user.dbName) && !headers['x-database-name']) {
                headers['x-database-name'] = user.selectedDbName || user.dbName;
            }
        } catch (e) { /* ignore */ }
    }

    try {
        return await fetch(url, {
            ...options,
            headers,
        });
    } catch (error) {
        console.warn(`[authenticatedFetch] Request failed for ${url}:`, error?.message || error);
        return new Response(JSON.stringify({ success: false, error: 'Network request failed or server unreachable' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
        });
    }
}
