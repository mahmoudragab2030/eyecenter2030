-- Additive, backward-compatible migration for the Surgery Operations Register.
-- Preserves all existing public.operations rows, legacy status values ('pending', 'confirmed', 'cancelled'),
-- RLS behavior, patient links, realtime subscriptions, and backup_export() / backup_restore() coverage.

-- ---------------------------------------------------------------------------
-- 1. Optional tracking, follow-up, notes, and actor metadata columns on operations
-- ---------------------------------------------------------------------------
ALTER TABLE public.operations
  ADD COLUMN IF NOT EXISTS tracking_stage TEXT,
  ADD COLUMN IF NOT EXISTS status_reason TEXT,
  ADD COLUMN IF NOT EXISTS postponed_from_date TEXT,
  ADD COLUMN IF NOT EXISTS performed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS followup_date TEXT,
  ADD COLUMN IF NOT EXISTS followup_notes TEXT,
  ADD COLUMN IF NOT EXISTS admin_notes TEXT,
  ADD COLUMN IF NOT EXISTS created_by_user_id UUID,
  ADD COLUMN IF NOT EXISTS created_by_name TEXT,
  ADD COLUMN IF NOT EXISTS updated_by_user_id UUID,
  ADD COLUMN IF NOT EXISTS updated_by_name TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'operations_tracking_stage_chk'
  ) THEN
    ALTER TABLE public.operations
      ADD CONSTRAINT operations_tracking_stage_chk
      CHECK (
        tracking_stage IS NULL
        OR tracking_stage IN (
          'registered',
          'awaiting_confirmation',
          'confirmed',
          'performed',
          'followup',
          'completed',
          'postponed',
          'cancelled'
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_operations_date ON public.operations (date DESC);
CREATE INDEX IF NOT EXISTS idx_operations_status ON public.operations (status);
CREATE INDEX IF NOT EXISTS idx_operations_tracking_stage ON public.operations (tracking_stage);
CREATE INDEX IF NOT EXISTS idx_operations_followup_date
  ON public.operations (followup_date)
  WHERE followup_date IS NOT NULL AND followup_date <> '';

-- ---------------------------------------------------------------------------
-- 2. Granular operation permission helper (backward compatible with manage_operations)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_operation_permission(_uid uuid, _perm text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN _uid IS NULL THEN false
    WHEN public.has_role(_uid, 'admin') THEN true
    ELSE EXISTS (
      SELECT 1
      FROM public.profiles p
      JOIN public.user_roles ur ON ur.user_id = p.user_id
      WHERE p.user_id = _uid
        AND COALESCE(p.is_active, true) = true
        AND p.permissions IS NOT NULL
        AND jsonb_typeof(p.permissions) = 'array'
        AND (
          p.permissions ? _perm
          OR (
            _perm IN ('operations_view_audit')
            AND p.permissions ? 'view_audit_log'
          )
          OR (
            _perm IN (
              'operations_view',
              'operations_create',
              'operations_edit',
              'operations_change_status',
              'operations_view_costs',
              'operations_view_reports',
              'operations_export_reports'
            )
            AND p.permissions ? 'manage_operations'
          )
        )
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.has_operation_permission(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_operation_permission(uuid, text) TO authenticated, service_role;

-- Allow staff explicitly granted operations_delete to delete operations (admins always allowed)
DROP POLICY IF EXISTS "Admin can delete operations" ON public.operations;
CREATE POLICY "Admin can delete operations"
  ON public.operations
  FOR DELETE
  TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR public.has_operation_permission(auth.uid(), 'operations_delete')
  );

-- ---------------------------------------------------------------------------
-- 3. Immutable Operation-Specific Audit Log Table
--    No hard FK cascade to operations so delete records remain permanently.
--    Automatically included in backup_export() / backup_restore() (migration 0057).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.operation_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id UUID,
  patient_id UUID,
  patient_name TEXT,
  surgery_type TEXT,
  actor_user_id UUID DEFAULT auth.uid(),
  actor_name TEXT NOT NULL DEFAULT 'SYSTEM',
  action TEXT NOT NULL CHECK (
    action IN (
      'created',
      'updated',
      'status_changed',
      'stage_changed',
      'postponed',
      'cancelled',
      'followup_updated',
      'reminder_sent',
      'deleted'
    )
  ),
  summary TEXT NOT NULL,
  reason TEXT,
  previous_values JSONB,
  new_values JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS operation_audit_logs_op_created_idx
  ON public.operation_audit_logs (operation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS operation_audit_logs_created_idx
  ON public.operation_audit_logs (created_at DESC);

GRANT SELECT, INSERT ON public.operation_audit_logs TO authenticated;
GRANT ALL ON public.operation_audit_logs TO service_role;
REVOKE UPDATE, DELETE ON public.operation_audit_logs FROM PUBLIC, anon, authenticated;

ALTER TABLE public.operation_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authorized staff read operation_audit_logs" ON public.operation_audit_logs;
CREATE POLICY "Authorized staff read operation_audit_logs"
  ON public.operation_audit_logs
  FOR SELECT
  TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR public.has_operation_permission(auth.uid(), 'operations_view_audit')
  );

DROP POLICY IF EXISTS "Staff insert operation_audit_logs" ON public.operation_audit_logs;
CREATE POLICY "Staff insert operation_audit_logs"
  ON public.operation_audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_staff_or_admin(auth.uid())
    AND (actor_user_id IS NULL OR actor_user_id = auth.uid())
  );

-- Immutability protection: reject UPDATE/DELETE on audit rows
CREATE OR REPLACE FUNCTION public.protect_operation_audit_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'سجل تدقيق العمليات غير قابل للتعديل أو الحذف';
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_operation_audit_immutability ON public.operation_audit_logs;
CREATE TRIGGER trg_protect_operation_audit_immutability
  BEFORE UPDATE OR DELETE ON public.operation_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_operation_audit_immutability();
