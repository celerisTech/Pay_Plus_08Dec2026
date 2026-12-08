import db, { getActiveTenantDatabase } from './db';
import { getDbConfig } from './db-config';

export type LoginStatus = 'SUCCESS' | 'FAILED' | 'BLOCKED';
export type LoginDeviceType = 'DESKTOP' | 'MOBILE';

export interface RecordLoginHistoryInput {
  request?: Request;
  companyId?: number | string | null;
  userId?: number | string | null;
  employeeId?: number | string | null;
  username?: string | null;
  phone?: string | null;
  role?: string | null;
  deviceType?: LoginDeviceType | string;
  status: LoginStatus;
  failureReason?: string | null;
  dbName?: string | null;
}

export interface RecordLogoutHistoryInput {
  loginHistoryId?: number | string | null;
  userId?: number | string | null;
  deviceType?: LoginDeviceType | string;
}

const LOGIN_HISTORY_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS \`pr_login_history\` (
    \`pr_login_id\` int NOT NULL AUTO_INCREMENT,
    \`pr_company_id\` int DEFAULT NULL,
    \`pr_user_id\` int DEFAULT NULL,
    \`pr_employee_id\` int DEFAULT NULL,
    \`pr_username\` varchar(100) DEFAULT NULL,
    \`pr_phone\` varchar(50) DEFAULT NULL,
    \`pr_role\` varchar(100) DEFAULT NULL,
    \`pr_device_type\` varchar(20) NOT NULL DEFAULT 'DESKTOP',
    \`pr_login_status\` enum('SUCCESS','FAILED','BLOCKED') NOT NULL DEFAULT 'SUCCESS',
    \`pr_failure_reason\` varchar(255) DEFAULT NULL,
    \`pr_ip_address\` varchar(45) DEFAULT NULL,
    \`pr_user_agent\` varchar(500) DEFAULT NULL,
    \`pr_db_name\` varchar(100) DEFAULT NULL,
    \`pr_login_at\` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
    \`pr_logout_at\` datetime DEFAULT NULL,
    \`total_activity_hours\` varchar(50) DEFAULT NULL,
    PRIMARY KEY (\`pr_login_id\`),
    KEY \`idx_login_user_time\` (\`pr_user_id\`,\`pr_login_at\`),
    KEY \`idx_login_company_time\` (\`pr_company_id\`,\`pr_login_at\`),
    KEY \`idx_login_status_time\` (\`pr_login_status\`,\`pr_login_at\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
`;

function toNullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toTruncatedString(value: unknown, maxLength: number): string | null {
  if (value === null || value === undefined) return null;
  const str = String(value).trim();
  if (!str) return null;
  return str.length > maxLength ? str.slice(0, maxLength) : str;
}

export function extractRequestClientMeta(request?: Request): {
  ipAddress: string | null;
  userAgent: string | null;
} {
  if (!request || typeof request.headers?.get !== 'function') {
    return { ipAddress: null, userAgent: null };
  }

  const forwardedFor = request.headers.get('x-forwarded-for');
  const firstForwardedIp = forwardedFor ? forwardedFor.split(',')[0]?.trim() : null;
  const realIp = request.headers.get('x-real-ip');
  const cfIp = request.headers.get('cf-connecting-ip');

  return {
    ipAddress: toTruncatedString(firstForwardedIp || realIp || cfIp, 45),
    userAgent: toTruncatedString(request.headers.get('user-agent'), 500),
  };
}

function isMissingTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: string; errno?: number };
  return err.code === 'ER_NO_SUCH_TABLE' || err.errno === 1146;
}

function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: string; errno?: number };
  return err.code === 'ER_BAD_FIELD_ERROR' || err.errno === 1054;
}

function isColumnTypeMismatchError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: string; errno?: number };
  return (
    err.code === 'WARN_DATA_TRUNCATED' ||
    err.code === 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD' ||
    err.errno === 1265 ||
    err.errno === 1366
  );
}

function buildDurationSql(startCol: string, endExpr: string): string {
  const secs = `GREATEST(0, TIMESTAMPDIFF(SECOND, ${startCol}, ${endExpr}))`;
  const mins = `FLOOR(${secs} / 60)`;
  const remSecs = `MOD(${secs}, 60)`;
  const hrs = `FLOOR(${secs} / 3600)`;
  const remMins = `FLOOR(MOD(${secs}, 3600) / 60)`;

  return `
    CASE
      WHEN ${secs} < 60 THEN CONCAT(${secs}, ' sec')
      WHEN ${secs} < 3600 THEN IF(
        ${remSecs} = 0,
        CONCAT(${mins}, ' min'),
        CONCAT(${mins}, ' min ', ${remSecs}, ' sec')
      )
      ELSE IF(
        ${remMins} = 0,
        CONCAT(${hrs}, IF(${hrs} = 1, ' hr', ' hrs')),
        CONCAT(${hrs}, IF(${hrs} = 1, ' hr ', ' hrs '), ${remMins}, ' min')
      )
    END
  `;
}

async function executeWithTableFallback<T = unknown>(
  sql: string,
  params: (string | number | null)[]
): Promise<T | null> {
  try {
    const [result] = await db.execute(sql, params);
    return result as T;
  } catch (error: unknown) {
    if (isMissingTableError(error)) {
      await db.query(LOGIN_HISTORY_TABLE_DDL);
      const [retryResult] = await db.execute(sql, params);
      return retryResult as T;
    }
    if (isMissingColumnError(error)) {
      await db.query(
        'ALTER TABLE `pr_login_history` ADD COLUMN `total_activity_hours` varchar(50) DEFAULT NULL AFTER `pr_logout_at`'
      );
      const [retryResult] = await db.execute(sql, params);
      return retryResult as T;
    }
    if (isColumnTypeMismatchError(error)) {
      await db.query(
        'ALTER TABLE `pr_login_history` MODIFY COLUMN `total_activity_hours` varchar(50) DEFAULT NULL'
      );
      const [retryResult] = await db.execute(sql, params);
      return retryResult as T;
    }
    throw error;
  }
}

/**
 * Inserts a login attempt (SUCCESS, FAILED, or BLOCKED) into `pr_login_history`.
 * Never throws so authentication flow is never disrupted by logging errors.
 */
export async function recordLoginHistory(
  input: RecordLoginHistoryInput
): Promise<number | null> {
  try {
    const { ipAddress, userAgent } = extractRequestClientMeta(input.request);
    const resolvedDbName = toTruncatedString(
      input.dbName || getActiveTenantDatabase() || getDbConfig().database,
      100
    );
    const deviceType = String(input.deviceType || 'DESKTOP').trim().toUpperCase() === 'MOBILE'
      ? 'MOBILE'
      : 'DESKTOP';

    const insertSql = `
      INSERT INTO pr_login_history (
        pr_company_id,
        pr_user_id,
        pr_employee_id,
        pr_username,
        pr_phone,
        pr_role,
        pr_device_type,
        pr_login_status,
        pr_failure_reason,
        pr_ip_address,
        pr_user_agent,
        pr_db_name,
        pr_login_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
    `;

    const params = [
      toNullableInt(input.companyId),
      toNullableInt(input.userId),
      toNullableInt(input.employeeId),
      toTruncatedString(input.username, 100),
      toTruncatedString(input.phone, 50),
      toTruncatedString(input.role, 100),
      deviceType,
      input.status,
      toTruncatedString(input.failureReason, 255),
      ipAddress,
      userAgent,
      resolvedDbName,
    ];

    const result = await executeWithTableFallback<{ insertId?: number }>(insertSql, params);
    return typeof result?.insertId === 'number' ? result.insertId : null;
  } catch (error) {
    console.error('[LoginHistory] Failed to record login history:', error);
    return null;
  }
}

/**
 * Marks `pr_logout_at` on the matching `pr_login_history` record.
 * Never throws so logout is never blocked by logging errors.
 */
export async function recordLogoutHistory(
  input: RecordLogoutHistoryInput
): Promise<void> {
  try {
    const loginHistoryId = toNullableInt(input.loginHistoryId);
    const userId = toNullableInt(input.userId);
    const logoutUpdateSet = `
      pr_logout_at = NOW(),
      total_activity_hours = ${buildDurationSql('pr_login_at', 'NOW()')}
    `;

    if (loginHistoryId) {
      await executeWithTableFallback(
        `UPDATE pr_login_history SET ${logoutUpdateSet} WHERE pr_login_id = ? AND pr_logout_at IS NULL`,
        [loginHistoryId]
      );
      return;
    }

    if (userId) {
      const deviceType = input.deviceType
        ? (String(input.deviceType).trim().toUpperCase() === 'MOBILE' ? 'MOBILE' : 'DESKTOP')
        : null;

      if (deviceType) {
        await executeWithTableFallback(
          `UPDATE pr_login_history
           SET ${logoutUpdateSet}
           WHERE pr_user_id = ? AND pr_device_type = ? AND pr_login_status = 'SUCCESS' AND pr_logout_at IS NULL
           ORDER BY pr_login_id DESC
           LIMIT 1`,
          [userId, deviceType]
        );
      } else {
        await executeWithTableFallback(
          `UPDATE pr_login_history
           SET ${logoutUpdateSet}
           WHERE pr_user_id = ? AND pr_login_status = 'SUCCESS' AND pr_logout_at IS NULL
           ORDER BY pr_login_id DESC
           LIMIT 1`,
          [userId]
        );
      }
    }
  } catch (error) {
    console.error('[LoginHistory] Failed to record logout history:', error);
  }
}
