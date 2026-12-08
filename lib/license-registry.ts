import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import db, { ensureTenantSchemaSynced, runWithDatabase } from '@/lib/db';
import { calculateValidationDays, formatSqlDateTime } from '@/lib/license-status';

export interface InsertLicenseRowParams {
    targetDb?: string;
    companyId?: number | null;
    licenseKey?: string | null;
    licenseHash?: string | null;
    startDate?: Date | string;
    expiryDate: Date | string;
    recoveryPin?: number | null;
}

/**
 * Ensures pr_license_registry has history-tracking columns (`pr_start_date`, `pr_validation_days`)
 * and allows multiple rows per key/hash (no legacy UNIQUE index on `pr_license_hash`).
 */
export async function ensureLicenseRegistryColumns(): Promise<void> {
    await ensureTenantSchemaSynced().catch(() => {});

    try {
        const [startCols] = await db.query<RowDataPacket[]>(
            "SHOW COLUMNS FROM pr_license_registry LIKE 'pr_start_date'"
        );
        if (!startCols || startCols.length === 0) {
            await db.query(
                'ALTER TABLE pr_license_registry ADD COLUMN pr_start_date DATETIME NULL AFTER pr_machine_id'
            );
        }
        // Backfill existing rows where ALTER TABLE defaulted pr_start_date to migration time instead of pr_created_at
        await db.query(
            `UPDATE pr_license_registry
             SET pr_start_date = pr_created_at
             WHERE pr_created_at IS NOT NULL
               AND (pr_start_date IS NULL OR DATE(pr_start_date) > DATE(pr_created_at))`
        );
    } catch {
        // Ignore if already exists or table missing
    }

    try {
        const [daysCols] = await db.query<RowDataPacket[]>(
            "SHOW COLUMNS FROM pr_license_registry LIKE 'pr_validation_days'"
        );
        if (!daysCols || daysCols.length === 0) {
            await db.query(
                'ALTER TABLE pr_license_registry ADD COLUMN pr_validation_days INT NULL AFTER pr_expiry_date'
            );
        }
        await db.query(
            `UPDATE pr_license_registry
             SET pr_validation_days = GREATEST(0, DATEDIFF(DATE(pr_expiry_date), DATE(COALESCE(pr_start_date, pr_created_at))))
             WHERE pr_expiry_date IS NOT NULL
               AND COALESCE(pr_start_date, pr_created_at) IS NOT NULL
               AND pr_validation_days IS NULL`
        );
    } catch {
        // Ignore if already exists or table missing
    }

    try {
        const [idxRows] = await db.query<RowDataPacket[]>(
            "SHOW INDEX FROM pr_license_registry WHERE Column_name = 'pr_license_hash' AND Non_unique = 0"
        );
        for (const row of idxRows || []) {
            if (row.Key_name && row.Key_name !== 'PRIMARY') {
                await db.query(`ALTER TABLE pr_license_registry DROP INDEX \`${row.Key_name}\``);
            }
        }
    } catch {
        // Ignore if no legacy unique index exists
    }
}

/**
 * Inserts a brand-new license row into `pr_license_registry` while preserving
 * all previous license records as inactive history rows (`pr_is_active = 0`).
 */
export async function insertLicenseHistoryRow({
    targetDb,
    companyId = null,
    licenseKey = null,
    licenseHash = null,
    startDate = new Date(),
    expiryDate,
    recoveryPin = null,
}: InsertLicenseRowParams): Promise<{ insertId: number | null; validationDays: number }> {
    const startSql = formatSqlDateTime(startDate) || formatSqlDateTime(new Date());
    const expirySql = formatSqlDateTime(expiryDate);
    const validationDays = calculateValidationDays(startDate, expiryDate);

    const runInsert = async () => {
        await ensureLicenseRegistryColumns();

        // Preserve existing rows in history by marking prior active rows inactive
        await db.execute(
            `UPDATE pr_license_registry SET pr_is_active = 0, pr_updated_at = NOW() WHERE pr_is_active = 1`
        );

        const [insertResult] = await db.execute<ResultSetHeader>(
            `INSERT INTO pr_license_registry
             (pr_company_id, pr_license_key, pr_license_hash, pr_start_date, pr_expiry_date, pr_validation_days, pr_is_active, pr_recovery_pin, pr_created_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, NOW())`,
            [
                companyId,
                licenseKey,
                licenseHash,
                startSql,
                expirySql,
                validationDays,
                recoveryPin,
            ]
        );

        return {
            insertId: insertResult?.insertId ?? null,
            validationDays,
        };
    };

    return targetDb ? runWithDatabase(targetDb, runInsert) : runInsert();
}

