/**
 * License System Configuration
 * Settings for license validation, expiry warnings, and encryption
 */

export const LICENSE_CONFIG = {
    // Database connection (MySQL) - must be provided via server-side LICENSE_DB_URL env variable
    database: {
        get url() {
            return (process.env.LICENSE_DB_URL || "").trim();
        },
        tableName: "License",  // Case-sensitive on Linux! Database has 'License' not 'license'
        columns: {
            keyHash: "key_hash",
            expiresAt: "expires_at",
            used: "used",
            edition: "edition",
            recoveryPin: "recovery_pin",
            storage: "storage"
        }
    },

    // Warning intervals (days before expiry)
    warningIntervals: [30, 15, 7, 3, 1],

    // License check settings
    checks: {
        onStartup: true,           // Check license when app starts
        periodic: true,            // Enable periodic background checks
        periodicInterval: 86400000 // Check every 24 hours (in milliseconds)
    },

    // Local storage — now uses MySQL pr_license_registry table
    storage: {
        table: "pr_license_registry",  // MySQL table in the local payroll_db
        // No more file-based .license in appdata
    },

    // Alert settings
    alerts: {
        // Alert types based on days remaining
        levels: {
            info: 30,      // 30+ days: Info level
            warning: 15,   // 15-29 days: Warning level
            critical: 7,   // 1-14 days: Critical level
            expired: 0     // 0 days: Expired
        },
        // Auto-dismiss duration (milliseconds)
        dismissDuration: {
            info: 5000,
            warning: 8000,
            critical: 0,   // Don't auto-dismiss critical alerts
            expired: 0     // Don't auto-dismiss expired alerts
        }
    }
};

export default LICENSE_CONFIG;
