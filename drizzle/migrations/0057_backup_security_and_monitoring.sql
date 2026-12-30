-- Backup Security, Integrity Verification, Monitoring & Disaster Recovery Upgrade
-- Non-destructive additive migration (preserves 0000-0056 and all existing clinic records).
--
-- Adds:
--   1. ops.backup_runs   – execution logs for daily/weekly/monthly/manual/pre-migration/pre-restore/firebase backups.
--   2. ops.restore_runs  – audit log for restore operations, pre-restore snapshot link, and post-restore validation.
--   3. Upgraded public.backup_export() with schema_version, applied_migrations, table_counts,
--      total_rows, excluded_tables justification, storage_objects manifest, and SHA-256 checksum.
--      Continues to strictly exclude public.payment_gateway_secrets.
--   4. Upgraded public.backup_restore(jsonb) preserving app_settings cleanup & sequence sync (0030)
--      plus post-restore expected-vs-restored row-count validation summary.
--   5. public.backup_record_run(...), public.backup_record_restore(...), and
--      public.backup_get_monitoring_summary() for admin monitoring (no secrets exposed).

CREATE SCHEMA IF NOT EXISTS ops;

CREATE TABLE IF NOT EXISTS ops.backup_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_type text NOT NULL CHECK (backup_type IN ('daily', 'weekly', 'monthly', 'manual', 'pre-migration', 'pre-restore', 'firebase')),
  destination text NOT NULL DEFAULT 'supabase-rpc',
  status text NOT NULL CHECK (status IN ('pending', 'success', 'failed')),
  schema_version text,
  size_bytes bigint,
  total_rows bigint,
  table_count integer,
  storage_files_count integer,
  checksum_sha256 text,
  validation_status text CHECK (validation_status IN ('pending', 'verified', 'warning', 'failed')),
  validation_details jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  triggered_by text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_ops_backup_runs_started_at ON ops.backup_runs (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_ops_backup_runs_status ON ops.backup_runs (status, backup_type);

CREATE TABLE IF NOT EXISTS ops.restore_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_exported_at text,
  backup_schema_version text,
  backup_checksum_sha256 text,
  pre_restore_backup_id uuid REFERENCES ops.backup_runs(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('pending', 'success', 'failed')),
  restored_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  validation_status text CHECK (validation_status IN ('pending', 'verified', 'warning', 'failed')),
  validation_details jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  executed_by text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_ops_restore_runs_started_at ON ops.restore_runs (started_at DESC);

ALTER TABLE ops.backup_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.restore_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE ops.backup_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE ops.restore_runs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE ops.backup_runs TO service_role;
GRANT ALL ON TABLE ops.restore_runs TO service_role;

-- Enhanced full JSON backup export (backward-compatible with barrada-backup-v1).
-- Strictly excludes public.payment_gateway_secrets (AES-GCM encrypted gateway credentials).
CREATE OR REPLACE FUNCTION public.backup_export()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r record;
  tables jsonb := '{}'::jsonb;
  table_counts jsonb := '{}'::jsonb;
  rows jsonb;
  row_count bigint;
  total_rows bigint := 0;
  table_count integer := 0;
  latest_migration text := NULL;
  migrations_list jsonb := '[]'::jsonb;
  storage_buckets jsonb := '[]'::jsonb;
  storage_objects_count bigint := 0;
  checksum text;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relispartition
      AND c.relname <> 'payment_gateway_secrets'
    ORDER BY c.relname
  LOOP
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb), count(*)::bigint FROM public.%I t', r.relname)
      INTO rows, row_count;
    tables := tables || jsonb_build_object(r.relname, rows);
    table_counts := table_counts || jsonb_build_object(r.relname, row_count);
    total_rows := total_rows + row_count;
    table_count := table_count + 1;
  END LOOP;

  -- Capture applied migration history when ops.applied_migrations exists.
  IF pg_catalog.to_regclass('ops.applied_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT name FROM ops.applied_migrations ORDER BY name DESC LIMIT 1' INTO latest_migration;
    EXECUTE 'SELECT coalesce(jsonb_agg(name ORDER BY name), ''[]''::jsonb) FROM ops.applied_migrations' INTO migrations_list;
  END IF;

  -- Capture Storage bucket & file metadata manifest (file bytes backed up separately by backup-db.yml).
  IF pg_catalog.to_regclass('storage.buckets') IS NOT NULL AND pg_catalog.to_regclass('storage.objects') IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(
      jsonb_build_object(
        'id', b.id,
        'name', b.name,
        'public', b.public,
        'file_count', (SELECT count(*)::bigint FROM storage.objects o WHERE o.bucket_id = b.id),
        'total_bytes', (
          SELECT coalesce(sum(
            CASE
              WHEN (o.metadata ->> 'size') ~ '^[0-9]+$' THEN (o.metadata ->> 'size')::bigint
              ELSE 0
            END
          ), 0)::bigint
          FROM storage.objects o WHERE o.bucket_id = b.id
        )
      ) ORDER BY b.id
    ), '[]'::jsonb)
    INTO storage_buckets
    FROM storage.buckets b;

    SELECT count(*)::bigint INTO storage_objects_count FROM storage.objects;
  END IF;

  checksum := encode(pg_catalog.sha256(convert_to(tables::text, 'UTF8')), 'hex');

  RETURN jsonb_build_object(
    'format', 'barrada-backup-v1',
    'exported_at', now(),
    'schema_version', latest_migration,
    'applied_migrations', migrations_list,
    'excluded_tables', jsonb_build_array(
      jsonb_build_object(
        'table', 'payment_gateway_secrets',
        'reason', 'Encrypted payment gateway credentials must never be exported in ordinary backup archives.'
      )
    ),
    'table_count', table_count,
    'total_rows', total_rows,
    'table_counts', table_counts,
    'checksum_sha256', checksum,
    'storage_objects_count', storage_objects_count,
    'storage_buckets_manifest', storage_buckets,
    'tables', tables
  );
END;
$$;

-- Enhanced restore preserving 0030 behavior plus post-restore row-count verification.
CREATE OR REPLACE FUNCTION public.backup_restore(_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  t record;
  tbl regclass;
  pk text[];
  cols text[];
  col_list text;
  upd_list text;
  n bigint;
  seq_name text;
  summary jsonb := '{}'::jsonb;
  expected_counts jsonb := '{}'::jsonb;
  mismatches jsonb := '[]'::jsonb;
  tables jsonb := _payload -> 'tables';
BEGIN
  IF _payload ->> 'format' IS DISTINCT FROM 'barrada-backup-v1' OR jsonb_typeof(tables) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'ملف النسخة الاحتياطية غير صالح';
  END IF;

  SET LOCAL session_replication_role = replica;

  FOR t IN SELECT key AS name, value AS rows FROM jsonb_each(tables) ORDER BY key LOOP
    tbl := to_regclass(format('public.%I', t.name));
    IF t.name = 'payment_gateway_secrets' OR tbl IS NULL
       OR jsonb_typeof(t.rows) IS DISTINCT FROM 'array' OR jsonb_array_length(t.rows) = 0 THEN
      CONTINUE;
    END IF;

    expected_counts := expected_counts || jsonb_build_object(t.name, jsonb_array_length(t.rows));

    SELECT array_agg(a.attname::text ORDER BY array_position(i.indkey::int2[], a.attnum))
      INTO pk
      FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey::int2[])
      WHERE i.indrelid = tbl AND i.indisprimary;
    IF pk IS NULL THEN
      summary := summary || jsonb_build_object(t.name, 'skipped: no primary key');
      mismatches := mismatches || jsonb_build_array(jsonb_build_object('table', t.name, 'reason', 'no primary key'));
      CONTINUE;
    END IF;

    SELECT array_agg(a.attname::text ORDER BY a.attnum)
      INTO cols
      FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = tbl AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(t.rows) e WHERE e ? a.attname::text);
    IF cols IS NULL OR NOT pk <@ cols THEN
      summary := summary || jsonb_build_object(t.name, 'skipped: columns do not match');
      mismatches := mismatches || jsonb_build_array(jsonb_build_object('table', t.name, 'reason', 'columns do not match'));
      CONTINUE;
    END IF;

    IF t.name = 'app_settings' THEN
      DELETE FROM public.app_settings
      WHERE id::text NOT IN (
        SELECT e ->> 'id'
        FROM jsonb_array_elements(t.rows) e
        WHERE e ? 'id' AND coalesce(e ->> 'id', '') <> ''
      );
    END IF;

    SELECT string_agg(quote_ident(c), ', ') INTO col_list FROM unnest(cols) c;
    SELECT string_agg(format('%I = EXCLUDED.%I', c, c), ', ') INTO upd_list FROM unnest(cols) c WHERE c <> ALL (pk);

    EXECUTE format(
      'INSERT INTO %s (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM jsonb_populate_recordset(NULL::%s, $1) ON CONFLICT (%s) DO %s',
      tbl, col_list, col_list, tbl,
      (SELECT string_agg(quote_ident(c), ', ') FROM unnest(pk) c),
      CASE WHEN upd_list IS NULL THEN 'NOTHING' ELSE 'UPDATE SET ' || upd_list END
    ) USING t.rows;
    GET DIAGNOSTICS n = ROW_COUNT;
    summary := summary || jsonb_build_object(t.name, n);

    IF n <> jsonb_array_length(t.rows) THEN
      mismatches := mismatches || jsonb_build_array(
        jsonb_build_object('table', t.name, 'expected', jsonb_array_length(t.rows), 'restored', n)
      );
    END IF;

    seq_name := pg_catalog.pg_get_serial_sequence(format('public.%I', t.name), 'id');
    IF seq_name IS NOT NULL THEN
      EXECUTE format(
        'SELECT pg_catalog.setval($1, GREATEST(COALESCE(MAX(id), 1), 1), MAX(id) IS NOT NULL) FROM %s',
        tbl
      ) USING seq_name;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'restored', summary,
    'backup_date', _payload ->> 'exported_at',
    'validation', jsonb_build_object(
      'verified', jsonb_array_length(mismatches) = 0,
      'expected_counts', expected_counts,
      'mismatches', mismatches
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.backup_record_run(
  _backup_type text,
  _destination text,
  _status text,
  _schema_version text DEFAULT NULL,
  _size_bytes bigint DEFAULT NULL,
  _total_rows bigint DEFAULT NULL,
  _table_count integer DEFAULT NULL,
  _storage_files_count integer DEFAULT NULL,
  _checksum_sha256 text DEFAULT NULL,
  _validation_status text DEFAULT NULL,
  _validation_details jsonb DEFAULT '{}'::jsonb,
  _error_message text DEFAULT NULL,
  _triggered_by text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO ops.backup_runs (
    backup_type, destination, status, schema_version, size_bytes,
    total_rows, table_count, storage_files_count, checksum_sha256,
    validation_status, validation_details, error_message, triggered_by, completed_at
  ) VALUES (
    CASE WHEN _backup_type IN ('daily', 'weekly', 'monthly', 'manual', 'pre-migration', 'pre-restore', 'firebase') THEN _backup_type ELSE 'manual' END,
    coalesce(nullif(_destination, ''), 'supabase-rpc'),
    CASE WHEN _status IN ('pending', 'success', 'failed') THEN _status ELSE 'failed' END,
    _schema_version,
    _size_bytes,
    _total_rows,
    _table_count,
    _storage_files_count,
    _checksum_sha256,
    CASE WHEN _validation_status IN ('pending', 'verified', 'warning', 'failed') THEN _validation_status ELSE NULL END,
    coalesce(_validation_details, '{}'::jsonb),
    _error_message,
    _triggered_by,
    CASE WHEN _status IN ('success', 'failed') THEN now() ELSE NULL END
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.backup_record_restore(
  _backup_exported_at text,
  _backup_schema_version text,
  _backup_checksum_sha256 text,
  _pre_restore_backup_id uuid,
  _status text,
  _restored_counts jsonb DEFAULT '{}'::jsonb,
  _validation_status text DEFAULT NULL,
  _validation_details jsonb DEFAULT '{}'::jsonb,
  _error_message text DEFAULT NULL,
  _executed_by text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO ops.restore_runs (
    backup_exported_at, backup_schema_version, backup_checksum_sha256,
    pre_restore_backup_id, status, restored_counts,
    validation_status, validation_details, error_message, executed_by, completed_at
  ) VALUES (
    _backup_exported_at,
    _backup_schema_version,
    _backup_checksum_sha256,
    _pre_restore_backup_id,
    CASE WHEN _status IN ('pending', 'success', 'failed') THEN _status ELSE 'failed' END,
    coalesce(_restored_counts, '{}'::jsonb),
    CASE WHEN _validation_status IN ('pending', 'verified', 'warning', 'failed') THEN _validation_status ELSE NULL END,
    coalesce(_validation_details, '{}'::jsonb),
    _error_message,
    _executed_by,
    CASE WHEN _status IN ('success', 'failed') THEN now() ELSE NULL END
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.backup_get_monitoring_summary()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_last_success jsonb;
  v_recent_backups jsonb;
  v_recent_restores jsonb;
  v_failed_count integer := 0;
  v_schema_version text := NULL;
  v_public_table_count integer := 0;
  v_storage_objects_count bigint := 0;
BEGIN
  SELECT to_jsonb(b) INTO v_last_success
  FROM (
    SELECT id, backup_type, destination, status, schema_version, size_bytes,
           total_rows, table_count, storage_files_count, checksum_sha256,
           validation_status, error_message, triggered_by, started_at, completed_at
    FROM ops.backup_runs
    WHERE status = 'success'
    ORDER BY completed_at DESC NULLS LAST, started_at DESC
    LIMIT 1
  ) b;

  SELECT coalesce(jsonb_agg(to_jsonb(b)), '[]'::jsonb) INTO v_recent_backups
  FROM (
    SELECT id, backup_type, destination, status, schema_version, size_bytes,
           total_rows, table_count, storage_files_count, checksum_sha256,
           validation_status, error_message, triggered_by, started_at, completed_at
    FROM ops.backup_runs
    ORDER BY started_at DESC
    LIMIT 20
  ) b;

  SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO v_recent_restores
  FROM (
    SELECT id, backup_exported_at, backup_schema_version, backup_checksum_sha256,
           pre_restore_backup_id, status, restored_counts, validation_status,
           error_message, executed_by, started_at, completed_at
    FROM ops.restore_runs
    ORDER BY started_at DESC
    LIMIT 15
  ) r;

  SELECT count(*)::integer INTO v_failed_count
  FROM ops.backup_runs
  WHERE status = 'failed' AND started_at >= now() - interval '7 days';

  IF pg_catalog.to_regclass('ops.applied_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT name FROM ops.applied_migrations ORDER BY name DESC LIMIT 1' INTO v_schema_version;
  END IF;

  SELECT count(*)::integer INTO v_public_table_count
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
    AND c.relname <> 'payment_gateway_secrets';

  IF pg_catalog.to_regclass('storage.objects') IS NOT NULL THEN
    SELECT count(*)::bigint INTO v_storage_objects_count FROM storage.objects;
  END IF;

  RETURN jsonb_build_object(
    'last_successful_backup', v_last_success,
    'recent_backups', v_recent_backups,
    'recent_restores', v_recent_restores,
    'failed_last_7_days', v_failed_count,
    'current_schema_version', v_schema_version,
    'covered_tables_count', v_public_table_count,
    'storage_objects_count', v_storage_objects_count,
    'excluded_tables', jsonb_build_array(
      jsonb_build_object(
        'table', 'payment_gateway_secrets',
        'reason', 'Encrypted payment gateway credentials excluded from ordinary backups.'
      )
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.backup_export() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_restore(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_record_run(text, text, text, text, bigint, bigint, integer, integer, text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_record_restore(text, text, text, uuid, text, jsonb, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.backup_get_monitoring_summary() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.backup_export() TO service_role;
GRANT EXECUTE ON FUNCTION public.backup_restore(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.backup_record_run(text, text, text, text, bigint, bigint, integer, integer, text, text, jsonb, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.backup_record_restore(text, text, text, uuid, text, jsonb, text, jsonb, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.backup_get_monitoring_summary() TO service_role;
