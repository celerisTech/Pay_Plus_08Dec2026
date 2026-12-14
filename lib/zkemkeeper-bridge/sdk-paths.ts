import fs from 'fs';
import path from 'path';

export const ZKEMKEEPER_CLSID = '{00853A19-BD51-419B-9269-2DABE57EB61F}';
export const ZKEMKEEPER_MANIFEST_FILE = 'zkemkeeper.sxs.manifest';
export const ZKEMKEEPER_REQUIRED_DLLS = [
  'zkemkeeper.dll',
  'zkemsdk.dll',
  'commpro.dll',
  'comms.dll',
  'tcpcomm.dll',
  'plcommpro.dll',
  'plcomms.dll',
  'pltcpcomm.dll',
] as const;

function getResourceBaseCandidates(): string[] {
  const bases: string[] = [];
  const envResourcesPath = process.env.PAYPLUS_RESOURCES_PATH;
  const procResourcesPath = (process as { resourcesPath?: string }).resourcesPath;

  for (const base of [envResourcesPath, procResourcesPath]) {
    if (base && base.trim()) {
      bases.push(base.trim());
    }
  }
  return bases;
}

/**
 * Resolves a file inside `lib/<subDir>/<fileName>` across installed Electron
 * (`app.asar.unpacked`, `app`, `standalone`) and dev-mode (`cwd`) layouts.
 */
export function resolveLibSubPath(subDir: string, fileName?: string): string {
  const candidates: string[] = [];

  for (const base of getResourceBaseCandidates()) {
    candidates.push(
      fileName
        ? path.join(base, 'app.asar.unpacked', 'lib', subDir, fileName)
        : path.join(base, 'app.asar.unpacked', 'lib', subDir),
      fileName
        ? path.join(base, 'app', 'lib', subDir, fileName)
        : path.join(base, 'app', 'lib', subDir),
      fileName
        ? path.join(base, 'standalone', 'lib', subDir, fileName)
        : path.join(base, 'standalone', 'lib', subDir),
    );
  }

  candidates.push(
    fileName
      ? path.resolve(process.cwd(), '..', 'app.asar.unpacked', 'lib', subDir, fileName)
      : path.resolve(process.cwd(), '..', 'app.asar.unpacked', 'lib', subDir),
    fileName
      ? path.resolve(process.cwd(), '..', 'app', 'lib', subDir, fileName)
      : path.resolve(process.cwd(), '..', 'app', 'lib', subDir),
    fileName
      ? path.join(process.cwd(), 'lib', subDir, fileName)
      : path.join(process.cwd(), 'lib', subDir),
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return fileName
    ? path.join(process.cwd(), 'lib', subDir, fileName)
    : path.join(process.cwd(), 'lib', subDir);
}

/**
 * Resolves a file under `lib/zkemkeeper-bridge/`.
 */
export function resolveBridgeFilePath(fileName = 'fetch-attendance.ps1'): string {
  return resolveLibSubPath('zkemkeeper-bridge', fileName);
}

/**
 * Resolves the application-relative `lib/zkemkeeper-bridge/sdk` directory.
 */
export function resolveSdkDirectory(): string {
  return resolveLibSubPath(path.join('zkemkeeper-bridge', 'sdk'));
}

/**
 * Resolves a script under `lib/biometric-date-range/`.
 */
export function resolveDateSyncScriptPath(fileName = 'fetch-attendance-date.ps1'): string {
  return resolveLibSubPath('biometric-date-range', fileName);
}

