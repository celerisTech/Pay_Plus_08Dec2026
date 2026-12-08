export interface PenaltyRuleConfig {
  hasRule?: boolean;
  maxFreeCount: number;
  penaltyDays: number;
  lateThreshold: number;
  earlyExitThreshold: number;
  permissionExceededAction?: string;
}

export interface PenaltyCounterState {
  lateCounter: number;
  earlyExitCounter: number;
}

export interface PenaltyStepInput {
  isLate: boolean;
  isEarlyExit: boolean;
  baseStatus: string;
}

export interface PenaltyStepResult {
  nextState: PenaltyCounterState;
  displayLateCount: number | null;
  displayEarlyExitCount: number | null;
  lateCycle: number;
  earlyExitCycle: number;
  lateOccurrenceNumber: number;
  earlyExitOccurrenceNumber: number;
  latePenaltyTriggered: boolean;
  earlyExitPenaltyTriggered: boolean;
  latePenaltyDays: number;
  earlyExitPenaltyDays: number;
  appliedPenaltyDays: number;
  finalStatus: string;
  penaltyReason: string | null;
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export function computePenaltyCycles(rule: PenaltyRuleConfig) {
  const maxFree = Math.max(0, Math.floor(Number(rule.maxFreeCount) || 0));
  const lateThresh = Math.max(0, Math.floor(Number(rule.lateThreshold) || 0));
  const earlyThresh = Math.max(0, Math.floor(Number(rule.earlyExitThreshold) || 0));
  const penaltyDays = Math.max(0, round2(Number(rule.penaltyDays) || 0));

  return {
    maxFree,
    lateThreshold: lateThresh,
    earlyExitThreshold: earlyThresh,
    lateCycle: lateThresh > 0 ? maxFree + lateThresh : 0,
    earlyExitCycle: earlyThresh > 0 ? maxFree + earlyThresh : 0,
    penaltyDays,
  };
}

/**
 * Pure, deterministic, continuous stepper for independent Late and Early Exit
 * counters. Counters do not reset at month boundaries; a counter resets to 0
 * only when its own penalty cycle is reached and applied.
 */
export function advancePenaltyCounters(
  state: PenaltyCounterState,
  input: PenaltyStepInput,
  rule: PenaltyRuleConfig
): PenaltyStepResult {
  const { lateCycle, earlyExitCycle, penaltyDays } = computePenaltyCycles(rule);
  const hasRule = rule.hasRule !== false;

  let nextLateCounter = Math.max(0, state.lateCounter || 0);
  let displayLateCount: number | null = null;
  let lateOccurrenceNumber = 0;
  let latePenaltyTriggered = false;
  let latePenaltyDays = 0;

  if (input.isLate && hasRule) {
    const candidateLate = nextLateCounter + 1;
    lateOccurrenceNumber = candidateLate;
    if (lateCycle > 0 && candidateLate >= lateCycle) {
      if (penaltyDays > 0) {
        latePenaltyTriggered = true;
        latePenaltyDays = penaltyDays;
      }
      displayLateCount = 0;
      nextLateCounter = 0;
    } else {
      displayLateCount = candidateLate;
      nextLateCounter = candidateLate;
    }
  }

  let nextEarlyCounter = Math.max(0, state.earlyExitCounter || 0);
  let displayEarlyExitCount: number | null = null;
  let earlyExitOccurrenceNumber = 0;
  let earlyExitPenaltyTriggered = false;
  let earlyExitPenaltyDays = 0;

  if (input.isEarlyExit && hasRule) {
    const candidateEarly = nextEarlyCounter + 1;
    earlyExitOccurrenceNumber = candidateEarly;
    if (earlyExitCycle > 0 && candidateEarly >= earlyExitCycle) {
      if (penaltyDays > 0) {
        earlyExitPenaltyTriggered = true;
        earlyExitPenaltyDays = penaltyDays;
      }
      displayEarlyExitCount = 0;
      nextEarlyCounter = 0;
    } else {
      displayEarlyExitCount = candidateEarly;
      nextEarlyCounter = candidateEarly;
    }
  }

  const normalizedBase = String(input.baseStatus || 'ABSENT').toUpperCase().trim();
  const totalRawPenalty = round2(latePenaltyDays + earlyExitPenaltyDays);
  let finalStatus = normalizedBase;
  let appliedPenaltyDays = 0;

  if (totalRawPenalty > 0) {
    if (normalizedBase === 'PRESENT') {
      if (totalRawPenalty >= 1.0) {
        finalStatus = 'ABSENT';
        appliedPenaltyDays = 1.0;
      } else {
        finalStatus = 'HALF_DAY';
        appliedPenaltyDays = round2(totalRawPenalty);
      }
    } else if (normalizedBase === 'HALF_DAY') {
      finalStatus = 'ABSENT';
      appliedPenaltyDays = round2(Math.min(0.5, totalRawPenalty));
    }
  }

  const reasons: string[] = [];
  if (latePenaltyTriggered) {
    reasons.push(`Late Penalty (${lateOccurrenceNumber}/${lateCycle})`);
  }
  if (earlyExitPenaltyTriggered) {
    reasons.push(`Early Exit Penalty (${earlyExitOccurrenceNumber}/${earlyExitCycle})`);
  }

  return {
    nextState: {
      lateCounter: nextLateCounter,
      earlyExitCounter: nextEarlyCounter,
    },
    displayLateCount,
    displayEarlyExitCount,
    lateCycle,
    earlyExitCycle,
    lateOccurrenceNumber,
    earlyExitOccurrenceNumber,
    latePenaltyTriggered,
    earlyExitPenaltyTriggered,
    latePenaltyDays,
    earlyExitPenaltyDays,
    appliedPenaltyDays,
    finalStatus,
    penaltyReason: reasons.length > 0 ? reasons.join(' & ') : null,
  };
}

export function parsePersistedOccurrenceCount(
  val: string | number | null | undefined
): number | null {
  if (val === null || val === undefined) return null;
  const raw = String(val).trim();
  if (!raw || raw === '-') return null;
  if (raw.includes('/')) {
    const parsed = Number(raw.split('/')[0]);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function stripPenaltyTagsFromDetail(detail: string | null | undefined): string {
  if (!detail) return '';
  return String(detail)
    .replace(/\s*\[LATE(?:\s+[^\]]*)?\]/gi, '')
    .replace(/\s*\[EARLY EXIT(?:\s+[^\]]*)?\]/gi, '')
    .replace(/\s*\[[^\]]*-\s*Late Penalty[^\]]*\]/gi, '')
    .replace(/\s*\[[^\]]*-\s*Early Exit Penalty[^\]]*\]/gi, '')
    .replace(/\s*\[[^\]]*-\s*Exceeded Late Limit\]/gi, '')
    .replace(/\s*\[[^\]]*-\s*Exceeded Early Exit Limit\]/gi, '')
    .replace(/\s*\[[^\]]*-\s*Penalty Applied\]/gi, '')
    .replace(/\s*\[Late Occurrence Cycle Hit[^\]]*\]/gi, '')
    .replace(/\s*\[Early Exit Occurrence Cycle Hit[^\]]*\]/gi, '')
    .replace(/\s+\|\s+Notes:\s*$/gi, '')
    .trim();
}

/**
 * Shared payroll late-penalty resolver that prevents double deduction when
 * attendance records have already been converted to HALF_DAY / ABSENT.
 */
export function resolvePayrollLatePenaltySummary(params: {
  lateRule: any;
  lateCount: number;
  earlyExitCount: number;
  dailyLatePenaltyDeductions: number;
  hasEvaluatedPenaltyTracking: boolean;
  lateDates?: string[];
  earlyExitDates?: string[];
}): {
  latePenaltyDays: number;
  additionalDeduction: number;
  penaltyDetails: string[];
} {
  const {
    lateRule,
    lateCount,
    earlyExitCount,
    dailyLatePenaltyDeductions,
    hasEvaluatedPenaltyTracking,
    lateDates = [],
    earlyExitDates = [],
  } = params;

  const alreadyDeducted = round2(dailyLatePenaltyDeductions || 0);
  if (!lateRule) {
    return {
      latePenaltyDays: alreadyDeducted,
      additionalDeduction: 0,
      penaltyDetails: [],
    };
  }

  const maxPermissions = parseInt(lateRule.pr_max_permissions_count) || 0;
  const penaltyDaysPerSet = parseFloat(lateRule.pr_permission_penalty_days) || 0;
  const lateThreshold = parseInt(lateRule.pr_late_occurrence_threshold) || 0;
  const earlyThreshold = parseInt(lateRule.pr_early_exit_occurrence_threshold) || 0;
  const lateCycle = lateThreshold > 0 ? maxPermissions + lateThreshold : 0;
  const earlyCycle = earlyThreshold > 0 ? maxPermissions + earlyThreshold : 0;

  let latePenaltyDays = alreadyDeducted;
  let additionalDeduction = 0;

  // If attendance rows already carry continuous occurrence/penalty tracking (or already deducted via HALF_DAY/ABSENT),
  // never deduct a second time in payroll.
  if (!hasEvaluatedPenaltyTracking && alreadyDeducted <= 0 && penaltyDaysPerSet > 0) {
    const lateSets = lateCycle > 0 ? Math.floor((lateCount || 0) / lateCycle) : 0;
    const earlySets = earlyCycle > 0 ? Math.floor((earlyExitCount || 0) / earlyCycle) : 0;
    latePenaltyDays = round2((lateSets + earlySets) * penaltyDaysPerSet);
    additionalDeduction = Math.max(0, round2(latePenaltyDays - alreadyDeducted));
  }

  const penaltyDetails: string[] = [];
  if (latePenaltyDays > 0) {
    penaltyDetails.push(
      `Penalty: ${latePenaltyDays} day(s) (Late: ${lateCount}, Early Exit: ${earlyExitCount}, Max free: ${maxPermissions}). ${
        alreadyDeducted > 0
          ? `(${alreadyDeducted} day(s) already deducted in attendance records)`
          : ''
      }`.trim()
    );
    if (lateDates.length > 0) {
      penaltyDetails.push(`Late Dates (${lateDates.length}): ${lateDates.join(', ')}`);
    }
    if (earlyExitDates.length > 0) {
      penaltyDetails.push(
        `Early Exit Dates (${earlyExitDates.length}): ${earlyExitDates.join(', ')}`
      );
    }
  }

  return {
    latePenaltyDays,
    additionalDeduction,
    penaltyDetails,
  };
}

export type PenaltyDemotionRowLike =
  | {
      status?: string | null;
      pr_status?: string | null;
      pr_penalty_days?: number | string | null;
      attendanceDetail?: string | null;
      pr_attendance_detail?: string | null;
    }
  | Record<string, any>;

/**
 * Returns true when an attendance row's status (`HALF_DAY` or `ABSENT`) was
 * already demoted by a late / early-exit / permission penalty rule and must not
 * be re-promoted back to `PRESENT` or `HALF_DAY` based on raw worked hours.
 */
export function hasAttendancePenaltyDemotion(row: PenaltyDemotionRowLike): boolean {
  const statusUpper = String(row.status ?? row.pr_status ?? '')
    .toUpperCase()
    .trim();
  if (statusUpper !== 'HALF_DAY' && statusUpper !== 'ABSENT') {
    return false;
  }
  if (Number(row.pr_penalty_days || 0) > 0) {
    return true;
  }
  const detail = String(row.attendanceDetail ?? row.pr_attendance_detail ?? '');
  return /Late Penalty|Early Exit Penalty|Exceeded Late Limit|Exceeded Early Exit Limit|Permission Limit Exceeded/i.test(
    detail
  );
}
