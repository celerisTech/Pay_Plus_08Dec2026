export interface BiometricEmployeeCandidate {
  id: number;
  pr_company_id?: number | null;
  pr_employee_id: number | string | null;
  pr_is_active?: number | boolean | null;
}

export interface BiometricUserMappingRecord {
  pr_company_id?: number | null;
  pr_device_user_id: string | number;
  pr_employee_id: number | string;
  pr_device_serial?: string | null;
}

export type BiometricMatchSource = 'MAPPING' | 'EMPLOYEE_ID';

export type BiometricUnmappedReason =
  | 'EMPTY_DEVICE_USER_ID'
  | 'AMBIGUOUS_MAPPING'
  | 'MAPPED_EMPLOYEE_NOT_FOUND'
  | 'AMBIGUOUS_EMPLOYEE_ID'
  | 'NO_MAPPING';

export interface BiometricMatchResult<T extends BiometricEmployeeCandidate> {
  matched: boolean;
  matchSource: BiometricMatchSource | null;
  reason: BiometricUnmappedReason | null;
  employee: T | null;
  /** Canonical PayPlus employee identifier (`pr_employee_id`). Never `pr_employee_master.id`. */
  attEmpId: number | null;
}

export interface UnmappedPunchRecord {
  deviceUserId: string;
  companyId: number;
  deviceId: string;
  punchDate: string;
  reason: BiometricUnmappedReason;
}

export interface UnmappedUserSummary {
  deviceUserId: string;
  companyId: number;
  deviceIds: string[];
  punchDates: string[];
  punchCount: number;
  reason: BiometricUnmappedReason;
}

/**
 * Normalizes a biometric device user ID for deterministic comparison.
 * Numeric IDs strip leading zeros ("003" -> "3"); alphanumeric IDs trim and uppercase.
 */
export function normalizeBiometricUserId(id: string | number | null | undefined): string {
  const trimmed = String(id ?? '').trim();
  if (!trimmed) return '';
  return /^\d+$/.test(trimmed) ? trimmed.replace(/^0+/, '') || '0' : trimmed.toUpperCase();
}

function normalizeSerial(serial: string | null | undefined): string {
  return String(serial ?? '').trim().toUpperCase();
}

/**
 * Builds a strict, company- and device-scoped employee matcher.
 *
 * Resolution rules:
 * 1. Explicit `pr_biometric_user_mapping` for the target company (and matching device serial or company-wide).
 * 2. Strict `pr_employee_master.pr_employee_id` match within the same company.
 *
 * NEVER falls back to `pr_employee_master.id` (primary key), and NEVER auto-assigns
 * ambiguous or missing mappings.
 */
export function createBiometricEmployeeMatcher<T extends BiometricEmployeeCandidate>(options: {
  companyId: number;
  employees: T[];
  mappings: BiometricUserMappingRecord[];
  deviceSerial?: string | null;
  requireActive?: boolean;
}) {
  const { companyId, employees, mappings, deviceSerial = null, requireActive = false } = options;

  const empByBizKey = new Map<string, T>();
  const ambiguousBizKeys = new Set<string>();

  for (const emp of employees || []) {
    if (emp.pr_company_id != null && Number(emp.pr_company_id) !== Number(companyId)) {
      continue;
    }
    if (requireActive && emp.pr_is_active != null && Number(emp.pr_is_active) !== 1) {
      continue;
    }
    if (emp.pr_employee_id == null) continue;
    const rawBiz = String(emp.pr_employee_id).trim();
    const numBiz = Number(rawBiz);
    if (!rawBiz || !Number.isFinite(numBiz) || numBiz <= 0) continue;

    const normBiz = normalizeBiometricUserId(rawBiz);
    for (const key of new Set([rawBiz, normBiz])) {
      if (!key) continue;
      const existing = empByBizKey.get(key);
      if (existing && Number(existing.id) !== Number(emp.id)) {
        ambiguousBizKeys.add(key);
      } else {
        empByBizKey.set(key, emp);
      }
    }
  }

  const companyMappings = (mappings || []).filter(
    (m) => m.pr_company_id == null || Number(m.pr_company_id) === Number(companyId)
  );

  const resolveMappingForDevice = (
    rawDeviceUserId: string,
    normDeviceUserId: string,
    effectiveSerial: string
  ): { mappedEmpId: number | null; ambiguous: boolean; hasMappingEntry: boolean } => {
    const candidates = companyMappings.filter((m) => {
      const mRaw = String(m.pr_device_user_id ?? '').trim();
      if (!mRaw) return false;
      const mNorm = normalizeBiometricUserId(mRaw);
      return mRaw === rawDeviceUserId || (normDeviceUserId !== '' && mNorm === normDeviceUserId);
    });

    if (candidates.length === 0) {
      return { mappedEmpId: null, ambiguous: false, hasMappingEntry: false };
    }

    let scopedCandidates: BiometricUserMappingRecord[];
    if (effectiveSerial) {
      const serialExact = candidates.filter((m) => normalizeSerial(m.pr_device_serial) === effectiveSerial);
      if (serialExact.length > 0) {
        scopedCandidates = serialExact;
      } else {
        scopedCandidates = candidates.filter((m) => !normalizeSerial(m.pr_device_serial));
      }
    } else {
      const companyWide = candidates.filter((m) => !normalizeSerial(m.pr_device_serial));
      scopedCandidates = companyWide.length > 0 ? companyWide : candidates;
    }

    if (scopedCandidates.length === 0) {
      // Mappings exist for this deviceUserId, but only scoped to other device serials
      return { mappedEmpId: null, ambiguous: false, hasMappingEntry: false };
    }

    // Prefer exact raw deviceUserId match within the selected scope if available
    const exactRawMatches = scopedCandidates.filter(
      (m) => String(m.pr_device_user_id ?? '').trim() === rawDeviceUserId
    );
    const finalSet = exactRawMatches.length > 0 ? exactRawMatches : scopedCandidates;

    const distinctTargets = new Set<number>();
    for (const m of finalSet) {
      const empId = Number(m.pr_employee_id);
      if (Number.isFinite(empId) && empId > 0) {
        distinctTargets.add(empId);
      }
    }

    if (distinctTargets.size === 0) {
      return { mappedEmpId: null, ambiguous: false, hasMappingEntry: true };
    }
    if (distinctTargets.size > 1) {
      return { mappedEmpId: null, ambiguous: true, hasMappingEntry: true };
    }

    const [singleTarget] = Array.from(distinctTargets);
    return { mappedEmpId: singleTarget, ambiguous: false, hasMappingEntry: true };
  };

  const resolve = (
    deviceUserId: string | number | null | undefined,
    overrideDeviceSerial?: string | null
  ): BiometricMatchResult<T> => {
    const raw = String(deviceUserId ?? '').trim();
    if (!raw) {
      return { matched: false, matchSource: null, reason: 'EMPTY_DEVICE_USER_ID', employee: null, attEmpId: null };
    }

    const norm = normalizeBiometricUserId(raw);
    const effectiveSerial = normalizeSerial(overrideDeviceSerial !== undefined ? overrideDeviceSerial : deviceSerial);

    // Priority 1: Explicit pr_biometric_user_mapping for this company + device scope
    const mappingCheck = resolveMappingForDevice(raw, norm, effectiveSerial);
    if (mappingCheck.ambiguous) {
      return { matched: false, matchSource: null, reason: 'AMBIGUOUS_MAPPING', employee: null, attEmpId: null };
    }

    if (mappingCheck.hasMappingEntry) {
      if (mappingCheck.mappedEmpId == null) {
        return { matched: false, matchSource: null, reason: 'MAPPED_EMPLOYEE_NOT_FOUND', employee: null, attEmpId: null };
      }
      const targetKey = normalizeBiometricUserId(mappingCheck.mappedEmpId);
      if (ambiguousBizKeys.has(targetKey)) {
        return { matched: false, matchSource: null, reason: 'AMBIGUOUS_EMPLOYEE_ID', employee: null, attEmpId: null };
      }
      const emp = empByBizKey.get(targetKey) ?? null;
      if (!emp) {
        return { matched: false, matchSource: null, reason: 'MAPPED_EMPLOYEE_NOT_FOUND', employee: null, attEmpId: null };
      }
      return {
        matched: true,
        matchSource: 'MAPPING',
        reason: null,
        employee: emp,
        attEmpId: Number(emp.pr_employee_id),
      };
    }

    // Priority 2: Strict match against pr_employee_master.pr_employee_id (NEVER pr_employee_master.id)
    if (ambiguousBizKeys.has(raw) || (norm !== '' && ambiguousBizKeys.has(norm))) {
      return { matched: false, matchSource: null, reason: 'AMBIGUOUS_EMPLOYEE_ID', employee: null, attEmpId: null };
    }

    const directEmp = empByBizKey.get(raw) ?? (norm !== '' ? empByBizKey.get(norm) : undefined) ?? null;
    if (directEmp) {
      return {
        matched: true,
        matchSource: 'EMPLOYEE_ID',
        reason: null,
        employee: directEmp,
        attEmpId: Number(directEmp.pr_employee_id),
      };
    }

    return { matched: false, matchSource: null, reason: 'NO_MAPPING', employee: null, attEmpId: null };
  };

  return { resolve };
}

/**
 * Aggregates per-punch unmapped records into a concise summary and human-readable warning.
 */
export function summarizeUnmappedPunches(records: UnmappedPunchRecord[]): {
  unmappedUsers: UnmappedUserSummary[];
  unmatchedIds: string[];
  warningMessage: string | null;
} {
  if (!records.length) {
    return { unmappedUsers: [], unmatchedIds: [], warningMessage: null };
  }

  const byUser = new Map<
    string,
    { companyId: number; deviceIds: Set<string>; dates: Set<string>; count: number; reason: BiometricUnmappedReason }
  >();

  for (const r of records) {
    const uid = String(r.deviceUserId || '').trim();
    if (!uid) continue;
    let entry = byUser.get(uid);
    if (!entry) {
      entry = {
        companyId: r.companyId,
        deviceIds: new Set<string>(),
        dates: new Set<string>(),
        count: 0,
        reason: r.reason,
      };
      byUser.set(uid, entry);
    }
    if (r.deviceId) entry.deviceIds.add(String(r.deviceId));
    if (r.punchDate) entry.dates.add(String(r.punchDate));
    entry.count += 1;
  }

  const unmappedUsers: UnmappedUserSummary[] = Array.from(byUser.entries()).map(([deviceUserId, info]) => ({
    deviceUserId,
    companyId: info.companyId,
    deviceIds: Array.from(info.deviceIds).sort(),
    punchDates: Array.from(info.dates).sort(),
    punchCount: info.count,
    reason: info.reason,
  }));

  const unmatchedIds = unmappedUsers.map((u) => u.deviceUserId);
  const preview = unmatchedIds.slice(0, 15).join(', ');
  const extra = unmatchedIds.length > 15 ? ` (+${unmatchedIds.length - 15} more)` : '';
  const warningMessage = `Skipped attendance import for ${unmatchedIds.length} unmapped device UserId(s): [${preview}${extra}]. Map these users manually to PayPlus employees and re-sync.`;

  return { unmappedUsers, unmatchedIds, warningMessage };
}

