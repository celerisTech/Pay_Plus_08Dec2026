/**
 * Role-based default permissions for modules and actions.
 * Centralized so UI and permission checks use the same defaults.
 */
const MODULES = [
    'ledger_master',
    'item_master',
    'unit_master',
    'category_master',
    'sub_category_master',
    'godown_master',
    'vouchers',
    'purchase',
    'purchase_order',
    'sales',
    'sales_return',
    'quotation',
    'daybook',
    'stock',
    'stock_adjustments',
    'company',
    'configure',
    'Billing',
    'reports',
    'users',
    'settings',
    'bank_accounts',
    'payment_methods',
    'tax_rates',
    'discounts_fees',
    'salespeople',
    'invoice_templates',
    'bank_reconciliation',
    'backup_restore',
];

function allTrue() {
    const p = {};
    MODULES.forEach(m => { p[m] = { view: true, create: true, edit: true, delete: true }; });
    return p;
}

function managerDefaults() {
    const p = {};
    const restricted = ['users', 'roles', 'configure', 'settings', 'company'];
    MODULES.forEach(m => {
        p[m] = {
            view: !restricted.includes(m),
            create: false,
            edit: false,
            delete: false
        };
    });
    return p;
}

function assistantManagerDefaults() {
    const p = {};
    const restricted = ['users', 'roles', 'configure', 'settings'];
    MODULES.forEach(m => {
        p[m] = {
            view: !restricted.includes(m),
            create: false,
            edit: !restricted.includes(m),
            delete: false
        };
    });
    return p;
}

function cashierClerkDefaults() {
    const p = {};
    const restricted = ['users', 'roles', 'configure', 'settings', 'company', 'company_info', 'reports'];
    MODULES.forEach(m => {
        p[m] = {
            view: !restricted.includes(m),
            create: !restricted.includes(m),
            edit: false,
            delete: false
        };
    });
    return p;
}

export const ROLE_DEFAULTS = {
    Owner: allTrue(),
    Admin: allTrue(),
    Master: allTrue(),
    Manager: managerDefaults(),
    'Assistant Manager': assistantManagerDefaults(),
    Cashier: cashierClerkDefaults(),
    Clerk: cashierClerkDefaults(),
    Staff: cashierClerkDefaults(),
};

export function getDefaultsForRole(role) {
    if (!role) return {};

    // Normalize input to match ROLE_DEFAULTS keys
    // Handles 'admin', 'ADMIN', 'Assistant Manager', etc.
    const normalized = Object.keys(ROLE_DEFAULTS).find(
        key => key.toLowerCase() === role.toLowerCase()
    );

    return normalized ? ROLE_DEFAULTS[normalized] : {};
}

export default { ROLE_DEFAULTS, getDefaultsForRole };
