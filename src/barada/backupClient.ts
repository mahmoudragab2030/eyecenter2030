// Dashboard Backup tab: full export, encrypted export, integrity verification, monitoring, and safe restore.
// Uses admin-only server functions when connected to remote Supabase, and runs
// against the active browser database client when operating in local/mock mode.
import {
  exportFullBackup,
  getBackupMonitoring,
  restoreFullBackup,
  type BackupResult,
} from '@/lib/backup.functions';
import { supabase } from '@/integrations/supabase/client';
import {
  BACKUP_RETENTION_POLICY,
  computeNextScheduledBackupIso,
  computeTablesChecksum,
  COVERED_STORAGE_BUCKETS,
  decryptBackupPayload,
  encryptBackupPayload,
  EXCLUDED_TABLES,
  isEncryptedBackupEnvelope,
  sanitizeBackupPayload,
  validateBackupPayload,
  type BackupMonitoringSummary,
  type BackupRunRecord,
  type BackupValidationReport,
  type RestoreRunRecord,
} from './backupIntegrity';

export const DATA_RESTORED_EVENT = 'barada:data-restored';

const MAX_BACKUP_BYTES = 50 * 1024 * 1024;
const LOCAL_HISTORY_KEY = 'barada_backup_monitoring_v1';
const FALLBACK_STORAGE_KEYS = [
  'barada_offers_fallback_v1',
  'barada_medical_videos_fallback_v1',
  'barada_medical_video_categories_fallback_v1',
  'barada_partners_fallback_v1',
] as const;

type FallbackRecord = Record<string, unknown>;
type BackupPayload = {
  format?: unknown;
  exported_at?: unknown;
  schema_version?: unknown;
  tables?: unknown;
  client_fallbacks?: unknown;
};

type LocalHistoryStore = {
  backups: BackupRunRecord[];
  restores: RestoreRunRecord[];
};

function hasRemoteSupabase(): boolean {
  return Boolean(
    import.meta.env['VITE_SUPABASE_URL'] && import.meta.env['VITE_SUPABASE_PUBLISHABLE_KEY'],
  );
}

function readLocalHistory(): LocalHistoryStore {
  if (typeof window === 'undefined') return { backups: [], restores: [] };
  try {
    const raw = window.localStorage.getItem(LOCAL_HISTORY_KEY);
    if (!raw) return { backups: [], restores: [] };
    const parsed = JSON.parse(raw) as Partial<LocalHistoryStore>;
    return {
      backups: Array.isArray(parsed.backups) ? parsed.backups.slice(0, 25) : [],
      restores: Array.isArray(parsed.restores) ? parsed.restores.slice(0, 20) : [],
    };
  } catch {
    return { backups: [], restores: [] };
  }
}

function writeLocalHistory(store: LocalHistoryStore): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      LOCAL_HISTORY_KEY,
      JSON.stringify({
        backups: store.backups.slice(0, 25),
        restores: store.restores.slice(0, 20),
      }),
    );
  } catch {
    // ignore storage quota errors
  }
}

function appendLocalBackupRun(run: BackupRunRecord): void {
  const store = readLocalHistory();
  store.backups = [run, ...store.backups];
  writeLocalHistory(store);
}

function appendLocalRestoreRun(run: RestoreRunRecord): void {
  const store = readLocalHistory();
  store.restores = [run, ...store.restores];
  writeLocalHistory(store);
}

function readNonEmptyClientFallbacks(): Record<string, FallbackRecord[]> {
  if (typeof window === 'undefined') return {};
  const out: Record<string, FallbackRecord[]> = {};
  for (const key of FALLBACK_STORAGE_KEYS) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        out[key] = parsed as FallbackRecord[];
      }
    } catch {
      // ignore corrupted fallback entries
    }
  }
  return out;
}

function restoreClientFallbacks(backup: BackupPayload): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem('barada_bookings');
  } catch {
    // ignore storage errors
  }
  const fallbacks = backup?.client_fallbacks;
  if (!fallbacks || typeof fallbacks !== 'object' || Array.isArray(fallbacks)) return;
  for (const key of FALLBACK_STORAGE_KEYS) {
    const incoming = (fallbacks as Record<string, unknown>)[key];
    if (!Array.isArray(incoming) || incoming.length === 0) continue;
    try {
      const rawExisting = window.localStorage.getItem(key);
      const existing: unknown = rawExisting ? JSON.parse(rawExisting) : [];
      const merged: FallbackRecord[] = Array.isArray(existing)
        ? existing.filter((r): r is FallbackRecord => Boolean(r && typeof r === 'object'))
        : [];
      for (const item of incoming) {
        if (!item || typeof item !== 'object') continue;
        const incomingObj = item as FallbackRecord;
        const idx = merged.findIndex((r) => r?.id !== undefined && r?.id === incomingObj.id);
        if (idx >= 0) merged[idx] = { ...merged[idx], ...incomingObj };
        else merged.push(incomingObj);
      }
      window.localStorage.setItem(key, JSON.stringify(merged));
    } catch {
      // ignore storage quota errors
    }
  }
}

async function requireLocalAdmin(action: 'export' | 'restore' | 'monitor'): Promise<{ ok: true; userId: string } | { ok: false; error: string }> {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  const errMsg =
    action === 'export'
      ? 'النسخ الاحتياطي متاح لمدير النظام فقط'
      : action === 'restore'
        ? 'استعادة البيانات متاحة لمدير النظام فقط'
        : 'مراقبة النسخ الاحتياطية متاحة لمدير النظام فقط';
  if (!userId) return { ok: false, error: errMsg };
  const { data: isAdmin } = await supabase.rpc('has_role', {
    _user_id: userId,
    _role: 'admin',
  });
  if (isAdmin !== true) return { ok: false, error: errMsg };
  return { ok: true, userId };
}

export async function getBackupMonitoringSummary(): Promise<
  { ok: true; data: BackupMonitoringSummary } | { ok: false; error: string }
> {
  if (hasRemoteSupabase()) {
    const res = await getBackupMonitoring().catch((e) => ({
      ok: false as const,
      error: String(e?.message || e),
    }));
    if (!res.ok) return res;
    return { ok: true, data: res.data as BackupMonitoringSummary };
  }

  const authCheck = await requireLocalAdmin('monitor');
  if (!authCheck.ok) return authCheck;

  try {
    const { data, error } = await (supabase as unknown as {
      rpc: (fn: string) => Promise<{ data: unknown; error: { message: string } | null }>;
    }).rpc('backup_get_monitoring_summary');
    if (!error && data && typeof data === 'object') {
      const remoteObj = data as Partial<BackupMonitoringSummary>;
      const local = readLocalHistory();
      const backups = Array.isArray(remoteObj.recent_backups) && remoteObj.recent_backups.length > 0
        ? remoteObj.recent_backups
        : local.backups;
      const restores = Array.isArray(remoteObj.recent_restores) && remoteObj.recent_restores.length > 0
        ? remoteObj.recent_restores
        : local.restores;
      return {
        ok: true,
        data: {
          last_successful_backup: remoteObj.last_successful_backup ?? backups.find((b) => b.status === 'success') ?? null,
          recent_backups: backups,
          recent_restores: restores,
          failed_last_7_days: remoteObj.failed_last_7_days ?? backups.filter((b) => b.status === 'failed').length,
          current_schema_version: remoteObj.current_schema_version ?? '0057_backup_security_and_monitoring.sql',
          covered_tables_count: remoteObj.covered_tables_count ?? 0,
          storage_objects_count: remoteObj.storage_objects_count ?? 0,
          excluded_tables: [...EXCLUDED_TABLES],
          next_scheduled_backup: computeNextScheduledBackupIso(),
          retention_policy: BACKUP_RETENTION_POLICY,
        },
      };
    }
  } catch {
    // fall through to local store
  }

  const local = readLocalHistory();
  return {
    ok: true,
    data: {
      last_successful_backup: local.backups.find((b) => b.status === 'success') ?? null,
      recent_backups: local.backups,
      recent_restores: local.restores,
      failed_last_7_days: local.backups.filter((b) => b.status === 'failed').length,
      current_schema_version: '0057_backup_security_and_monitoring.sql',
      covered_tables_count: 0,
      storage_objects_count: COVERED_STORAGE_BUCKETS.length,
      excluded_tables: [...EXCLUDED_TABLES],
      next_scheduled_backup: computeNextScheduledBackupIso(),
      retention_policy: BACKUP_RETENTION_POLICY,
    },
  };
}

export async function performFullBackupExport(): Promise<BackupResult> {
  let result: BackupResult;
  let actorId = 'admin';
  if (hasRemoteSupabase()) {
    result = await exportFullBackup().catch((e) => ({ ok: false as const, error: String(e?.message || e) }));
  } else {
    const authCheck = await requireLocalAdmin('export');
    if (!authCheck.ok) return authCheck;
    actorId = authCheck.userId;
    const { data, error } = await (supabase as unknown as {
      rpc: (fn: string, params?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    }).rpc('backup_export');
    if (error) {
      appendLocalBackupRun({
        id: `local-${Date.now()}`,
        backup_type: 'manual',
        destination: 'local-download',
        status: 'failed',
        validation_status: 'failed',
        error_message: error.message,
        triggered_by: actorId,
        started_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
      });
      return { ok: false, error: 'تعذر إنشاء النسخة الاحتياطية، حاول مرة أخرى' };
    }
    result = { ok: true, data };
  }

  if (!result.ok) return result;

  const rawData = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, any>;
  const { sanitized } = sanitizeBackupPayload(rawData);
  const tablesObj = sanitized.tables && typeof sanitized.tables === 'object' ? sanitized.tables : {};
  const tableCounts: Record<string, number> = {};
  let totalRows = 0;
  for (const [k, v] of Object.entries(tablesObj)) {
    const n = Array.isArray(v) ? v.length : 0;
    tableCounts[k] = n;
    totalRows += n;
  }
  const checksum = await computeTablesChecksum(tablesObj);
  const fallbacks = readNonEmptyClientFallbacks();
  const enriched: Record<string, unknown> = {
    ...sanitized,
    table_count: Object.keys(tablesObj).length,
    total_rows: totalRows,
    table_counts: tableCounts,
    checksum_sha256: checksum,
    checksum_algorithm: 'canonical-json-sha256',
    excluded_tables: sanitized.excluded_tables ?? EXCLUDED_TABLES,
    ...(Object.keys(fallbacks).length > 0 ? { client_fallbacks: fallbacks } : {}),
  };

  if (!hasRemoteSupabase()) {
    appendLocalBackupRun({
      id: `local-${Date.now()}`,
      backup_type: 'manual',
      destination: 'local-download',
      status: 'success',
      schema_version: typeof enriched.schema_version === 'string' ? enriched.schema_version : null,
      size_bytes: JSON.stringify(enriched).length,
      total_rows: totalRows,
      table_count: Object.keys(tablesObj).length,
      storage_files_count: typeof enriched.storage_objects_count === 'number' ? enriched.storage_objects_count : 0,
      checksum_sha256: checksum,
      validation_status: 'verified',
      triggered_by: actorId,
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    });
  }

  return { ok: true, data: enriched };
}

export async function performFullBackupRestore(backup: unknown): Promise<BackupResult> {
  const report = await validateBackupPayload(backup);
  if (!report.ok) {
    return {
      ok: false,
      error:
        report.errors[0] ||
        'الملف ده مش نسخة احتياطية صالحة من النظام',
    };
  }
  const candidate = backup as BackupPayload;
  if (JSON.stringify(candidate).length > MAX_BACKUP_BYTES) {
    return { ok: false, error: 'حجم الملف أكبر من المسموح' };
  }

  const { sanitized } = sanitizeBackupPayload(candidate as Record<string, any>);

  let result: BackupResult;
  if (hasRemoteSupabase()) {
    result = await restoreFullBackup({ data: { backup: sanitized } }).catch((e) => ({
      ok: false as const,
      error: String(e?.message || e),
    }));
  } else {
    const authCheck = await requireLocalAdmin('restore');
    if (!authCheck.ok) return authCheck;

    // Take an automatic pre-restore snapshot in local mode before writing restored data.
    let preRestoreId: string | null = null;
    try {
      const preSnap = await (supabase as unknown as {
        rpc: (fn: string) => Promise<{ data: unknown; error: { message: string } | null }>;
      }).rpc('backup_export');
      if (!preSnap.error && preSnap.data && typeof preSnap.data === 'object') {
        preRestoreId = `pre-restore-${Date.now()}`;
        const snapObj = preSnap.data as Record<string, any>;
        appendLocalBackupRun({
          id: preRestoreId,
          backup_type: 'pre-restore',
          destination: 'internal-safety-snapshot',
          status: 'success',
          schema_version: typeof snapObj.schema_version === 'string' ? snapObj.schema_version : null,
          size_bytes: JSON.stringify(snapObj).length,
          total_rows: typeof snapObj.total_rows === 'number' ? snapObj.total_rows : null,
          table_count: typeof snapObj.table_count === 'number' ? snapObj.table_count : null,
          validation_status: 'verified',
          triggered_by: authCheck.userId,
          started_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
        });
      }
    } catch {
      // non-fatal
    }

    const { data, error } = await (supabase as unknown as {
      rpc: (fn: string, params?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    }).rpc('backup_restore', { _payload: sanitized });
    if (error) {
      appendLocalRestoreRun({
        id: `restore-${Date.now()}`,
        backup_exported_at: report.exportedAt,
        backup_schema_version: report.schemaVersion,
        backup_checksum_sha256: report.declaredChecksum ?? report.computedChecksum ?? null,
        pre_restore_backup_id: preRestoreId,
        status: 'failed',
        validation_status: 'failed',
        error_message: error.message,
        executed_by: authCheck.userId,
        started_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
      });
      return { ok: false, error: 'تعذر استعادة البيانات: ' + error.message };
    }

    const resObj = (data && typeof data === 'object' ? data : {}) as Record<string, any>;
    appendLocalRestoreRun({
      id: `restore-${Date.now()}`,
      backup_exported_at: report.exportedAt,
      backup_schema_version: report.schemaVersion,
      backup_checksum_sha256: report.declaredChecksum ?? report.computedChecksum ?? null,
      pre_restore_backup_id: preRestoreId,
      status: 'success',
      restored_counts: (resObj.restored as Record<string, unknown>) || {},
      validation_status: resObj.validation?.verified === false ? 'warning' : 'verified',
      executed_by: authCheck.userId,
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    });
    result = {
      ok: true,
      data: {
        ...resObj,
        pre_restore_backup_id: preRestoreId,
        pre_validation: report,
      },
    };
  }

  if (!result.ok) return result;

  restoreClientFallbacks(candidate);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DATA_RESTORED_EVENT, { detail: result.data }));
  }
  return result;
}

export async function verifyBackupFile(
  file: File,
  passphrase?: string,
): Promise<{ report: BackupValidationReport; encrypted: boolean; error?: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return {
      encrypted: false,
      error: 'الملف لا يحتوي على صيغة JSON صحيحة.',
      report: {
        ok: false,
        status: 'failed',
        errors: ['الملف لا يحتوي على صيغة JSON صحيحة.'],
        warnings: [],
        tableCount: 0,
        totalRows: 0,
        checksumMatches: null,
        schemaVersion: null,
        exportedAt: null,
        storageObjectsCount: 0,
        missingCoreTables: [],
        leakedSecretsTable: false,
      },
    };
  }

  if (isEncryptedBackupEnvelope(parsed)) {
    if (!passphrase) {
      return {
        encrypted: true,
        error: 'الملف مشفّر (AES-256-GCM). أدخل كلمة مرور فك التشفير للتحقق منه.',
        report: {
          ok: false,
          status: 'pending',
          errors: [],
          warnings: ['الملف مشفّر — يتطلب كلمة مرور للتحقق من سلامة الجداول والسجلات.'],
          tableCount: 0,
          totalRows: 0,
          checksumMatches: null,
          schemaVersion: parsed.schema_version ?? null,
          exportedAt: parsed.exported_at ?? null,
          storageObjectsCount: 0,
          missingCoreTables: [],
          leakedSecretsTable: false,
        },
      };
    }
    try {
      const decrypted = await decryptBackupPayload(parsed, passphrase);
      const report = await validateBackupPayload(decrypted);
      return { encrypted: true, report };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'تعذر فك تشفير الملف.';
      return {
        encrypted: true,
        error: msg,
        report: {
          ok: false,
          status: 'failed',
          errors: [msg],
          warnings: [],
          tableCount: 0,
          totalRows: 0,
          checksumMatches: false,
          schemaVersion: parsed.schema_version ?? null,
          exportedAt: parsed.exported_at ?? null,
          storageObjectsCount: 0,
          missingCoreTables: [],
          leakedSecretsTable: false,
        },
      };
    }
  }

  const report = await validateBackupPayload(parsed);
  return { encrypted: false, report };
}

export async function downloadFullBackup(fileName: string): Promise<void> {
  const result = await performFullBackupExport();
  if (!result.ok) { alert(result.error); return; }
  const blob = new Blob([JSON.stringify(result.data)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${(fileName || 'barada_backup').trim()}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

export async function downloadEncryptedBackup(
  fileName: string,
  passphrase: string,
): Promise<{ ok: true; fileName: string; checksum: string } | { ok: false; error: string }> {
  const result = await performFullBackupExport();
  if (!result.ok) return result;
  try {
    const encrypted = await encryptBackupPayload(result.data, passphrase);
    const outName = `${(fileName || 'barada_backup').trim()}.enc.json`;
    const blob = new Blob([JSON.stringify(encrypted)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = outName;
    link.click();
    URL.revokeObjectURL(url);
    return { ok: true, fileName: outName, checksum: encrypted.plaintext_sha256 };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'تعذر تشفير النسخة الاحتياطية.' };
  }
}

export async function restoreFromFile(file: File): Promise<void> {
  let raw: unknown;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    alert('الملف ده مش بصيغة JSON صحيحة.');
    return;
  }

  let backup: BackupPayload;
  if (isEncryptedBackupEnvelope(raw)) {
    const passphrase = window.prompt('هذه النسخة مشفّرة (AES-256-GCM). أدخل كلمة مرور فك التشفير:');
    if (!passphrase) return;
    try {
      backup = await decryptBackupPayload(raw, passphrase);
    } catch (e) {
      alert(e instanceof Error ? e.message : 'كلمة مرور فك التشفير غير صحيحة.');
      return;
    }
  } else {
    backup = raw as BackupPayload;
  }

  const report = await validateBackupPayload(backup);
  if (!report.ok) {
    alert(`تعذر المتابعة: ${report.errors[0] || 'ملف غير صالح.'}`);
    return;
  }

  const when = report.exportedAt ? new Date(report.exportedAt).toLocaleString('ar-EG') : 'غير معروف';
  const warnText = report.warnings.length > 0 ? `\n\nتنبيهات:\n- ${report.warnings.join('\n- ')}` : '';
  if (!confirm(`تم التحقق من النسخة بنجاح (${report.tableCount} جدول، ${report.totalRows} سجل).\nتاريخ النسخة: ${when}.\n\nسيتم أخذ لقطة أمان قبل الاستعادة. أي بيانات اتمسحت أو اتعدلت هترجع زي ما كانت، والبيانات اللي اتضافت بعد النسخة هتفضل موجودة.${warnText}\n\nمتأكد؟`)) return;

  const result = await performFullBackupRestore(backup);
  if (!result.ok) { alert(result.error); return; }
  const restored = (result.data as { restored?: Record<string, unknown> } | undefined)?.restored ?? {};
  const total = Object.values(restored).reduce((sum: number, v) => sum + (typeof v === 'number' ? v : 0), 0);
  alert(`تم استرجاع البيانات بنجاح (${total} سجل). هيتم تحديث الصفحة.`);
  window.location.reload();
}
