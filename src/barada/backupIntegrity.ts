// Shared backup validation, integrity hashing, AES-256-GCM encryption, and monitoring types.
// Runs identically in the browser, Node.js server functions, and Vitest without external dependencies.

export const BACKUP_FORMAT_V1 = 'barrada-backup-v1' as const;
export const ENCRYPTED_BACKUP_FORMAT_V1 = 'barrada-backup-encrypted-v1' as const;

export const CORE_REQUIRED_TABLES = [
  'bookings',
  'doctors',
  'services',
  'profiles',
] as const;

export const EXCLUDED_TABLES: ReadonlyArray<{ table: string; reason: string }> = [
  {
    table: 'payment_gateway_secrets',
    reason: 'بيانات اعتماد بوابة الدفع المشفرة (Paymob) مستبعدة عمداً من النسخ العادية لمنع تسريب الأسرار.',
  },
];

// All Supabase Storage buckets verified in this repository.
export const COVERED_STORAGE_BUCKETS: ReadonlyArray<{
  id: string;
  label: string;
  sensitivity: 'high' | 'medium' | 'low';
}> = [
  { id: 'emr-attachments', label: 'مرفقات وتقارير الملف الطبي (EMR)', sensitivity: 'high' },
  { id: 'instapay-evidence', label: 'إيصالات الدفع (InstaPay)', sensitivity: 'high' },
  { id: 'hr-documents', label: 'مستندات الموظفين (HR)', sensitivity: 'high' },
  { id: 'partner-contract-documents', label: 'عقود ومستندات شركاء النجاح', sensitivity: 'medium' },
  { id: 'marketing-assets', label: 'ملفات وأصول التسويق', sensitivity: 'low' },
  { id: 'offer-images', label: 'صور العروض الطبية', sensitivity: 'low' },
  { id: 'medical-video-files', label: 'ملفات الفيديو الطبي', sensitivity: 'low' },
  { id: 'medical-video-thumbnails', label: 'الصور المصغرة للفيديوهات', sensitivity: 'low' },
];

export const COVERED_FIREBASE_COLLECTIONS: ReadonlyArray<{
  path: string;
  description: string;
}> = [
  { path: 'users/{userId}', description: 'ملفات مستخدمي Firebase Auth' },
  { path: 'staff_bookmarks/{bookmarkId}', description: 'اختصارات الموظفين داخل لوحة التحكم' },
  { path: 'admins/{adminId}', description: 'سجلات صلاحيات مسؤولي Firebase' },
  { path: 'test/connection', description: 'مستند فحص الاتصال' },
];

export const BACKUP_RETENTION_POLICY = {
  dailyDays: 30,
  weeklyDays: 90,
  monthlyDays: 365,
} as const;

export type BackupType =
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'manual'
  | 'pre-migration'
  | 'pre-restore'
  | 'firebase';

export type BackupStatus = 'pending' | 'success' | 'failed';
export type BackupValidationStatus = 'pending' | 'verified' | 'warning' | 'failed';

export interface StorageBucketManifestEntry {
  id: string;
  name: string;
  public: boolean;
  file_count: number;
  total_bytes: number;
}

export interface BackupEnvelope {
  format: string;
  exported_at?: string;
  schema_version?: string | null;
  applied_migrations?: string[];
  excluded_tables?: Array<{ table: string; reason: string }>;
  table_count?: number;
  total_rows?: number;
  table_counts?: Record<string, number>;
  checksum_sha256?: string;
  storage_objects_count?: number;
  storage_buckets_manifest?: StorageBucketManifestEntry[];
  tables: Record<string, unknown[]>;
  client_fallbacks?: Record<string, Record<string, unknown>[]>;
}

export interface EncryptedBackupEnvelope {
  format: typeof ENCRYPTED_BACKUP_FORMAT_V1;
  cipher: 'AES-256-GCM';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt_b64: string;
  iv_b64: string;
  ciphertext_b64: string;
  plaintext_sha256: string;
  encrypted_at: string;
  schema_version?: string | null;
  exported_at?: string | null;
}

export interface BackupValidationReport {
  ok: boolean;
  status: BackupValidationStatus;
  errors: string[];
  warnings: string[];
  tableCount: number;
  totalRows: number;
  checksumMatches: boolean | null;
  computedChecksum?: string;
  declaredChecksum?: string;
  schemaVersion: string | null;
  exportedAt: string | null;
  storageObjectsCount: number;
  missingCoreTables: string[];
  leakedSecretsTable: boolean;
}

export interface BackupRunRecord {
  id: string;
  backup_type: BackupType;
  destination: string;
  status: BackupStatus;
  schema_version?: string | null;
  size_bytes?: number | null;
  total_rows?: number | null;
  table_count?: number | null;
  storage_files_count?: number | null;
  checksum_sha256?: string | null;
  validation_status?: BackupValidationStatus | null;
  error_message?: string | null;
  triggered_by?: string | null;
  started_at: string;
  completed_at?: string | null;
}

export interface RestoreRunRecord {
  id: string;
  backup_exported_at?: string | null;
  backup_schema_version?: string | null;
  backup_checksum_sha256?: string | null;
  pre_restore_backup_id?: string | null;
  status: BackupStatus;
  restored_counts?: Record<string, unknown>;
  validation_status?: BackupValidationStatus | null;
  error_message?: string | null;
  executed_by?: string | null;
  started_at: string;
  completed_at?: string | null;
}

export interface BackupMonitoringSummary {
  last_successful_backup: BackupRunRecord | null;
  recent_backups: BackupRunRecord[];
  recent_restores: RestoreRunRecord[];
  failed_last_7_days: number;
  current_schema_version: string | null;
  covered_tables_count: number;
  storage_objects_count: number;
  excluded_tables: Array<{ table: string; reason: string }>;
  next_scheduled_backup: string;
  retention_policy: typeof BACKUP_RETENTION_POLICY;
}

export function isEncryptedBackupEnvelope(value: unknown): value is EncryptedBackupEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    v.format === ENCRYPTED_BACKUP_FORMAT_V1 &&
    v.cipher === 'AES-256-GCM' &&
    typeof v.salt_b64 === 'string' &&
    typeof v.iv_b64 === 'string' &&
    typeof v.ciphertext_b64 === 'string'
  );
}

function getSubtleCrypto(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c?.subtle) {
    throw new Error('Web Crypto API is not available in this runtime.');
  }
  return c.subtle;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function computeSha256Hex(text: string): Promise<string> {
  const subtle = getSubtleCrypto();
  const data = new TextEncoder().encode(text);
  const digest = await subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalStringify).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',') + '}';
}

export async function computeTablesChecksum(tables: Record<string, unknown>): Promise<string> {
  return computeSha256Hex(canonicalStringify(tables));
}

/**
 * Strips any accidental plaintext secret table before saving/restoring.
 */
export function sanitizeBackupPayload<T extends { tables?: Record<string, unknown> }>(payload: T): {
  sanitized: T;
  removedTables: string[];
} {
  if (!payload?.tables || typeof payload.tables !== 'object' || Array.isArray(payload.tables)) {
    return { sanitized: payload, removedTables: [] };
  }
  const removedTables: string[] = [];
  const cleanTables: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(payload.tables)) {
    if (key === 'payment_gateway_secrets') {
      removedTables.push(key);
      continue;
    }
    cleanTables[key] = val;
  }
  return {
    sanitized: { ...payload, tables: cleanTables },
    removedTables,
  };
}

/**
 * Validates backup structure, secret exclusion, core tables, row counts, and SHA-256 checksum.
 */
export async function validateBackupPayload(
  candidate: unknown,
  options?: { verifyChecksum?: boolean },
): Promise<BackupValidationReport> {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return {
      ok: false,
      status: 'failed',
      errors: ['الملف لا يحتوي على كائن JSON صالح.'],
      warnings,
      tableCount: 0,
      totalRows: 0,
      checksumMatches: null,
      schemaVersion: null,
      exportedAt: null,
      storageObjectsCount: 0,
      missingCoreTables: [...CORE_REQUIRED_TABLES],
      leakedSecretsTable: false,
    };
  }

  const obj = candidate as Record<string, unknown>;
  if (obj.format !== BACKUP_FORMAT_V1) {
    errors.push(`صيغة الملف غير مدعومة (${String(obj.format ?? 'غير محددة')}). المطلوب: ${BACKUP_FORMAT_V1}.`);
  }

  const rawTables = obj.tables;
  if (!rawTables || typeof rawTables !== 'object' || Array.isArray(rawTables)) {
    errors.push('النسخة الاحتياطية لا تحتوي على قسم البيانات (tables).');
    return {
      ok: false,
      status: 'failed',
      errors,
      warnings,
      tableCount: 0,
      totalRows: 0,
      checksumMatches: null,
      schemaVersion: typeof obj.schema_version === 'string' ? obj.schema_version : null,
      exportedAt: typeof obj.exported_at === 'string' ? obj.exported_at : null,
      storageObjectsCount: 0,
      missingCoreTables: [...CORE_REQUIRED_TABLES],
      leakedSecretsTable: false,
    };
  }

  const tables = rawTables as Record<string, unknown>;
  const tableNames = Object.keys(tables);
  const leakedSecretsTable = Object.prototype.hasOwnProperty.call(tables, 'payment_gateway_secrets');
  if (leakedSecretsTable) {
    errors.push('تم رصد جدول payment_gateway_secrets داخل النسخة — سيتم رفض استعادته لحماية أسرار بوابة الدفع.');
  }

  let totalRows = 0;
  for (const name of tableNames) {
    const val = tables[name];
    if (!Array.isArray(val)) {
      errors.push(`بيانات الجدول "${name}" غير صالحة (ليست مصفوفة سجلات).`);
      continue;
    }
    totalRows += val.length;
    if (
      obj.table_counts &&
      typeof obj.table_counts === 'object' &&
      !Array.isArray(obj.table_counts)
    ) {
      const declaredCount = (obj.table_counts as Record<string, unknown>)[name];
      if (typeof declaredCount === 'number' && declaredCount !== val.length) {
        errors.push(`عدد سجلات الجدول "${name}" غير مطابق (${val.length} بدلاً من ${declaredCount}).`);
      }
    }
  }

  const missingCoreTables = CORE_REQUIRED_TABLES.filter(
    (core) => !Object.prototype.hasOwnProperty.call(tables, core),
  );
  if (missingCoreTables.length > 0) {
    warnings.push(`جداول أساسية غير موجودة في النسخة: ${missingCoreTables.join(', ')}.`);
  }

  const exportedAt = typeof obj.exported_at === 'string' ? obj.exported_at : null;
  if (!exportedAt) {
    warnings.push('النسخة لا تحتوي على طابع زمني (exported_at).');
  } else if (Number.isNaN(Date.parse(exportedAt))) {
    warnings.push('تاريخ إنشاء النسخة (exported_at) غير قياسي.');
  }

  const declaredChecksum = typeof obj.checksum_sha256 === 'string' ? obj.checksum_sha256 : undefined;
  let computedChecksum: string | undefined;
  let checksumMatches: boolean | null = null;
  if (options?.verifyChecksum !== false && declaredChecksum) {
    // Only validate canonical client checksums; SQL jsonb::text checksums use PostgreSQL formatting
    // and are tagged via checksum_algorithm === 'canonical-json-sha256' when generated by JS.
    if (obj.checksum_algorithm === 'canonical-json-sha256') {
      computedChecksum = await computeTablesChecksum(tables);
      checksumMatches = computedChecksum === declaredChecksum;
      if (!checksumMatches) {
        errors.push('فشل التحقق من سلامة النسخة (SHA-256 checksum mismatch) — الملف قد يكون تالفاً أو معدّلاً.');
      }
    } else {
      computedChecksum = await computeTablesChecksum(tables);
      checksumMatches = null;
    }
  }

  const storageObjectsCount =
    typeof obj.storage_objects_count === 'number' && Number.isFinite(obj.storage_objects_count)
      ? obj.storage_objects_count
      : 0;

  const ok = errors.length === 0;
  const status: BackupValidationStatus = !ok
    ? 'failed'
    : warnings.length > 0
      ? 'warning'
      : 'verified';

  return {
    ok,
    status,
    errors,
    warnings,
    tableCount: tableNames.length,
    totalRows,
    checksumMatches,
    computedChecksum,
    declaredChecksum,
    schemaVersion: typeof obj.schema_version === 'string' ? obj.schema_version : null,
    exportedAt,
    storageObjectsCount,
    missingCoreTables,
    leakedSecretsTable,
  };
}

/**
 * Encrypts a JSON backup string using AES-256-GCM + PBKDF2-SHA256 (310,000 iterations).
 */
export async function encryptBackupPayload(
  payload: unknown,
  passphrase: string,
): Promise<EncryptedBackupEnvelope> {
  const cleanPass = passphrase.trim();
  if (cleanPass.length < 12) {
    throw new Error('كلمة مرور التشفير يجب أن تكون 12 حرفاً على الأقل.');
  }
  const subtle = getSubtleCrypto();
  const plainText = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const plainBytes = new TextEncoder().encode(plainText);
  const plaintextSha256 = await computeSha256Hex(plainText);

  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const iterations = 310000;

  const baseKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(cleanPass),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const aesKey = await subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const cipherBuffer = await subtle.encrypt(
    { name: 'AES-GCM', iv: iv as unknown as BufferSource },
    aesKey,
    plainBytes as unknown as BufferSource,
  );

  const meta =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};

  return {
    format: ENCRYPTED_BACKUP_FORMAT_V1,
    cipher: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt_b64: bytesToBase64(salt),
    iv_b64: bytesToBase64(iv),
    ciphertext_b64: bytesToBase64(new Uint8Array(cipherBuffer)),
    plaintext_sha256: plaintextSha256,
    encrypted_at: new Date().toISOString(),
    schema_version: typeof meta.schema_version === 'string' ? meta.schema_version : null,
    exported_at: typeof meta.exported_at === 'string' ? meta.exported_at : null,
  };
}

/**
 * Decrypts and integrity-checks an AES-256-GCM encrypted backup envelope.
 */
export async function decryptBackupPayload(
  envelope: EncryptedBackupEnvelope,
  passphrase: string,
): Promise<BackupEnvelope> {
  if (!isEncryptedBackupEnvelope(envelope)) {
    throw new Error('صيغة الملف المشفر غير صالحة.');
  }
  const cleanPass = passphrase.trim();
  if (!cleanPass) {
    throw new Error('يرجى إدخال كلمة مرور فك التشفير.');
  }
  const subtle = getSubtleCrypto();
  const salt = base64ToBytes(envelope.salt_b64);
  const iv = base64ToBytes(envelope.iv_b64);
  const ciphertext = base64ToBytes(envelope.ciphertext_b64);
  const iterations = Math.max(100000, Number(envelope.iterations) || 310000);

  const baseKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(cleanPass),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const aesKey = await subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );

  let plainBuffer: ArrayBuffer;
  try {
    plainBuffer = await subtle.decrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource },
      aesKey,
      ciphertext as unknown as BufferSource,
    );
  } catch {
    throw new Error('كلمة مرور فك التشفير غير صحيحة أو أن الملف تالف.');
  }

  const plainText = new TextDecoder().decode(plainBuffer);
  if (envelope.plaintext_sha256) {
    const actualSha = await computeSha256Hex(plainText);
    if (actualSha !== envelope.plaintext_sha256) {
      throw new Error('فشل التحقق من سلامة النسخة بعد فك التشفير (SHA-256 mismatch).');
    }
  }

  return JSON.parse(plainText) as BackupEnvelope;
}

/**
 * Next scheduled automatic backup run (00:30 UTC / 02:30 Cairo standard time daily).
 */
export function computeNextScheduledBackupIso(now = new Date()): string {
  const next = new Date(now.getTime());
  next.setUTCHours(0, 30, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next.toISOString();
}

export function classifyBackupTier(date = new Date()): 'monthly' | 'weekly' | 'daily' {
  if (date.getUTCDate() === 1) return 'monthly';
  if (date.getUTCDay() === 5) return 'weekly'; // Friday weekly archive
  return 'daily';
}

export function formatBackupBytes(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
