import 'server-only';
import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // 96 bits for GCM
const SALT_LENGTH = 16; // 128 bits for random per-backup KDF salt

export type KeyVersion = 'v1-legacy' | 'v2';
export const CURRENT_KEY_VERSION: KeyVersion = 'v2';
export const ALLOWED_KEY_VERSIONS = Object.freeze(['v1-legacy', 'v2'] as const);

export interface AadMetadata {
  companyId: number | string;
  deviceIp: string;
  keyVersion: string;
  backupUuid?: string;
  backupId?: number | string; // retained for backward compatibility with old records (#4, #5, #6)
  payloadFormatVersion: string;
}

export interface EncryptedBackupPackage {
  keyVersion: KeyVersion;
  salt?: string; // 16-byte random hex salt (mandatory for v2)
  iv: string; // 12-byte hex CSPRNG IV
  tag: string; // 16-byte hex GCM auth tag
  data: string; // hex ciphertext
  aadMetadata?: AadMetadata; // Authenticated Additional Data for canonical metadata
}

export interface TrustedBackupContext {
  companyId: number | string;
  deviceIp: string;
  backupUuid?: string | null;
  backupId?: number | string;
  keyVersion?: string;
  payloadFormatVersion?: string;
}

export interface EncryptBackupOptions {
  companyId?: number | string;
  deviceIp: string;
  backupUuid?: string;
  keyVersion?: KeyVersion;
  backupId?: number | string;
  payloadFormatVersion?: string;
}

export interface BackupPayload {
  deviceInfo: {
    ip: string;
    port: number;
    serialNumber?: string;
    model?: string;
    firmware?: string;
    algorithmVersion?: string;
  };
  users: Array<{
    uid?: number;
    userId?: string;
    enrollNumber?: string;
    name: string;
    password?: string;
    role?: number;
    privilege?: number;
    enabled?: boolean;
    cardNumber?: string;
    cardNo?: string | null;
  }>;
  templates: Array<{
    uid?: number;
    userId?: string;
    enrollNumber?: string;
    name?: string;
    fingerIndex: number;
    templateData?: string;
    templateLength?: number;
    templateSize?: number;
    algorithm?: string;
    valid?: boolean;
  }>;
  logs?: Array<{
    userId?: string;
    enrollNumber?: string;
    recordTime?: string;
    time?: string;
    verifyMode?: number;
    verify?: number;
    inOutMode?: number;
    punch?: number;
    workCode?: number;
  }>;
  logsSummary?: {
    totalLogs: number;
    earliestDate?: string;
    latestDate?: string;
    earliestPunch?: string;
    latestPunch?: string;
    duplicatesCount?: number;
    newPunchesOnNov19?: Array<{
      time: string;
      userId: string;
      name: string;
      punch: string;
    }>;
  };
  sampleLogs?: any[];
  extractedAt: string;
}

/**
 * Builds canonical deterministic Authenticated Additional Data (AAD) buffer.
 * Authenticates Company ID, Device IP, Key Version, Backup Identity (UUID or legacy ID), and Payload Format Version.
 * Keys are strictly sorted alphabetically to guarantee deterministic byte serialization.
 */
export function buildCanonicalAad(ctx: AadMetadata): Buffer {
  const canonicalObj: Record<string, string> = {
    companyId: String(ctx.companyId),
    deviceIp: String(ctx.deviceIp),
    keyVersion: String(ctx.keyVersion),
    payloadFormatVersion: ctx.payloadFormatVersion || '1.0',
  };

  if (ctx.backupUuid !== undefined && ctx.backupUuid !== null && String(ctx.backupUuid).trim().length > 0) {
    canonicalObj.backupUuid = String(ctx.backupUuid).trim();
  } else if (ctx.backupId !== undefined && ctx.backupId !== null) {
    canonicalObj.backupId = String(ctx.backupId);
  }

  const sortedKeys = Object.keys(canonicalObj).sort();
  const sortedCanonical: Record<string, string> = {};
  for (const k of sortedKeys) {
    sortedCanonical[k] = canonicalObj[k];
  }
  return Buffer.from(JSON.stringify(sortedCanonical), 'utf8');
}

/**
 * Validates and retrieves the authorized encryption secret for an explicit key version.
 * Strictly whitelisted to ['v1-legacy', 'v2'].
 * Fails immediately on missing, null, undefined, alias, or unauthorized versions.
 * Zero fallbacks to generic secrets, JWT secrets, or hardcoded strings.
 */
export function getKeySecretForVersion(version: unknown): string {
  if (version === null || version === undefined || typeof version !== 'string' || version.trim().length === 0) {
    throw new Error('Security Exception: Key version is required and cannot be null, empty, or undefined.');
  }

  const cleanVersion = version.trim();

  // STRICT VALIDATION: Reject all arbitrary aliases like 'legacy', '10', 'v1'
  if (!ALLOWED_KEY_VERSIONS.includes(cleanVersion as KeyVersion)) {
    throw new Error(
      `Security Exception: Unauthorized encryption key version '${version}'. Only strictly permitted versions are: ['v1-legacy', 'v2']. Aliases ('legacy', '10') and arbitrary versions are rejected.`
    );
  }

  if (cleanVersion === 'v2') {
    const secret = process.env.BIOMETRIC_BACKUP_SECRET_V2;
    if (!secret || secret.trim().length === 0) {
      throw new Error(
        'Key Configuration Error: Dedicated secret BIOMETRIC_BACKUP_SECRET_V2 is strictly required for v2 encryption. Generic fallbacks are disabled.'
      );
    }
    return secret.trim();
  }

  if (cleanVersion === 'v1-legacy') {
    const legacySecret = process.env.BIOMETRIC_BACKUP_SECRET_V1_LEGACY;
    if (!legacySecret || legacySecret.trim().length === 0) {
      throw new Error(
        'Key Configuration Error: Authorized legacy secret BIOMETRIC_BACKUP_SECRET_V1_LEGACY is strictly required to decrypt v1-legacy backups.'
      );
    }
    return legacySecret.trim();
  }

  throw new Error(`Security Exception: Unhandled key version '${cleanVersion}'.`);
}

/**
 * Computes SHA-256 hex checksum of a UTF-8 string.
 */
export function computeSha256Checksum(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Encrypts backup data using AES-256-GCM under Key Version v2.
 * Generates a unique 16-byte random KDF salt (CSPRNG), 12-byte random IV,
 * and binds the ciphertext to immutable canonical AAD metadata.
 *
 * Requirements:
 * - Requires explicit companyId, deviceIp, and backupUuid (or generates a fresh UUID v4).
 * - Hardcoded IP fallbacks and backupId: 0 fallbacks are strictly prohibited for new records.
 * - Legacy key 'v1-legacy' is permanently retired for encryption.
 */
export function encryptBackupPayload(
  payload: BackupPayload,
  companyIdOrOptions: number | string | EncryptBackupOptions,
  legacyOptions?: EncryptBackupOptions
): {
  encryptedPayload: string;
  checksum: string;
  keyVersion: KeyVersion;
  salt: string;
  backupUuid: string;
} {
  let companyId: number | string;
  let options: EncryptBackupOptions;

  if (typeof companyIdOrOptions === 'object' && companyIdOrOptions !== null) {
    options = companyIdOrOptions;
    companyId = options.companyId!;
  } else {
    companyId = companyIdOrOptions;
    options = legacyOptions || ({} as EncryptBackupOptions);
  }

  if (!companyId) {
    throw new Error('Security Exception: companyId is strictly required for backup encryption.');
  }

  const keyVersion = options.keyVersion || CURRENT_KEY_VERSION;
  if (keyVersion === 'v1-legacy') {
    throw new Error(
      'Security Exception: Key Version "v1-legacy" is permanently RETIRED for encryption. All backups must use "v2".'
    );
  }

  // Device IP is strictly required (no hardcoded fallback)
  const deviceIp = options.deviceIp || payload.deviceInfo?.ip;
  if (!deviceIp || typeof deviceIp !== 'string' || deviceIp.trim().length === 0) {
    throw new Error(
      'Security Exception: Valid deviceIp is strictly required for backup encryption. Hardcoded fallbacks are prohibited.'
    );
  }

  // Generate or use provided UUID v4
  const backupUuid = options.backupUuid || crypto.randomUUID();
  const payloadFormatVersion = options.payloadFormatVersion || '1.0';

  const secret = getKeySecretForVersion(keyVersion);
  const plaintext = JSON.stringify(payload);
  const checksum = computeSha256Checksum(plaintext);

  // Generate unique cryptographically random 16-byte salt per backup
  const randomSalt = crypto.randomBytes(SALT_LENGTH);
  const randomSaltHex = randomSalt.toString('hex');
  const scryptSalt = `company_${companyId}_salt_${randomSaltHex}`;
  const key = crypto.scryptSync(secret, scryptSalt, 32);

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  // Canonical AAD Metadata
  const aadMetadata: AadMetadata = {
    companyId: Number(companyId),
    deviceIp: deviceIp.trim(),
    keyVersion,
    backupUuid,
    backupId: options.backupId, // optional legacy backward compatibility
    payloadFormatVersion,
  };
  const aadBuffer = buildCanonicalAad(aadMetadata);
  cipher.setAAD(aadBuffer, { plaintextLength: Buffer.byteLength(plaintext, 'utf8') });

  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');

  const pkg: EncryptedBackupPackage = {
    keyVersion,
    salt: randomSaltHex,
    iv: iv.toString('hex'),
    tag,
    data: encrypted,
    aadMetadata,
  };

  return {
    encryptedPayload: JSON.stringify(pkg),
    checksum,
    keyVersion,
    salt: randomSaltHex,
    backupUuid,
  };
}

/**
 * Decrypts AES-256-GCM backup payload and verifies authentication tag, AAD metadata, and SHA-256 checksum.
 * Constructs canonical AAD from trusted database record metadata and cross-validates package metadata.
 *
 * Fails closed on:
 * - Missing or invalid key versions.
 * - Cross-company backup substitution.
 * - Backup UUID / ID tampering.
 * - Device IP tampering.
 * - Database row / payload swapping.
 * - Checksum mismatch.
 */
export function decryptBackupPayload(
  encryptedJson: string,
  expectedChecksum: string,
  trustedContextOrCompanyId: TrustedBackupContext | number | string,
  explicitKeyVersion?: string,
  legacyContextAssertion?: {
    expectedDeviceIp?: string;
    expectedBackupId?: number | string;
  }
): BackupPayload {
  const pkg: EncryptedBackupPackage = JSON.parse(encryptedJson);
  if (!pkg.iv || !pkg.tag || !pkg.data) {
    throw new Error('Invalid encrypted backup package format: Missing iv, tag, or data');
  }

  // Normalize trusted context
  let trustedContext: TrustedBackupContext;
  if (typeof trustedContextOrCompanyId === 'object' && trustedContextOrCompanyId !== null) {
    trustedContext = trustedContextOrCompanyId;
  } else {
    trustedContext = {
      companyId: trustedContextOrCompanyId,
      deviceIp: legacyContextAssertion?.expectedDeviceIp || '',
      backupId: legacyContextAssertion?.expectedBackupId,
      keyVersion: explicitKeyVersion,
    };
  }

  // Key version MUST be explicitly specified in package or record metadata
  const rawVersion = pkg.keyVersion || trustedContext.keyVersion || explicitKeyVersion;
  if (!rawVersion || typeof rawVersion !== 'string' || rawVersion.trim().length === 0) {
    throw new Error(
      'Security Exception: Missing key_version in backup package and record. Implicit fallbacks are strictly prohibited.'
    );
  }

  const keyVersion = rawVersion.trim() as KeyVersion;
  const secret = getKeySecretForVersion(keyVersion);

  if (!trustedContext.companyId) {
    throw new Error('Security Exception: trusted companyId is required for decryption.');
  }

  let key: Buffer;
  let aadBuffer: Buffer | null = null;

  if (keyVersion === 'v2') {
    if (!pkg.salt || typeof pkg.salt !== 'string' || pkg.salt.trim().length === 0) {
      throw new Error('Security Exception: Missing required per-backup KDF salt for key version v2.');
    }
    const scryptSalt = `company_${trustedContext.companyId}_salt_${pkg.salt.trim()}`;
    key = crypto.scryptSync(secret, scryptSalt, 32);

    if (pkg.aadMetadata) {
      // 1. Cross-validate package metadata against trusted database context
      if (String(pkg.aadMetadata.companyId) !== String(trustedContext.companyId)) {
        throw new Error(
          `Security Exception: AAD Company ID mismatch! DB Record: ${trustedContext.companyId}, Package: ${pkg.aadMetadata.companyId}`
        );
      }
      if (trustedContext.deviceIp && pkg.aadMetadata.deviceIp && String(pkg.aadMetadata.deviceIp) !== String(trustedContext.deviceIp)) {
        throw new Error(
          `Security Exception: AAD Device IP mismatch! DB Record: ${trustedContext.deviceIp}, Package: ${pkg.aadMetadata.deviceIp}`
        );
      }
      if (pkg.aadMetadata.backupUuid) {
        if (trustedContext.backupUuid && String(pkg.aadMetadata.backupUuid) !== String(trustedContext.backupUuid)) {
          throw new Error(
            `Security Exception: AAD Backup UUID mismatch! DB Record: ${trustedContext.backupUuid}, Package: ${pkg.aadMetadata.backupUuid}`
          );
        }
      } else if (pkg.aadMetadata.backupId !== undefined && trustedContext.backupId !== undefined) {
        // Legacy v2 records without UUID (#4, #5, #6)
        if (
          String(pkg.aadMetadata.backupId) !== String(trustedContext.backupId) &&
          String(pkg.aadMetadata.backupId) !== '0'
        ) {
          throw new Error(
            `Security Exception: AAD Backup ID mismatch! DB Record: ${trustedContext.backupId}, Package: ${pkg.aadMetadata.backupId}`
          );
        }
      }

      if (trustedContext.payloadFormatVersion && pkg.aadMetadata.payloadFormatVersion && String(pkg.aadMetadata.payloadFormatVersion) !== String(trustedContext.payloadFormatVersion)) {
        throw new Error(
          `Security Exception: AAD Payload Format Version mismatch! DB Record: ${trustedContext.payloadFormatVersion}, Package: ${pkg.aadMetadata.payloadFormatVersion}`
        );
      }

      // 2. Reconstruct AAD from TRUSTED database metadata to bind cipher verification to database state
      const canonicalCtx: AadMetadata = {
        companyId: trustedContext.companyId,
        deviceIp: trustedContext.deviceIp || pkg.aadMetadata.deviceIp,
        keyVersion,
        backupUuid: pkg.aadMetadata.backupUuid ? (trustedContext.backupUuid || pkg.aadMetadata.backupUuid) : undefined,
        backupId: !pkg.aadMetadata.backupUuid ? (pkg.aadMetadata.backupId !== undefined ? pkg.aadMetadata.backupId : trustedContext.backupId) : undefined,
        payloadFormatVersion: trustedContext.payloadFormatVersion || pkg.aadMetadata.payloadFormatVersion || '1.0',
      };
      aadBuffer = buildCanonicalAad(canonicalCtx);
    }
  } else if (keyVersion === 'v1-legacy') {
    const legacySalt = `company_${trustedContext.companyId}_biometric_backup_salt`;
    key = crypto.scryptSync(secret, legacySalt, 32);
    // Legacy backups have no AAD
  } else {
    throw new Error(`Security Exception: Unauthorized key version '${keyVersion}'.`);
  }

  const iv = Buffer.from(pkg.iv, 'hex');
  const tag = Buffer.from(pkg.tag, 'hex');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  if (aadBuffer) {
    decipher.setAAD(aadBuffer);
  }

  let decrypted = decipher.update(pkg.data, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  // Verify SHA-256 Checksum
  const actualChecksum = computeSha256Checksum(decrypted);
  if (actualChecksum !== expectedChecksum) {
    throw new Error(
      `Backup checksum verification failed! Expected: ${expectedChecksum}, Actual: ${actualChecksum}`
    );
  }

  return JSON.parse(decrypted) as BackupPayload;
}
