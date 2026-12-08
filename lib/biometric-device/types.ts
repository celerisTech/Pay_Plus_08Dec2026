// Shared (client + server) types for the Find Device feature.

export type DeviceProtocol = 'auto' | 'zk-tcp' | 'zk-udp' | 'zk-sdk';

export type ConnectionStatus = 'ONLINE' | 'OFFLINE' | 'PORT_OPEN' | 'AUTH_FAILED';

export interface DiscoveredDevice {
  ip: string;
  port: number;
  openPorts: number[];
  mac: string | null;
  status: ConnectionStatus;
  communication: string;
  protocol: DeviceProtocol | null;
  manufacturer: string | null;
  model: string | null;
  serialNumber: string | null;
  firmware: string | null;
  userCount: number | null;
  logCount: number | null;
  lastSync: string | null;
  error: string | null;
}

export interface DeviceInfo {
  ip: string;
  port: number;
  protocol: DeviceProtocol;
  transport: 'tcp' | 'udp' | 'sdk';
  mac: string | null;
  manufacturer: string | null;
  model: string | null;
  deviceName: string | null;
  serialNumber: string | null;
  firmware: string | null;
  platform: string | null;
  fpAlgorithm: string | null;
  deviceTime: string | null;
  authenticated: boolean;
  capacity: {
    users: number | null;
    userCapacity: number | null;
    fingerprints: number | null;
    fingerprintCapacity: number | null;
    faces: number | null;
    faceCapacity: number | null;
    cards: number | null;
    logs: number | null;
    logCapacity: number | null;
  };
}

export interface DeviceUser {
  uid: number;
  userId: string;
  name: string;
  cardNo: string | null;
  hasPassword: boolean;
  hasFingerprint: boolean | null; // null = not reported by this protocol
  fingerprintCount: number | null;
  hasFace: boolean | null;
  privilege: string;
  enabled: boolean;
}

export interface DeviceLog {
  userId: string;
  time: string; // "YYYY-MM-DD HH:mm:ss"
  punch: string | null;
  verify: string | null;
  raw: string | null;
}

export interface DeviceTemplate {
  uid: number;
  userId: string;
  fingerIndex: number;
  templateData: string; // base64 encoded template bytes
  templateLength: number;
  valid?: boolean;
}

export interface InspectResult {
  device: DeviceInfo;
  users: DeviceUser[];
  logs: DeviceLog[];
  templates?: DeviceTemplate[];
  warnings: string[];
  durationMs: number;
}

export type EmployeeIssue =
  | 'NAME_MISMATCH'
  | 'DUPLICATE_DEVICE_ID'
  | 'MISSING_INFO'
  | 'POSSIBLE_DUPLICATE'
  | 'ID_USED_BY_OTHER_COMPANY'
  | 'NON_NUMERIC_ID'
  | 'INACTIVE_EMPLOYEE'
  | 'CODE_MATCH_ONLY';

export type MatchSource = 'MAPPING' | 'EMPLOYEE_ID' | null;

export interface EmployeeComparison {
  userId: string;
  deviceName: string;
  status: 'EXISTING' | 'NEW';
  matchSource: MatchSource;
  employee: { id: number; employeeId: number; code: string | null; name: string; active: boolean } | null;
  suggested: { id: number; employeeId: number; code: string | null; name: string } | null;
  issues: EmployeeIssue[];
  importable: boolean;
}

export type LogStatus = 'NEW' | 'EXISTING' | 'DUPLICATE' | 'INVALID';

export interface LogAnalysisRow {
  index: number;
  status: LogStatus;
  employeeId: number | null;
  reason: string | null;
}

export interface AnalysisResult {
  employees: EmployeeComparison[];
  logs: LogAnalysisRow[];
  summary: {
    existingEmployees: number;
    newEmployees: number;
    mismatches: number;
    newLogs: number;
    newLogsImportable: number;
    existingLogs: number;
    duplicateLogs: number;
    invalidLogs: number;
  };
}

export interface DeviceEventLog {
  id: number;
  createdAt: string;
  ip: string | null;
  port: number | null;
  serial: string | null;
  event: string;
  status: 'SUCCESS' | 'FAILED' | 'INFO';
  message: string;
  createdBy: string | null;
}

export const ZK_DEFAULT_PORT = 4370;

// Ports commonly opened by biometric terminals. Only ZKTeco-protocol devices
// (ZKTeco, eSSL, Realtime, Identix, TimeWatch hardware) can be read; the
// others are reported as "port open" so the user knows a terminal is there.
export const COMMON_BIOMETRIC_PORTS: { port: number; label: string }[] = [
  { port: 4370, label: 'ZKTeco / eSSL / Realtime (ZK protocol)' },
  { port: 4371, label: 'ZK protocol (alternate)' },
  { port: 5005, label: 'eSSL / Realtime (alternate)' },
  { port: 5010, label: 'Anviz' },
  { port: 51211, label: 'Suprema BioStar' },
  { port: 8000, label: 'Hikvision SDK' },
  { port: 80, label: 'HTTP web panel' },
];

export const ZK_PROTOCOL_PORTS = new Set([4370, 4371, 5005]);
