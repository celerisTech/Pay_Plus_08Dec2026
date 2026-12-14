import db from './db';

const NEW_ACTIVITY_LOG_TABLES_WITHOUT_EMPLOYEE_ID = [
  'pr_company_master_activity_logs',
  'pr_department_master_activity_logs',
  'pr_designation_master_activity_logs',
  'pr_leave_type_master_activity_logs',
  'pr_permission_master_activity_logs',
  'pr_deduction_type_master_activity_logs',
  'pr_incentive_type_master_activity_logs',
  'pr_mess_settings_activity_logs',
  'pr_ot_payout_settings_activity_logs',
  'pr_approval_workflows_activity_logs',
  'pr_approval_hierarchy_tiers_activity_logs',
  'pr_export_templates_activity_logs',
] as const;

const NEW_ACTIVITY_LOG_TABLES_WITH_EMPLOYEE_ID = [
  'pr_employee_master_activity_logs',
  'pr_advance_payments_activity_logs',
  'pr_advance_deductions_activity_logs',
  'pr_user_permissions_activity_logs',
  'pr_employee_address_activity_logs',
  'pr_employee_qualification_activity_logs',
  'pr_employee_experience_activity_logs',
  'pr_employee_documents_activity_logs',
  'pr_trip_master_activity_logs',
  'pr_tds_challan_activity_logs',
  'pr_salary_preparation_activity_logs',
  'pr_employee_itd_activity_logs',
  'pr_ot_ledger_activity_logs',
  'pr_ot_payout_history_activity_logs',
  'pr_ot_salary_decisions_activity_logs',
  'face_templates_activity_logs',
] as const;

const NEW_ACTIVITY_LOG_TABLE_SET = new Set<string>([
  ...NEW_ACTIVITY_LOG_TABLES_WITHOUT_EMPLOYEE_ID,
  ...NEW_ACTIVITY_LOG_TABLES_WITH_EMPLOYEE_ID,
]);

const ALLOWED_LOG_TABLE_SET = new Set<string>([
  'pr_attendance_activity_logs',
  'pr_payroll_activity_logs',
  'pr_payroll_split_activity_logs',
  'pr_attendance_sessions_activity_logs',
  'pr_company_bank_details_activity_logs',
  'pr_deduction_activity_logs',
  'pr_employee_transfer_history_activity_logs',
  'pr_department_subcategory_master_activity_logs',
  'pr_employee_bank_details_activity_logs',
  'pr_employee_leave_entitlement_activity_logs',
  'pr_incentive_activity_logs',
  'pr_late_penalty_rules_activity_logs',
  'pr_leave_allocation_activity_logs',
  'pr_leave_request_activity_logs',
  'pr_overtime_rules_activity_logs',
  'pr_salary_structure_activity_logs',
  'pr_shift_assignment_activity_logs',
  'pr_shift_master_activity_logs',
  'roles_activity_logs',
  'user_roles_activity_logs',
  'pr_permission_entry_activity_logs',
  'pr_role_permission_activity_logs',
  'pr_users_activity_logs',
  'pr_holiday_master_activity_logs',
  ...NEW_ACTIVITY_LOG_TABLES_WITHOUT_EMPLOYEE_ID,
  ...NEW_ACTIVITY_LOG_TABLES_WITH_EMPLOYEE_ID,
]);

const TABLES_WITHOUT_COMPANY_AND_EMPLOYEE_ID = new Set<string>();

const TABLES_WITHOUT_EMPLOYEE_ID = new Set<string>([
  'roles_activity_logs',
  'pr_company_bank_details_activity_logs',
  'pr_department_subcategory_master_activity_logs',
  'pr_late_penalty_rules_activity_logs',
  'pr_shift_master_activity_logs',
  'pr_holiday_master_activity_logs',
  ...NEW_ACTIVITY_LOG_TABLES_WITHOUT_EMPLOYEE_ID,
]);

function buildActivityLogTableDDL(tableName: string): string {
  const hasEmployeeId = !(NEW_ACTIVITY_LOG_TABLES_WITHOUT_EMPLOYEE_ID as readonly string[]).includes(tableName);
  return `
    CREATE TABLE IF NOT EXISTS \`${tableName}\` (
      \`log_id\` int NOT NULL AUTO_INCREMENT,
      \`pr_company_id\` int DEFAULT NULL,
      ${hasEmployeeId ? '`pr_employee_id` int DEFAULT NULL,' : ''}
      \`module_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
      \`table_name\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
      \`record_id\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
      \`action_type\` enum('INSERT','UPDATE','DELETE') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
      \`old_data\` json DEFAULT NULL,
      \`new_data\` json DEFAULT NULL,
      \`changed_by\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
      \`changed_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`log_id\`),
      KEY \`pr_company_id\` (\`pr_company_id\`),
      KEY \`table_name\` (\`table_name\`,\`record_id\`),
      KEY \`changed_at\` (\`changed_at\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `;
}

const LARGE_MEDIA_KEYS = new Set(['pr_photo', 'pr_logo_url', 'pr_file_path', 'embedding']);
const USER_NAME_CACHE_TTL_MS = 5 * 60 * 1000;
const userNameCache = new Map<string, { name: string; expiresAt: number }>();

function isNumericUserId(value: string): boolean {
  return /^\d+$/.test(value);
}

/**
 * Resolves a numeric user ID to `pr_users.pr_username` (cached for 5 minutes).
 * Non-numeric values (already a username or system actor) are returned as-is.
 */
export async function resolveChangedByName(
  changedBy: string | number | null | undefined
): Promise<string | null> {
  if (changedBy === null || changedBy === undefined) return null;
  const raw = String(changedBy).trim();
  if (!raw) return null;
  if (!isNumericUserId(raw)) return raw;

  const now = Date.now();
  const cached = userNameCache.get(raw);
  if (cached && cached.expiresAt > now) {
    return cached.name;
  }

  try {
    const [rows]: any = await db.execute(
      'SELECT pr_username FROM pr_users WHERE pr_user_id = ? LIMIT 1',
      [Number(raw)]
    );
    const username = rows?.[0]?.pr_username ? String(rows[0].pr_username).trim() : '';
    if (username) {
      userNameCache.set(raw, { name: username, expiresAt: now + USER_NAME_CACHE_TTL_MS });
      return username;
    }
  } catch {
    // Fall back to raw ID if lookup fails
  }
  return raw;
}

/**
 * Batch-resolves numeric user IDs to `pr_users.pr_username` in a single query.
 */
export async function resolveChangedByNames(
  values: Array<string | number | null | undefined>
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const now = Date.now();
  const missingIds = new Set<number>();

  for (const val of values) {
    if (val === null || val === undefined) continue;
    const raw = String(val).trim();
    if (!raw) continue;
    if (!isNumericUserId(raw)) {
      result.set(raw, raw);
      continue;
    }
    const cached = userNameCache.get(raw);
    if (cached && cached.expiresAt > now) {
      result.set(raw, cached.name);
    } else {
      missingIds.add(Number(raw));
    }
  }

  if (missingIds.size > 0) {
    try {
      const ids = Array.from(missingIds);
      const placeholders = ids.map(() => '?').join(',');
      const [rows]: any = await db.execute(
        `SELECT pr_user_id, pr_username FROM pr_users WHERE pr_user_id IN (${placeholders})`,
        ids
      );
      for (const row of rows || []) {
        const idStr = String(row.pr_user_id);
        const username = row.pr_username ? String(row.pr_username).trim() : '';
        if (username) {
          userNameCache.set(idStr, { name: username, expiresAt: now + USER_NAME_CACHE_TTL_MS });
          result.set(idStr, username);
        }
      }
    } catch {
      // Fall back to raw IDs if lookup fails
    }
  }

  return result;
}

function sanitizeLogPayload(data: any): any {
  if (!data || typeof data !== 'object') return data;
  if (Array.isArray(data)) return data.map(sanitizeLogPayload);

  const sanitized: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (
      LARGE_MEDIA_KEYS.has(key) &&
      typeof value === 'string' &&
      (value.startsWith('data:') || value.length > 500)
    ) {
      sanitized[key] = '[MEDIA_DATA_OMITTED]';
    } else if (value && typeof value === 'object' && !(value instanceof Date)) {
      sanitized[key] = sanitizeLogPayload(value);
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export async function logActivity(
  companyId: number | null,
  moduleName: string,
  tableName: string,
  recordId: string | number,
  actionType: 'UPDATE' | 'DELETE' | 'INSERT',
  oldData: any = null,
  newData: any = null,
  changedBy: string | number | null = null,
  employeeId: number | null = null,
  logTableName: string = 'pr_attendance_activity_logs'
) {
  try {
    const targetTable = ALLOWED_LOG_TABLE_SET.has(logTableName) ? logTableName : 'pr_attendance_activity_logs';

    let query;
    let params;

    const safeOldData = oldData ? JSON.stringify(sanitizeLogPayload(oldData)) : null;
    const safeNewData = newData ? JSON.stringify(sanitizeLogPayload(newData)) : null;
    const safeChangedBy = await resolveChangedByName(changedBy);
    const safeCompanyId =
      companyId !== null && companyId !== undefined && Number.isFinite(Number(companyId))
        ? Number(companyId)
        : null;
    const safeEmployeeId =
      employeeId !== null && employeeId !== undefined && Number.isFinite(Number(employeeId))
        ? Number(employeeId)
        : null;

    if (TABLES_WITHOUT_COMPANY_AND_EMPLOYEE_ID.has(targetTable)) {
      query = `
        INSERT INTO ${targetTable} (
          module_name, table_name, record_id, action_type, old_data, new_data, changed_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `;
      params = [
        moduleName,
        tableName,
        String(recordId),
        actionType,
        safeOldData,
        safeNewData,
        safeChangedBy
      ];
    } else if (TABLES_WITHOUT_EMPLOYEE_ID.has(targetTable)) {
      query = `
        INSERT INTO ${targetTable} (
          pr_company_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `;
      params = [
        safeCompanyId,
        moduleName,
        tableName,
        String(recordId),
        actionType,
        safeOldData,
        safeNewData,
        safeChangedBy
      ];
    } else {
      query = `
        INSERT INTO ${targetTable} (
          pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
      params = [
        safeCompanyId,
        safeEmployeeId,
        moduleName,
        tableName,
        String(recordId),
        actionType,
        safeOldData,
        safeNewData,
        safeChangedBy
      ];
    }
    
    try {
      await db.execute(query, params);
    } catch (execError: any) {
      if (
        (execError?.code === 'ER_NO_SUCH_TABLE' || execError?.errno === 1146) &&
        ALLOWED_LOG_TABLE_SET.has(targetTable)
      ) {
        await db.query(buildActivityLogTableDDL(targetTable));
        try {
          await db.execute(query, params);
        } catch (retryErr: any) {
          if (
            (retryErr?.code === 'ER_BAD_NULL_ERROR' || retryErr?.errno === 1048) &&
            !TABLES_WITHOUT_COMPANY_AND_EMPLOYEE_ID.has(targetTable) &&
            params[0] === null
          ) {
            params[0] = 0;
            await db.execute(query, params);
          } else {
            throw retryErr;
          }
        }
      } else if (
        (execError?.code === 'ER_BAD_FIELD_ERROR' || execError?.errno === 1054) &&
        String(execError?.message || '').includes('pr_company_id') &&
        ALLOWED_LOG_TABLE_SET.has(targetTable)
      ) {
        try {
          await db.query(`ALTER TABLE ${targetTable} ADD COLUMN pr_company_id INT NULL AFTER log_id`);
        } catch {}
        await db.execute(query, params);
      } else if (
        (execError?.code === 'ER_BAD_NULL_ERROR' || execError?.errno === 1048) &&
        !TABLES_WITHOUT_COMPANY_AND_EMPLOYEE_ID.has(targetTable) &&
        params[0] === null
      ) {
        params[0] = 0;
        await db.execute(query, params);
      } else {
        throw execError;
      }
    }
  } catch (error) {
    console.error(`[ActivityLogger] Failed to log activity for ${tableName} (ID: ${recordId}):`, error);
    // We don't throw the error so that the main operation isn't blocked if logging fails
  }
}

export interface ActivityLogBatchItem {
  companyId: number | null;
  moduleName: string;
  tableName: string;
  recordId: string | number;
  actionType: 'UPDATE' | 'DELETE' | 'INSERT';
  oldData?: any;
  newData?: any;
  changedBy?: string | number | null;
  employeeId?: number | null;
  logTableName?: string;
}

export async function logActivityBatch(items: ActivityLogBatchItem[]) {
  if (!items || items.length === 0) return;
  try {
    const grouped = new Map<string, ActivityLogBatchItem[]>();
    for (const item of items) {
      const requestedTbl = item.logTableName || 'pr_attendance_activity_logs';
      const tbl = ALLOWED_LOG_TABLE_SET.has(requestedTbl) ? requestedTbl : 'pr_attendance_activity_logs';
      if (!grouped.has(tbl)) grouped.set(tbl, []);
      grouped.get(tbl)!.push(item);
    }

    const resolvedNames = await resolveChangedByNames(items.map((it) => it.changedBy));

    const CHUNK_SIZE = 200;
    for (const [logTable, groupItems] of grouped.entries()) {
      for (let i = 0; i < groupItems.length; i += CHUNK_SIZE) {
        const chunk = groupItems.slice(i, i + CHUNK_SIZE);
        const rows = chunk.map((it) => {
          const safeOld = it.oldData ? JSON.stringify(sanitizeLogPayload(it.oldData)) : null;
          const safeNew = it.newData ? JSON.stringify(sanitizeLogPayload(it.newData)) : null;
          const rawChangedBy = it.changedBy !== null && it.changedBy !== undefined ? String(it.changedBy).trim() : null;
          const safeChangedBy = rawChangedBy ? (resolvedNames.get(rawChangedBy) ?? rawChangedBy) : null;
          const safeCompanyId =
            it.companyId !== null && it.companyId !== undefined && Number.isFinite(Number(it.companyId))
              ? Number(it.companyId)
              : null;
          const safeEmployeeId =
            it.employeeId !== null && it.employeeId !== undefined && Number.isFinite(Number(it.employeeId))
              ? Number(it.employeeId)
              : null;

          if (TABLES_WITHOUT_COMPANY_AND_EMPLOYEE_ID.has(logTable)) {
            return [it.moduleName, it.tableName, String(it.recordId), it.actionType, safeOld, safeNew, safeChangedBy];
          }
          if (TABLES_WITHOUT_EMPLOYEE_ID.has(logTable)) {
            return [safeCompanyId, it.moduleName, it.tableName, String(it.recordId), it.actionType, safeOld, safeNew, safeChangedBy];
          }
          return [safeCompanyId, safeEmployeeId, it.moduleName, it.tableName, String(it.recordId), it.actionType, safeOld, safeNew, safeChangedBy];
        });

        const cols = TABLES_WITHOUT_COMPANY_AND_EMPLOYEE_ID.has(logTable)
          ? '(module_name, table_name, record_id, action_type, old_data, new_data, changed_by)'
          : TABLES_WITHOUT_EMPLOYEE_ID.has(logTable)
            ? '(pr_company_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)'
            : '(pr_company_id, pr_employee_id, module_name, table_name, record_id, action_type, old_data, new_data, changed_by)';

        try {
          await db.query(`INSERT INTO ${logTable} ${cols} VALUES ?`, [rows]);
        } catch (execError: any) {
          if (
            (execError?.code === 'ER_NO_SUCH_TABLE' || execError?.errno === 1146) &&
            ALLOWED_LOG_TABLE_SET.has(logTable)
          ) {
            await db.query(buildActivityLogTableDDL(logTable));
            try {
              await db.query(`INSERT INTO ${logTable} ${cols} VALUES ?`, [rows]);
            } catch (retryErr: any) {
              if (
                (retryErr?.code === 'ER_BAD_NULL_ERROR' || retryErr?.errno === 1048) &&
                !TABLES_WITHOUT_COMPANY_AND_EMPLOYEE_ID.has(logTable)
              ) {
                const fixedRows = rows.map((r) => (r[0] === null ? [0, ...r.slice(1)] : r));
                await db.query(`INSERT INTO ${logTable} ${cols} VALUES ?`, [fixedRows]);
              } else {
                throw retryErr;
              }
            }
          } else if (
            (execError?.code === 'ER_BAD_NULL_ERROR' || execError?.errno === 1048) &&
            !TABLES_WITHOUT_COMPANY_AND_EMPLOYEE_ID.has(logTable)
          ) {
            const fixedRows = rows.map((r) => (r[0] === null ? [0, ...r.slice(1)] : r));
            await db.query(`INSERT INTO ${logTable} ${cols} VALUES ?`, [fixedRows]);
          } else {
            throw execError;
          }
        }
      }
    }
  } catch (error) {
    console.error('[ActivityLogger] Failed to batch log activities:', error);
  }
}
