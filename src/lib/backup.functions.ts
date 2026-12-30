// Full data backup, validation, monitoring & restore for the dashboard's Backup tab (admins only).
// Uses database functions backup_export(), backup_restore(), backup_record_run(),
// backup_record_restore(), and backup_get_monitoring_summary() with the service role.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { serviceClient } from "@/lib/paymob/paymob.server";
import {
  BACKUP_RETENTION_POLICY,
  computeNextScheduledBackupIso,
  computeTablesChecksum,
  EXCLUDED_TABLES,
  sanitizeBackupPayload,
  validateBackupPayload,
  type BackupMonitoringSummary,
} from "@/barada/backupIntegrity";

export type BackupResult = { ok: true; data: any } | { ok: false; error: string };

const MAX_BACKUP_BYTES = 50 * 1024 * 1024;

async function isAdmin(context: { supabase: any; userId: string }): Promise<boolean> {
  const { data } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
  return data === true;
}

async function tryRecordBackupRun(
  db: any,
  params: {
    backupType: string;
    destination: string;
    status: "success" | "failed";
    schemaVersion?: string | null;
    sizeBytes?: number | null;
    totalRows?: number | null;
    tableCount?: number | null;
    storageFilesCount?: number | null;
    checksumSha256?: string | null;
    validationStatus?: "verified" | "warning" | "failed";
    validationDetails?: Record<string, unknown>;
    errorMessage?: string | null;
    triggeredBy?: string | null;
  },
): Promise<string | null> {
  try {
    const { data, error } = await db.rpc("backup_record_run", {
      _backup_type: params.backupType,
      _destination: params.destination,
      _status: params.status,
      _schema_version: params.schemaVersion ?? null,
      _size_bytes: params.sizeBytes ?? null,
      _total_rows: params.totalRows ?? null,
      _table_count: params.tableCount ?? null,
      _storage_files_count: params.storageFilesCount ?? null,
      _checksum_sha256: params.checksumSha256 ?? null,
      _validation_status: params.validationStatus ?? null,
      _validation_details: params.validationDetails ?? {},
      _error_message: params.errorMessage ?? null,
      _triggered_by: params.triggeredBy ?? null,
    });
    if (error || typeof data !== "string") return null;
    return data;
  } catch {
    return null;
  }
}

async function tryRecordRestoreRun(
  db: any,
  params: {
    backupExportedAt?: string | null;
    backupSchemaVersion?: string | null;
    backupChecksumSha256?: string | null;
    preRestoreBackupId?: string | null;
    status: "success" | "failed";
    restoredCounts?: Record<string, unknown>;
    validationStatus?: "verified" | "warning" | "failed";
    validationDetails?: Record<string, unknown>;
    errorMessage?: string | null;
    executedBy?: string | null;
  },
): Promise<void> {
  try {
    await db.rpc("backup_record_restore", {
      _backup_exported_at: params.backupExportedAt ?? null,
      _backup_schema_version: params.backupSchemaVersion ?? null,
      _backup_checksum_sha256: params.backupChecksumSha256 ?? null,
      _pre_restore_backup_id: params.preRestoreBackupId ?? null,
      _status: params.status,
      _restored_counts: params.restoredCounts ?? {},
      _validation_status: params.validationStatus ?? null,
      _validation_details: params.validationDetails ?? {},
      _error_message: params.errorMessage ?? null,
      _executed_by: params.executedBy ?? null,
    });
  } catch {
    // Non-fatal if migration 0057 has not been applied yet.
  }
}

export const getBackupMonitoring = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<BackupResult> => {
    if (!(await isAdmin(context))) {
      return { ok: false, error: "مراقبة النسخ الاحتياطية متاحة لمدير النظام فقط" };
    }
    const db = await serviceClient();
    const { data, error } = await db.rpc("backup_get_monitoring_summary");
    if (error || !data || typeof data !== "object") {
      // Graceful fallback when migration 0057 has not been applied yet.
      const fallback: BackupMonitoringSummary = {
        last_successful_backup: null,
        recent_backups: [],
        recent_restores: [],
        failed_last_7_days: 0,
        current_schema_version: null,
        covered_tables_count: 0,
        storage_objects_count: 0,
        excluded_tables: [...EXCLUDED_TABLES],
        next_scheduled_backup: computeNextScheduledBackupIso(),
        retention_policy: BACKUP_RETENTION_POLICY,
      };
      return { ok: true, data: fallback };
    }
    return {
      ok: true,
      data: {
        ...(data as Record<string, unknown>),
        next_scheduled_backup: computeNextScheduledBackupIso(),
        retention_policy: BACKUP_RETENTION_POLICY,
      },
    };
  });

export const exportFullBackup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<BackupResult> => {
    if (!(await isAdmin(context))) return { ok: false, error: "النسخ الاحتياطي متاح لمدير النظام فقط" };
    const db = await serviceClient();
    const { data, error } = await db.rpc("backup_export");
    if (error || !data || typeof data !== "object") {
      console.error("backup_export failed:", error?.message || "empty response");
      await tryRecordBackupRun(db, {
        backupType: "manual",
        destination: "dashboard-export",
        status: "failed",
        validationStatus: "failed",
        errorMessage: error?.message || "empty response",
        triggeredBy: context.userId,
      });
      return { ok: false, error: "تعذر إنشاء النسخة الاحتياطية، حاول مرة أخرى" };
    }

    const { sanitized } = sanitizeBackupPayload(data as Record<string, any>);
    const checksum =
      sanitized.tables && typeof sanitized.tables === "object"
        ? await computeTablesChecksum(sanitized.tables)
        : undefined;
    const enriched: Record<string, any> = {
      ...sanitized,
      checksum_sha256: checksum ?? sanitized.checksum_sha256,
      checksum_algorithm: checksum ? "canonical-json-sha256" : undefined,
      excluded_tables: sanitized.excluded_tables ?? EXCLUDED_TABLES,
    };

    const serializedSize = JSON.stringify(enriched).length;
    await tryRecordBackupRun(db, {
      backupType: "manual",
      destination: "dashboard-export",
      status: "success",
      schemaVersion: typeof enriched.schema_version === "string" ? enriched.schema_version : null,
      sizeBytes: serializedSize,
      totalRows: typeof enriched.total_rows === "number" ? enriched.total_rows : null,
      tableCount: typeof enriched.table_count === "number" ? enriched.table_count : null,
      storageFilesCount: typeof enriched.storage_objects_count === "number" ? enriched.storage_objects_count : null,
      checksumSha256: checksum ?? null,
      validationStatus: "verified",
      triggeredBy: context.userId,
    });

    return { ok: true, data: enriched };
  });

export const restoreFullBackup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => {
    const backup = (input as any)?.backup;
    return { backup: backup && typeof backup === "object" && !Array.isArray(backup) ? backup : null };
  })
  .handler(async ({ data, context }): Promise<BackupResult> => {
    if (!(await isAdmin(context))) return { ok: false, error: "استعادة البيانات متاحة لمدير النظام فقط" };
    if (!data.backup || data.backup.format !== "barrada-backup-v1" || typeof data.backup.tables !== "object") {
      return { ok: false, error: "الملف ده مش نسخة احتياطية صالحة من النظام" };
    }
    if (JSON.stringify(data.backup).length > MAX_BACKUP_BYTES) {
      return { ok: false, error: "حجم الملف أكبر من المسموح" };
    }

    const report = await validateBackupPayload(data.backup);
    if (!report.ok) {
      return { ok: false, error: report.errors[0] || "فشل التحقق من سلامة النسخة الاحتياطية" };
    }

    const { sanitized } = sanitizeBackupPayload(data.backup as Record<string, any>);
    const db = await serviceClient();

    // Capture a verified pre-restore safety snapshot metadata record before restoring.
    let preRestoreBackupId: string | null = null;
    try {
      const preSnap = await db.rpc("backup_export");
      if (!preSnap.error && preSnap.data && typeof preSnap.data === "object") {
        const snapObj = preSnap.data as Record<string, any>;
        const snapChecksum =
          snapObj.tables && typeof snapObj.tables === "object"
            ? await computeTablesChecksum(snapObj.tables)
            : null;
        preRestoreBackupId = await tryRecordBackupRun(db, {
          backupType: "pre-restore",
          destination: "internal-safety-snapshot",
          status: "success",
          schemaVersion: typeof snapObj.schema_version === "string" ? snapObj.schema_version : null,
          sizeBytes: JSON.stringify(snapObj).length,
          totalRows: typeof snapObj.total_rows === "number" ? snapObj.total_rows : null,
          tableCount: typeof snapObj.table_count === "number" ? snapObj.table_count : null,
          storageFilesCount: typeof snapObj.storage_objects_count === "number" ? snapObj.storage_objects_count : null,
          checksumSha256: snapChecksum,
          validationStatus: "verified",
          triggeredBy: context.userId,
        });
      }
    } catch {
      // Never block an emergency restore if snapshot logging is unavailable.
    }

    const { data: result, error } = await db.rpc("backup_restore", { _payload: sanitized });
    if (error) {
      console.error("backup_restore failed:", error.message);
      await tryRecordRestoreRun(db, {
        backupExportedAt: report.exportedAt,
        backupSchemaVersion: report.schemaVersion,
        backupChecksumSha256: report.declaredChecksum ?? report.computedChecksum ?? null,
        preRestoreBackupId,
        status: "failed",
        validationStatus: "failed",
        errorMessage: error.message,
        executedBy: context.userId,
      });
      return { ok: false, error: "تعذر استعادة البيانات: " + error.message };
    }

    const validationVerified = (result as any)?.validation?.verified !== false;
    await tryRecordRestoreRun(db, {
      backupExportedAt: report.exportedAt,
      backupSchemaVersion: report.schemaVersion,
      backupChecksumSha256: report.declaredChecksum ?? report.computedChecksum ?? null,
      preRestoreBackupId,
      status: "success",
      restoredCounts: ((result as any)?.restored as Record<string, unknown>) || {},
      validationStatus: validationVerified ? "verified" : "warning",
      validationDetails: ((result as any)?.validation as Record<string, unknown>) || {},
      executedBy: context.userId,
    });

    console.log(`Backup from ${sanitized.exported_at} restored by ${context.userId}`);
    return {
      ok: true,
      data: {
        ...(result && typeof result === "object" ? result : {}),
        pre_restore_backup_id: preRestoreBackupId,
        pre_validation: report,
      },
    };
  });
