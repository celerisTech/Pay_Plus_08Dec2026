/**
 * Frontend Permission Helper
 * Check permissions for current user
 */

/**
 * Check if user has permission for a specific module and action
 * @param {Object} user - Current user object (from authHelper.getUser())
 * @param {string} module - Module ID (e.g., 'item_master', 'purchase')
 * @param {string} action - Action ('view', 'create', 'edit', 'delete')
/**
 * Frontend Permission Helper
 * Check permissions for current user
 */

/**
 * Check if user has permission for a specific module and action
 * @param {Object} user - Current user object (from authHelper.getUser())
 * @param {string} module - Module ID (e.g., 'item_master', 'purchase')
 * @param {string} action - Action ('view', 'create', 'edit', 'delete')
 * @returns {boolean} True if user has permission
 */
import { getDefaultsForRole } from './roleDefaults';

export function hasPermission(user, module, action = 'view') {
    if (!user) return false;

    // Only Owner bypasses everything
    if (user.role?.toLowerCase() === 'owner') {
        return true;
    }

    // If explicit permissions are present, use them
    if (user.permissions) {
        // Allow wildcard/all indicator
        if (user.permissions === '*' || user.permissions === 'all') {
            return true;
        }

        try {
            const permissions = typeof user.permissions === 'string'
                ? JSON.parse(user.permissions)
                : user.permissions;

            return permissions?.[module]?.[action] === true;
        } catch (err) {
            console.error('Error parsing permissions:', err);
            // fallthrough to role defaults
        }
    }

    // Fallback to role defaults (no hardcoding across components)
    const defaults = getDefaultsForRole(user.role);
    return defaults?.[module]?.[action] === true;
}

/**
 * Check if user can view a module
 * @param {Object} user - Current user object
 * @param {string} module - Module ID
 * @returns {boolean} True if user can view
 */
export function canViewModule(user, module) {
    return hasPermission(user, module, 'view');
}

/**
 * Check if user can create in a module
 * @param {Object} user - Current user object
 * @param {string} module - Module ID
 * @returns {boolean} True if user can create
 */
export function canCreateModule(user, module) {
    return hasPermission(user, module, 'create');
}

/**
 * Check if user can edit in a module
 * @param {Object} user - Current user object
 * @param {string} module - Module ID
 * @returns {boolean} True if user can edit
 */
export function canEditModule(user, module) {
    return hasPermission(user, module, 'edit');
}

/**
 * Check if user can delete in a module
 * @param {Object} user - Current user object
 * @param {string} module - Module ID
 * @returns {boolean} True if user can delete
 */
export function canDeleteModule(user, module) {
    return hasPermission(user, module, 'delete');
}

/**
 * Map gateway menu IDs to module IDs for permission checking
 */
export const MODULE_MAPPING = {
    'create': 'item_master', // Create Masters uses multiple but defaults to item_master
    'vouchers': 'vouchers',
    'purchase': 'purchase',
    'purchase-order': 'purchase_order',
    'sales': 'sales',
    'daybook': 'daybook', // Day Book doesn't have direct permission, allow if user can view ledger
    'stock': 'stock',
    'category': 'category_master',
    'company': 'company',
    'configure': 'configure',
    'users': 'users',
    'Billing': 'Billing',
    'reports': 'reports',
    'settings': 'settings',
    'roles': 'users',
    'reconciliation': 'bank_reconciliation',
    'backup': 'backup_restore',
    'ledger': 'ledger_master',
    'ledgers': 'ledger_master',
    'item': 'item_master',
    'items': 'item_master',
    'unit': 'unit_master',
    'switch-company': 'company', // Can always access
    'configure-values': 'configure' // Settings values
};

/**
 * Check if user can access a gateway menu item
 * @param {Object} user - Current user object
 * @param {string} menuId - Menu item ID from gatewayMenu
 * @returns {boolean} True if user can access
 */
export function canAccessMenu(user, menuId) {
    // Always allow certain menus
    const alwaysAllowed = ['switch-company', 'settings', 'gateway', 'dashboard'];
    if (alwaysAllowed.includes(menuId)) {
        return true;
    }

    const module = MODULE_MAPPING[menuId];
    if (!module) {
        console.warn(`Unknown menuId mapping for "${menuId}" — denying access by default.`);
        return false; // Deny unknown/unaligned menu IDs by default
    }

    // Special handling for 'create' menu: allow if user can view ANY master
    if (menuId === 'create') {
        const masters = [
            'ledger_master', 'item_master', 'unit_master', 'category_master',
            'sub_category_master', 'godown_master', 'bank_accounts',
            'payment_methods', 'tax_rates', 'discounts_fees', 'salespeople',
            'invoice_templates'
        ];
        return masters.some(m => canViewModule(user, m));
    }

    return canViewModule(user, module);
}
