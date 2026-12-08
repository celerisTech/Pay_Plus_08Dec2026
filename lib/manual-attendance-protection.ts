import { DBConnection, RowDataPacket, ensureCompanyAttendanceSettingsCols } from './db';

export interface ManualAttendanceRowLike {
    pr_created_by?: string | null;
    pr_updated_by?: string | null;
    pr_attendance_detail?: string | null;
    [key: string]: unknown;
}

export const MANUAL_ATTENDANCE_ACTOR_SQL_LIST = "('MANUAL_ENTRY', 'GROUP_ENTRY', 'MANUAL_PUNCH_EDIT')";

/**
 * Returns true if an attendance record originated from or was modified by manual entry.
 */
export function isManualAttendanceRow(row: ManualAttendanceRowLike | null | undefined): boolean {
    if (!row) return false;
    const createdBy = String(row.pr_created_by || '').toUpperCase().trim();
    const updatedBy = String(row.pr_updated_by || '').toUpperCase().trim();
    const detail = String(row.pr_attendance_detail || '');
    return (
        createdBy === 'MANUAL_ENTRY' ||
        createdBy === 'GROUP_ENTRY' ||
        createdBy === 'MANUAL_PUNCH_EDIT' ||
        updatedBy === 'MANUAL_ENTRY' ||
        updatedBy === 'GROUP_ENTRY' ||
        updatedBy === 'MANUAL_PUNCH_EDIT' ||
        detail.includes('Manual Entry') ||
        detail.includes('Group Entry') ||
        detail.includes('Manual Punch Edit') ||
        detail.includes('Manual OT Override')
    );
}

/**
 * Checks whether Manual Attendance Protection is enabled for a company.
 */
export async function isCompanyManualAttendanceProtected(
    conn: Pick<DBConnection, 'query'>,
    companyId: number | string
): Promise<boolean> {
    await ensureCompanyAttendanceSettingsCols(conn);
    const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT pr_protect_manual_attendance_sync FROM pr_company_master WHERE pr_company_id = ? LIMIT 1',
        [companyId]
    );
    return Number(rows?.[0]?.pr_protect_manual_attendance_sync || 0) === 1;
}

/**
 * SQL condition excluding manual attendance rows when a LEFT JOIN `alias` on pr_attendance is present.
 */
export function buildManualRowSqlExclusion(tableAlias: string): string {
    return `
        AND UPPER(COALESCE(${tableAlias}.pr_created_by, '')) NOT IN ${MANUAL_ATTENDANCE_ACTOR_SQL_LIST}
        AND UPPER(COALESCE(${tableAlias}.pr_updated_by, '')) NOT IN ${MANUAL_ATTENDANCE_ACTOR_SQL_LIST}
        AND COALESCE(${tableAlias}.pr_attendance_detail, '') NOT LIKE '%Manual Entry%'
        AND COALESCE(${tableAlias}.pr_attendance_detail, '') NOT LIKE '%Group Entry%'
        AND COALESCE(${tableAlias}.pr_attendance_detail, '') NOT LIKE '%Manual Punch Edit%'
        AND COALESCE(${tableAlias}.pr_attendance_detail, '') NOT LIKE '%Manual OT Override%'
    `;
}
