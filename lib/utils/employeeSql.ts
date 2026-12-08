/**
 * Shared SQL expression helpers for resolving canonical Employee Master names
 * and collision-safe employee joins across PayPlus tables.
 */

export type EmployeeJoinPreference = 'business_first' | 'pk_first';

export interface EmployeeJoinOptions {
  /** Column name on the referencing table (defaults to 'pr_employee_id'). */
  column?: string;
  /** Which key the referencing table primarily stores (defaults to 'business_first'). */
  preference?: EmployeeJoinPreference;
  /** Whether to include tenant isolation on pr_company_id (defaults to true). */
  companyCheck?: boolean;
  /** Optional custom expression for left-hand employee reference instead of `${tableAlias}.${column}`. */
  refExpr?: string;
  /** Optional string casting for tables storing alphanumeric employee ids in VARCHAR columns. */
  castAsChar?: boolean;
}

const SAFE_ALIAS_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function assertSafeIdent(name: string, label: string): string {
  if (!SAFE_ALIAS_RE.test(name)) {
    throw new Error(`Invalid SQL ${label}: ${name}`);
  }
  return name;
}

/**
 * Returns a MySQL expression that formats `pr_first_name`, `pr_middle_name`,
 * and `pr_last_name` using `CONCAT_WS(' ', ...)` so single-word names or NULL
 * middle/last names never collapse the entire expression to NULL.
 *
 * Returns NULL when all three name parts are NULL or blank, making
 * `COALESCE(${sqlEmployeeFullName('e')}, fallback)` work reliably.
 */
export function sqlEmployeeFullName(alias: string = 'e'): string {
  const a = assertSafeIdent(alias, 'table alias');
  return `NULLIF(CONCAT_WS(' ', NULLIF(TRIM(${a}.pr_first_name), ''), NULLIF(TRIM(${a}.pr_middle_name), ''), NULLIF(TRIM(${a}.pr_last_name), '')), '')`;
}

/**
 * Builds a deterministic, company-isolated `JOIN ... ON (...)` condition to
 * `pr_employee_master` when legacy/mixed rows may store either `pr_employee_master.id`
 * or `pr_employee_master.pr_employee_id`.
 *
 * Uses a `NOT EXISTS` tie-breaker so a value stored in one column (e.g. `30`)
 * never matches two different employee rows simultaneously when one employee has
 * `pr_employee_id = 30` and another has `id = 30`.
 */
export function sqlEmployeeJoinOn(
  tableAlias: string,
  empAlias: string = 'e',
  options: EmployeeJoinOptions = {}
): string {
  const t = assertSafeIdent(tableAlias, 'table alias');
  const e = assertSafeIdent(empAlias, 'employee alias');
  const col = assertSafeIdent(options.column ?? 'pr_employee_id', 'column name');
  const preference: EmployeeJoinPreference = options.preference ?? 'business_first';
  const companyCheck = options.companyCheck ?? true;
  const castAsChar = options.castAsChar ?? false;

  const rawRef = options.refExpr ?? `${t}.${col}`;
  const ref = castAsChar ? `CAST(${rawRef} AS CHAR)` : rawRef;
  const eBiz = castAsChar ? `CAST(${e}.pr_employee_id AS CHAR)` : `${e}.pr_employee_id`;
  const ePk = castAsChar ? `CAST(${e}.id AS CHAR)` : `${e}.id`;
  const subBiz = castAsChar ? `CAST(_ep.pr_employee_id AS CHAR)` : `_ep.pr_employee_id`;
  const subPk = castAsChar ? `CAST(_ep.id AS CHAR)` : `_ep.id`;

  const companyCond = (alias: string) =>
    companyCheck
      ? ` AND (${t}.pr_company_id = ${alias}.pr_company_id OR ${t}.pr_company_id IS NULL OR ${alias}.pr_company_id IS NULL)`
      : '';

  const primaryClause =
    preference === 'pk_first' ? `${ref} = ${ePk}` : `${ref} = ${eBiz}`;
  const fallbackClause =
    preference === 'pk_first' ? `${ref} = ${eBiz}` : `${ref} = ${ePk}`;
  const primaryColForSub = preference === 'pk_first' ? subPk : subBiz;

  const empMatch = `(${primaryClause} OR (${fallbackClause} AND NOT EXISTS (SELECT 1 FROM pr_employee_master _ep WHERE ${primaryColForSub} = ${ref}${companyCond('_ep')})))`;
  return companyCheck ? `(${empMatch}${companyCond(e)})` : empMatch;
}
