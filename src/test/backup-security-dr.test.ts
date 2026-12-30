import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKUP_FORMAT_V1,
  COVERED_FIREBASE_COLLECTIONS,
  COVERED_STORAGE_BUCKETS,
  classifyBackupTier,
  computeNextScheduledBackupIso,
  computeTablesChecksum,
  decryptBackupPayload,
  encryptBackupPayload,
  isEncryptedBackupEnvelope,
  sanitizeBackupPayload,
  validateBackupPayload,
} from '@/barada/backupIntegrity';

const ROOT = path.resolve(process.cwd());

async function makeValidBackup(tables: Record<string, unknown[]> = {
  bookings: [{ id: 'b1', patient_name: 'أحمد' }],
  doctors: [{ id: 'd1', name: 'د. محمد' }],
  services: [{ id: 's1', title: 'كشف' }],
  profiles: [{ id: 'p1', role: 'admin' }],
}) {
  const table_counts: Record<string, number> = {};
  let total_rows = 0;
  for (const [k, v] of Object.entries(tables)) {
    table_counts[k] = v.length;
    total_rows += v.length;
  }
  const checksum_sha256 = await computeTablesChecksum(tables);
  return {
    format: BACKUP_FORMAT_V1,
    exported_at: '2026-12-20T01:00:00.000Z',
    schema_version: '0057_backup_security_and_monitoring.sql',
    table_count: Object.keys(tables).length,
    total_rows,
    table_counts,
    checksum_sha256,
    checksum_algorithm: 'canonical-json-sha256',
    storage_objects_count: 12,
    tables,
  };
}

describe('Backup Validation & Integrity Checks', () => {
  it('accepts a valid backup with matching canonical SHA-256 checksum', async () => {
    const backup = await makeValidBackup();
    const report = await validateBackupPayload(backup);
    expect(report.ok).toBe(true);
    expect(report.status).toBe('verified');
    expect(report.checksumMatches).toBe(true);
    expect(report.tableCount).toBe(4);
    expect(report.totalRows).toBe(4);
    expect(report.storageObjectsCount).toBe(12);
    expect(report.errors).toHaveLength(0);
    expect(report.warnings).toHaveLength(0);
  });

  it('rejects a backup when checksum does not match tampered data', async () => {
    const backup = await makeValidBackup();
    backup.tables.bookings = [{ id: 'b1', patient_name: 'معدّل' }];
    const report = await validateBackupPayload(backup);
    expect(report.ok).toBe(false);
    expect(report.status).toBe('failed');
    expect(report.checksumMatches).toBe(false);
    expect(report.errors.some((e) => e.includes('SHA-256'))).toBe(true);
  });

  it('rejects a backup when table_counts mismatches actual row count', async () => {
    const backup = await makeValidBackup();
    backup.table_counts.bookings = 99;
    const report = await validateBackupPayload(backup);
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes('bookings'))).toBe(true);
  });

  it('warns when core tables are missing without hard-failing partial backups', async () => {
    const backup = await makeValidBackup({
      doctors: [{ id: 'd1', name: 'د. محمد' }],
    });
    const report = await validateBackupPayload(backup);
    expect(report.ok).toBe(true);
    expect(report.status).toBe('warning');
    expect(report.missingCoreTables).toEqual(expect.arrayContaining(['bookings', 'services', 'profiles']));
  });

  it('rejects payloads containing payment_gateway_secrets and wrong formats', async () => {
    const leaked = await makeValidBackup({
      bookings: [],
      doctors: [],
      services: [],
      profiles: [],
      payment_gateway_secrets: [{ api_key: 'SECRET' }],
    });
    const leakedReport = await validateBackupPayload(leaked);
    expect(leakedReport.ok).toBe(false);
    expect(leakedReport.leakedSecretsTable).toBe(true);

    const wrongFormat = await validateBackupPayload({ format: 'other-v2', tables: {} });
    expect(wrongFormat.ok).toBe(false);
  });

  it('sanitizes payment_gateway_secrets out of backup payloads', () => {
    const { sanitized, removedTables } = sanitizeBackupPayload({
      format: BACKUP_FORMAT_V1,
      tables: {
        doctors: [{ id: 'd1' }],
        payment_gateway_secrets: [{ secret: 'x' }],
      },
    });
    expect(removedTables).toEqual(['payment_gateway_secrets']);
    expect(sanitized.tables.payment_gateway_secrets).toBeUndefined();
    expect(sanitized.tables.doctors).toHaveLength(1);
  });
});

describe('AES-256-GCM Backup Encryption', () => {
  it('encrypts and decrypts a backup payload cleanly with the right passphrase', async () => {
    const backup = await makeValidBackup();
    const passphrase = 'Strong-Clinic-Backup-Pass-2026!';
    const encrypted = await encryptBackupPayload(backup, passphrase);
    expect(isEncryptedBackupEnvelope(encrypted)).toBe(true);
    expect(encrypted.cipher).toBe('AES-256-GCM');
    expect(encrypted.iterations).toBe(310000);
    expect(encrypted.ciphertext_b64.length).toBeGreaterThan(20);
    expect(JSON.stringify(encrypted)).not.toContain('أحمد');

    const decrypted = await decryptBackupPayload(encrypted, passphrase);
    expect(decrypted.format).toBe(BACKUP_FORMAT_V1);
    expect(decrypted.tables.bookings).toEqual(backup.tables.bookings);
    expect(decrypted.checksum_sha256).toBe(backup.checksum_sha256);
  });

  it('rejects short passphrases, wrong passphrases, and tampered ciphertext', async () => {
    const backup = await makeValidBackup();
    await expect(encryptBackupPayload(backup, 'short')).rejects.toThrow();

    const encrypted = await encryptBackupPayload(backup, 'Valid-Passphrase-123!');
    await expect(decryptBackupPayload(encrypted, 'Wrong-Passphrase-123!')).rejects.toThrow();

    const tampered = {
      ...encrypted,
      ciphertext_b64:
        encrypted.ciphertext_b64.slice(0, -4) +
        (encrypted.ciphertext_b64.endsWith('AAAA') ? 'BBBB' : 'AAAA'),
    };
    await expect(decryptBackupPayload(tampered, 'Valid-Passphrase-123!')).rejects.toThrow();
  });
});

describe('Backup Scheduling, Coverage Constants & Admin Access', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('classifies daily, weekly (Friday UTC), and monthly (1st UTC) tiers accurately', () => {
    expect(classifyBackupTier(new Date('2026-12-01T00:30:00Z'))).toBe('monthly');
    expect(classifyBackupTier(new Date('2026-12-04T00:30:00Z'))).toBe('weekly'); // Friday
    expect(classifyBackupTier(new Date('2026-12-02T00:30:00Z'))).toBe('daily'); // Wednesday
    const nextIso = computeNextScheduledBackupIso(new Date('2026-12-10T01:00:00Z'));
    expect(nextIso).toBe('2026-12-11T00:30:00.000Z');
  });

  it('covers all 8 verified Supabase Storage buckets and 4 Firebase Firestore paths', () => {
    const bucketIds = COVERED_STORAGE_BUCKETS.map((b) => b.id);
    expect(bucketIds).toHaveLength(8);
    expect(bucketIds).toEqual(
      expect.arrayContaining([
        'emr-attachments',
        'instapay-evidence',
        'hr-documents',
        'partner-contract-documents',
        'marketing-assets',
        'offer-images',
        'medical-video-files',
        'medical-video-thumbnails',
      ]),
    );
    expect(COVERED_FIREBASE_COLLECTIONS.map((c) => c.path)).toEqual(
      expect.arrayContaining([
        'users/{userId}',
        'staff_bookmarks/{bookmarkId}',
        'admins/{adminId}',
        'test/connection',
      ]),
    );
  });

  it('enforces admin-only access for monitoring and logs export + pre-restore snapshots', async () => {
    vi.resetModules();
    const [{ supabase }, backupClient] = await Promise.all([
      import('@/integrations/supabase/client'),
      import('@/barada/backupClient'),
    ]);
    const db = supabase as unknown as {
      auth: {
        signInWithPassword: (c: { email: string; password: string }) => Promise<{ error: unknown }>;
        signUp: (c: { email: string; password: string }) => Promise<{ error: unknown }>;
        signOut: () => Promise<{ error: unknown }>;
      };
    };

    // Unauthenticated denied
    expect((await backupClient.getBackupMonitoringSummary()).ok).toBe(false);

    // Non-admin denied
    await db.auth.signUp({ email: 'staff-monitor@barada.test', password: 'Password123!' });
    expect((await backupClient.getBackupMonitoringSummary()).ok).toBe(false);

    // Admin allowed & logs runs
    await db.auth.signOut();
    const signIn = await db.auth.signInWithPassword({ email: 'admin-dr@barada.test', password: 'Password123!' });
    expect(signIn.error).toBeNull();

    const exp = await backupClient.performFullBackupExport();
    expect(exp.ok).toBe(true);
    if (!exp.ok) return;

    const rest = await backupClient.performFullBackupRestore(exp.data);
    expect(rest.ok).toBe(true);
    if (!rest.ok) return;
    expect(rest.data.validation?.verified).toBe(true);
    expect(rest.data.pre_restore_backup_id).toBeTruthy();

    const mon = await backupClient.getBackupMonitoringSummary();
    expect(mon.ok).toBe(true);
    if (!mon.ok) return;
    expect(mon.data.last_successful_backup?.status).toBe('success');
    expect(mon.data.recent_restores.length).toBeGreaterThanOrEqual(1);
    expect(mon.data.recent_backups.some((b) => b.backup_type === 'pre-restore')).toBe(true);
  });
});

describe('Migration & GitHub Actions Disaster Recovery Safeguards', () => {
  it('migration 0057 is additive, enables RLS on ops tables, and excludes payment_gateway_secrets', () => {
    const sql = fs.readFileSync(
      path.join(ROOT, 'drizzle/migrations/0057_backup_security_and_monitoring.sql'),
      'utf8',
    );
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS ops\.backup_runs/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS ops\.restore_runs/i);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toContain('payment_gateway_secrets');
    expect(sql).toMatch(/REVOKE ALL ON TABLE ops\.backup_runs FROM PUBLIC, anon, authenticated/i);
    expect(sql).toMatch(/GRANT .* ON FUNCTION public\.backup_get_monitoring_summary\(\) TO service_role/i);
  });

  it('backup-db.yml enforces least privilege, secret exclusion, encryption, checksums, restore test, and Firebase job', () => {
    const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/backup-db.yml'), 'utf8');
    expect(yml).toContain('contents: read');
    expect(yml).toContain('--exclude-table-data=public.payment_gateway_secrets');
    expect(yml).toContain('openssl enc -aes-256-cbc -pbkdf2');
    expect(yml).toContain('sha256sum');
    expect(yml).toContain('isolated-restore-test');
    expect(yml).toContain('firebase-backup');
    expect(yml).toContain('barrada-backup-${{ needs.backup.outputs.tier }}-${{ needs.backup.outputs.stamp }}');
    expect(yml).toContain('FROM storage.objects;');
    expect(yml).toContain('dest.startsWith(outRoot + path.sep)');
  });

  it('apply-db-migrations.yml scans for destructive SQL, takes pre-migration backup, and uses parameterized mig_name', () => {
    const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/apply-db-migrations.yml'), 'utf8');
    expect(yml).toMatch(/DROP\\s\+TABLE|DROP TABLE/i);
    expect(yml).toContain('--exclude-table-data=public.payment_gateway_secrets');
    expect(yml).toContain('pre-migration');
    expect(yml).toContain('-v mig_name="$name"');
  });

  it('.gitignore blocks sensitive backup archives and service account keys', () => {
    const gi = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
    expect(gi).toContain('*.dump');
    expect(gi).toContain('*.enc.json');
    expect(gi).toContain('barrada-backup-*');
    expect(gi).toContain('firebase-backup-*');
    expect(gi).toContain('*service-account*.json');
  });
});
