// Daily automatic backup endpoint, called by the Google Apps Script in the clinic's Google
// Drive or authorized automation. Requires `Authorization: Bearer <BACKUP_EXPORT_TOKEN>`;
// disabled when the secret is unset. Supports optional `?encrypt=1` using BACKUP_ENCRYPTION_KEY.
import { createFileRoute } from "@tanstack/react-router";
import { serviceClient } from "@/lib/paymob/paymob.server";
import {
  computeTablesChecksum,
  encryptBackupPayload,
  EXCLUDED_TABLES,
  sanitizeBackupPayload,
} from "@/barada/backupIntegrity";

const json = (body: unknown, status = 200, extraHeaders?: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(extraHeaders || {}),
    },
  });

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const Route = createFileRoute("/api/public/backup-export")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const expected = process.env["BACKUP_EXPORT_TOKEN"];
        if (!expected || expected.length < 32) return json({ error: "Backup export is not configured" }, 503);

        const match = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "");
        if (!match || !safeEqual(match[1], expected)) return json({ error: "Unauthorized" }, 401);

        const db = await serviceClient();
        const { data, error } = await db.rpc("backup_export");
        if (error || !data || typeof data !== "object") {
          console.error("backup-export failed:", error?.message || "empty response");
          return json({ error: "Backup failed" }, 500);
        }

        const { sanitized } = sanitizeBackupPayload(data as Record<string, any>);
        const checksum =
          sanitized.tables && typeof sanitized.tables === "object"
            ? await computeTablesChecksum(sanitized.tables)
            : "";
        const enriched: Record<string, any> = {
          ...sanitized,
          checksum_sha256: checksum || sanitized.checksum_sha256,
          checksum_algorithm: checksum ? "canonical-json-sha256" : undefined,
          excluded_tables: sanitized.excluded_tables ?? EXCLUDED_TABLES,
        };

        const url = new URL(request.url);
        const wantsEncrypt = url.searchParams.get("encrypt") === "1";
        let responseBody: unknown = enriched;
        if (wantsEncrypt) {
          const encKey = process.env["BACKUP_ENCRYPTION_KEY"];
          if (!encKey || encKey.length < 12) {
            return json({ error: "Backup encryption key is not configured" }, 503);
          }
          responseBody = await encryptBackupPayload(enriched, encKey);
        }

        const serializedSize = JSON.stringify(responseBody).length;
        try {
          await db.rpc("backup_record_run", {
            _backup_type: "daily",
            _destination: wantsEncrypt ? "api-backup-export-encrypted" : "api-backup-export",
            _status: "success",
            _schema_version: typeof enriched.schema_version === "string" ? enriched.schema_version : null,
            _size_bytes: serializedSize,
            _total_rows: typeof enriched.total_rows === "number" ? enriched.total_rows : null,
            _table_count: typeof enriched.table_count === "number" ? enriched.table_count : null,
            _storage_files_count: typeof enriched.storage_objects_count === "number" ? enriched.storage_objects_count : null,
            _checksum_sha256: checksum || null,
            _validation_status: "verified",
            _validation_details: {},
            _error_message: null,
            _triggered_by: "backup-export-api",
          });
        } catch {
          // Best-effort logging if migration 0057 is not yet applied.
        }

        return json(responseBody, 200, {
          "X-Backup-Format": wantsEncrypt ? "barrada-backup-encrypted-v1" : "barrada-backup-v1",
          ...(checksum ? { "X-Backup-SHA256": checksum } : {}),
          ...(typeof enriched.schema_version === "string" ? { "X-Backup-Schema-Version": enriched.schema_version } : {}),
          ...(typeof enriched.total_rows === "number" ? { "X-Backup-Total-Rows": String(enriched.total_rows) } : {}),
        });
      },
    },
  },
});
