# Security, Backup & Disaster Recovery Policy

## Backup Coverage & Retention
- **Supabase PostgreSQL (`public` + `ops` + `auth` metadata):**
  - Daily automated backup (`02:30` Cairo time): **30 days** retention.
  - Weekly archive (Fridays): **90 days** retention.
  - Monthly archive (1st of month): **365 days** retention.
  - Pre-migration verified snapshot before every pending migration in `.github/workflows/apply-db-migrations.yml`.
- **Excluded Tables (Documented):**
  - `public.payment_gateway_secrets`: Stores AES-GCM encrypted Paymob gateway credentials. Excluded from both `backup_export()` and `pg_dump` (`--exclude-table-data=public.payment_gateway_secrets`) so credentials never enter ordinary backup archives. Re-enter credentials manually after rebuilding a project from scratch.
- **Supabase Storage Buckets (8 buckets):**
  - `emr-attachments` (patient medical reports & attachments)
  - `instapay-evidence` (payment receipts)
  - `hr-documents` (staff HR documents)
  - `partner-contract-documents` (contracting partner files)
  - `marketing-assets`, `offer-images`, `medical-video-files`, `medical-video-thumbnails`
  - Metadata manifest (`storage-files-manifest.json`) is always captured; file binaries are downloaded when `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` secrets are configured.
- **Firebase (Independent Backup):**
  - Firestore collections: `users`, `staff_bookmarks`, `admins`, `test`.
  - Firebase Authentication users exported separately (encrypted before upload) when `ENABLE_FIREBASE_BACKUP=true`, `GCP_SA_KEY`, `FIREBASE_PROJECT_ID`, and `BACKUP_GCS_BUCKET` are configured.
  - Firebase Storage is not used by this project.

## Encryption & Storage Rules
- Production backups are encrypted with AES-256 (`PBKDF2-SHA256`, 310,000 iterations) before artifact or cloud storage upload (`BACKUP_ENCRYPTION_KEY`).
- In-app browser exports also support optional AES-256-GCM encryption (`.enc.json`).
- Real database backups, dumps, patient files, encryption keys, and service account keys must **never** be committed to Git.

## Disaster Recovery & Restore Checklist
1. Confirm administrator authorization (`admin` role).
2. Verify the archive checksum (`SHA256SUMS`) and structure before restoring.
3. Decrypt using the offline `BACKUP_ENCRYPTION_KEY` (if `.enc` / `.enc.json`).
4. Ensure a fresh pre-restore backup of current production data exists.
5. Restore in an isolated staging database first when performing full `pg_restore` disaster recovery.
6. After restore, verify row counts (`ops.restore_runs`), check `app_settings` & `get_payment_methods`, verify Storage file links, and re-enter Paymob credentials if rebuilding on a new project.
7. Never commit secrets or unencrypted patient records to GitHub.

## Reporting a Security Issue
Report any suspected security vulnerability or backup failure privately to the system administrator immediately. Do not open public issues containing patient records, logs, or credentials.
