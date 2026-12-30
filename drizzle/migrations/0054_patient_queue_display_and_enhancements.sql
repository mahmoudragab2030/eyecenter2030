-- =============================================================================
-- Migration 0054: Patient Queue Management Enhancements & Secure Public Display
-- Strictly additive, idempotent, backward-compatible.
-- Preserves all existing tables, columns (including legacy branch_id), bookings,
-- EMR records, roles, permissions, and historical queue entries.
-- NO DROP / TRUNCATE / RESET.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Expand patient_queue_settings (Singleton row id = 1)
-- ---------------------------------------------------------------------------
ALTER TABLE public.patient_queue_settings
  ADD COLUMN IF NOT EXISTS delay_warning_minutes INTEGER NOT NULL DEFAULT 20
    CHECK (delay_warning_minutes BETWEEN 5 AND 480),
  ADD COLUMN IF NOT EXISTS priority_order_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS display_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS display_welcome_message TEXT NOT NULL DEFAULT 'أهلاً بكم في مركز برادة للعيون — يرجى الانتظار حتى ظهور رقم دوركم',
  ADD COLUMN IF NOT EXISTS display_refresh_seconds INTEGER NOT NULL DEFAULT 10
    CHECK (display_refresh_seconds BETWEEN 5 AND 120),
  ADD COLUMN IF NOT EXISTS display_page_size INTEGER NOT NULL DEFAULT 8
    CHECK (display_page_size BETWEEN 2 AND 20),
  ADD COLUMN IF NOT EXISTS display_page_interval_seconds INTEGER NOT NULL DEFAULT 8
    CHECK (display_page_interval_seconds BETWEEN 3 AND 60),
  ADD COLUMN IF NOT EXISTS display_show_doctor BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS display_show_room BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS display_show_stage BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS display_audio_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS display_voice_announcement BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS display_fullscreen_hint BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS doctor_rooms JSONB NOT NULL DEFAULT '{}'::jsonb;

-- ---------------------------------------------------------------------------
-- 2. Expand patient_queue_entries (Additive columns only)
-- ---------------------------------------------------------------------------
ALTER TABLE public.patient_queue_entries
  ADD COLUMN IF NOT EXISTS room_label TEXT,
  ADD COLUMN IF NOT EXISTS call_count INTEGER NOT NULL DEFAULT 0 CHECK (call_count >= 0),
  ADD COLUMN IF NOT EXISTS last_recalled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS skipped_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS skipped_by_staff_id UUID,
  ADD COLUMN IF NOT EXISTS skipped_by_name TEXT,
  ADD COLUMN IF NOT EXISTS skip_reason TEXT,
  ADD COLUMN IF NOT EXISTS skip_count INTEGER NOT NULL DEFAULT 0 CHECK (skip_count >= 0),
  ADD COLUMN IF NOT EXISTS exam_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS stage_status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (stage_status IN ('pending', 'in_progress', 'completed', 'skipped', 'paused')),
  ADD COLUMN IF NOT EXISTS stage_status_reason TEXT,
  ADD COLUMN IF NOT EXISTS stage_started_at TIMESTAMPTZ,
  -- Staff-only internal clinical preparation tracking (NEVER returned by public display RPC)
  ADD COLUMN IF NOT EXISTS dilation_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dilation_duration_minutes INTEGER CHECK (dilation_duration_minutes IS NULL OR dilation_duration_minutes BETWEEN 1 AND 180),
  ADD COLUMN IF NOT EXISTS clinical_prep_note TEXT;

CREATE INDEX IF NOT EXISTS idx_patient_queue_entries_display
  ON public.patient_queue_entries (queue_date, primary_status, is_called, call_order, queue_number);

-- ---------------------------------------------------------------------------
-- 3. Expand patient_queue_journey_events for complete auditability
-- ---------------------------------------------------------------------------
ALTER TABLE public.patient_queue_journey_events
  ADD COLUMN IF NOT EXISTS stage_status TEXT,
  ADD COLUMN IF NOT EXISTS old_value TEXT,
  ADD COLUMN IF NOT EXISTS new_value TEXT;

DO $$
DECLARE
  _constraint_name text;
BEGIN
  FOR _constraint_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'patient_queue_journey_events'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%event_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.patient_queue_journey_events DROP CONSTRAINT IF EXISTS %I', _constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.patient_queue_journey_events
  ADD CONSTRAINT patient_queue_journey_events_event_type_check
  CHECK (
    event_type IN (
      'status_change',
      'stage_change',
      'called_next',
      'recalled',
      'skipped',
      'priority_change',
      'stage_status_change',
      'correction',
      'note'
    )
  );

-- Extend permission trigger guard for new call/skip/room/stage_status fields without breaking existing staff permissions
CREATE OR REPLACE FUNCTION public.enforce_queue_entry_permissions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF current_setting('session_replication_role', true) = 'replica'
     OR current_setting('app.booking_queue_sync', true) = 'on'
     OR current_setting('app.patient_queue_sync', true) = 'on'
     OR _uid IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.primary_status = 'وصل المريض' AND NOT public.has_queue_permission(_uid, 'queue_mark_arrived') THEN
      RAISE EXCEPTION 'ليس لديك صلاحية تسجيل وصول المريض' USING ERRCODE = '42501';
    ELSIF NEW.primary_status = 'تم إنهاء الزيارة' AND NOT public.has_queue_permission(_uid, 'queue_mark_completed') THEN
      RAISE EXCEPTION 'ليس لديك صلاحية إنهاء الزيارة' USING ERRCODE = '42501';
    ELSIF NEW.primary_status = 'لم يحضر' AND NOT public.has_queue_permission(_uid, 'queue_mark_no_show') THEN
      RAISE EXCEPTION 'ليس لديك صلاحية تسجيل عدم الحضور' USING ERRCODE = '42501';
    ELSIF NEW.primary_status = 'تم إلغاء الزيارة' AND NOT public.has_queue_permission(_uid, 'queue_cancel_visit') THEN
      RAISE EXCEPTION 'ليس لديك صلاحية إلغاء الزيارة' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.primary_status IS DISTINCT FROM OLD.primary_status THEN
    IF OLD.primary_status IN ('تم إنهاء الزيارة', 'لم يحضر', 'تم إلغاء الزيارة') THEN
      IF NOT public.has_queue_permission(_uid, 'queue_correct_status') THEN
        RAISE EXCEPTION 'تعديل الحالة النهائية يتطلب صلاحية تصحيح حالة الانتظار' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.primary_status = 'وصل المريض' THEN
      IF OLD.primary_status = 'وصل المريض' THEN
        RAISE EXCEPTION 'تم تسجيل وصول المريض لهذا الموعد مسبقاً' USING ERRCODE = 'P0001';
      END IF;
      IF NOT public.has_queue_permission(_uid, 'queue_mark_arrived') THEN
        RAISE EXCEPTION 'ليس لديك صلاحية تسجيل وصول المريض' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.primary_status = 'تم إنهاء الزيارة' THEN
      IF NOT public.has_queue_permission(_uid, 'queue_mark_completed') THEN
        RAISE EXCEPTION 'ليس لديك صلاحية إنهاء الزيارة' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.primary_status = 'لم يحضر' THEN
      IF NOT public.has_queue_permission(_uid, 'queue_mark_no_show') THEN
        RAISE EXCEPTION 'ليس لديك صلاحية تسجيل لم يحضر' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.primary_status = 'تم إلغاء الزيارة' THEN
      IF NOT public.has_queue_permission(_uid, 'queue_cancel_visit') THEN
        RAISE EXCEPTION 'ليس لديك صلاحية إلغاء الزيارة' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.primary_status = 'تم الحجز' THEN
      IF NOT public.has_queue_permission(_uid, 'queue_correct_status') THEN
        RAISE EXCEPTION 'ليس لديك صلاحية تصحيح حالة الانتظار' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSIF (
    NEW.current_stage IS DISTINCT FROM OLD.current_stage
    OR NEW.stage_status IS DISTINCT FROM OLD.stage_status
    OR NEW.call_order IS DISTINCT FROM OLD.call_order
    OR NEW.is_called IS DISTINCT FROM OLD.is_called
    OR NEW.call_count IS DISTINCT FROM OLD.call_count
    OR NEW.skip_count IS DISTINCT FROM OLD.skip_count
    OR NEW.priority_level IS DISTINCT FROM OLD.priority_level
    OR NEW.priority_reason IS DISTINCT FROM OLD.priority_reason
  ) THEN
    IF NOT (
      public.has_queue_permission(_uid, 'queue_manage_ordering')
      OR public.has_queue_permission(_uid, 'queue_correct_status')
      OR public.has_queue_permission(_uid, 'queue_mark_arrived')
    ) THEN
      RAISE EXCEPTION 'ليس لديك صلاحية تعديل مرحلة أو ترتيب أو أولوية الانتظار' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Strictly lock down direct anonymous access to queue & patient tables
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public.patient_queue_entries FROM anon;
REVOKE ALL ON TABLE public.patient_queue_journey_events FROM anon;
REVOKE ALL ON TABLE public.patient_queue_settings FROM anon;
REVOKE ALL ON TABLE public.patients FROM anon;

-- ---------------------------------------------------------------------------
-- 5. Helper to convert internal stage into privacy-safe public display label
--    (Never leaks clinical exam details, dilation drops, or medical notes)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.map_queue_stage_to_public_label(_stage text, _is_called boolean)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN COALESCE(_is_called, false) THEN 'جاري النداء'
    WHEN _stage = 'داخل الكشف' THEN 'داخل الكشف'
    WHEN _stage IN ('في انتظار الفحوصات', 'داخل الفحوصات') THEN 'قسم الفحوصات'
    WHEN _stage = 'العودة للطبيب' THEN 'متابعة الدور'
    WHEN _stage = 'تم إنهاء الزيارة' THEN 'مكتمل'
    ELSE 'في الانتظار'
  END;
$$;

REVOKE ALL ON FUNCTION public.map_queue_stage_to_public_label(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.map_queue_stage_to_public_label(text, boolean) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Hardened Public Waiting Display RPC
--    SECURITY DEFINER with fixed search_path = public.
--    Returns ONLY non-PII display data + independent aggregate stats computed
--    from ALL today's entries (never truncated to the displayed page slice).
--    NO patient names, phones, addresses, codes, MRNs, booking IDs, clinical
--    notes, measurements, or dilation timers are ever returned.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_queue_display(
  _limit integer DEFAULT 8,
  _offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Africa/Cairo')::date;
  v_limit integer := LEAST(GREATEST(COALESCE(_limit, 8), 1), 50);
  v_offset integer := GREATEST(COALESCE(_offset, 0), 0);
  v_settings public.patient_queue_settings%ROWTYPE;
  v_has_settings boolean := false;
  v_show_doctor boolean := true;
  v_show_room boolean := true;
  v_show_stage boolean := true;
  v_display_enabled boolean := true;
  v_priority_enabled boolean := true;
  v_doctor_rooms jsonb := '{}'::jsonb;
  v_waiting_count integer := 0;
  v_in_progress_count integer := 0;
  v_completed_count integer := 0;
  v_total_upcoming integer := 0;
  v_current_called jsonb := '[]'::jsonb;
  v_upcoming jsonb := '[]'::jsonb;
BEGIN
  SELECT *
    INTO v_settings
    FROM public.patient_queue_settings
   WHERE id = 1
   LIMIT 1;
  v_has_settings := FOUND;

  IF v_has_settings THEN
    v_display_enabled := COALESCE(v_settings.display_enabled, true);
    v_show_doctor := COALESCE(v_settings.display_show_doctor, true);
    v_show_room := COALESCE(v_settings.display_show_room, true);
    v_show_stage := COALESCE(v_settings.display_show_stage, true);
    v_priority_enabled := COALESCE(v_settings.priority_order_enabled, true);
    v_doctor_rooms := COALESCE(v_settings.doctor_rooms, '{}'::jsonb);
    IF _limit IS NULL THEN
      v_limit := LEAST(GREATEST(COALESCE(v_settings.display_page_size, 8), 2), 20);
    END IF;
  END IF;

  -- Independent aggregate counts across ALL of today's records (never from page slice)
  SELECT
    COUNT(*) FILTER (
      WHERE primary_status = 'وصل المريض'
        AND current_stage IN ('وصل المريض', 'تم التسجيل والاستقبال', 'في انتظار الطبيب', 'في انتظار الفحوصات', 'العودة للطبيب')
    )::integer,
    COUNT(*) FILTER (
      WHERE primary_status = 'وصل المريض'
        AND current_stage IN ('داخل الكشف', 'داخل الفحوصات')
    )::integer,
    COUNT(*) FILTER (
      WHERE primary_status = 'تم إنهاء الزيارة'
    )::integer,
    COUNT(*) FILTER (
      WHERE primary_status = 'وصل المريض'
        AND COALESCE(is_called, false) = false
        AND current_stage IN ('وصل المريض', 'تم التسجيل والاستقبال', 'في انتظار الطبيب', 'في انتظار الفحوصات', 'العودة للطبيب')
    )::integer
  INTO
    v_waiting_count,
    v_in_progress_count,
    v_completed_count,
    v_total_upcoming
  FROM public.patient_queue_entries
  WHERE queue_date = v_today;

  IF v_display_enabled THEN
    -- Currently called turns (ordered by most recently called first)
    SELECT COALESCE(
      jsonb_agg(item ORDER BY called_at_sort DESC NULLS LAST, qn ASC),
      '[]'::jsonb
    )
    INTO v_current_called
    FROM (
      SELECT
        q.called_at AS called_at_sort,
        q.queue_number AS qn,
        jsonb_strip_nulls(
          jsonb_build_object(
            'queue_number', q.queue_number,
            'called_at', q.called_at,
            'call_count', COALESCE(q.call_count, 1),
            'doctor_name', CASE WHEN v_show_doctor THEN q.doctor_name ELSE NULL END,
            'room_label', CASE
              WHEN v_show_room THEN NULLIF(btrim(COALESCE(q.room_label, v_doctor_rooms ->> q.doctor_name, '')), '')
              ELSE NULL
            END,
            'public_stage', CASE
              WHEN v_show_stage THEN public.map_queue_stage_to_public_label(q.current_stage, true)
              ELSE NULL
            END,
            'is_priority', (COALESCE(q.priority_level, 'normal') <> 'normal')
          )
        ) AS item
      FROM public.patient_queue_entries q
      WHERE q.queue_date = v_today
        AND q.primary_status = 'وصل المريض'
        AND COALESCE(q.is_called, false) = true
      ORDER BY q.called_at DESC NULLS LAST, q.queue_number ASC
      LIMIT 6
    ) called_rows;

    -- Paginated upcoming waiting queue (zero PII, zero medical info)
    SELECT COALESCE(
      jsonb_agg(item ORDER BY sort_prio ASC, sort_call_order ASC, qn ASC),
      '[]'::jsonb
    )
    INTO v_upcoming
    FROM (
      SELECT
        CASE
          WHEN NOT v_priority_enabled THEN 0
          WHEN COALESCE(q.priority_level, 'normal') = 'emergency' THEN 0
          WHEN COALESCE(q.priority_level, 'normal') = 'urgent' THEN 1
          WHEN COALESCE(q.priority_level, 'normal') = 'priority' THEN 2
          ELSE 3
        END AS sort_prio,
        COALESCE(q.call_order, q.queue_number) AS sort_call_order,
        q.queue_number AS qn,
        jsonb_strip_nulls(
          jsonb_build_object(
            'queue_number', q.queue_number,
            'doctor_name', CASE WHEN v_show_doctor THEN q.doctor_name ELSE NULL END,
            'room_label', CASE
              WHEN v_show_room THEN NULLIF(btrim(COALESCE(q.room_label, v_doctor_rooms ->> q.doctor_name, '')), '')
              ELSE NULL
            END,
            'public_stage', CASE
              WHEN v_show_stage THEN public.map_queue_stage_to_public_label(q.current_stage, false)
              ELSE NULL
            END,
            'is_priority', (COALESCE(q.priority_level, 'normal') <> 'normal')
          )
        ) AS item
      FROM public.patient_queue_entries q
      WHERE q.queue_date = v_today
        AND q.primary_status = 'وصل المريض'
        AND COALESCE(q.is_called, false) = false
        AND q.current_stage IN ('وصل المريض', 'تم التسجيل والاستقبال', 'في انتظار الطبيب', 'في انتظار الفحوصات', 'العودة للطبيب')
      ORDER BY
        CASE
          WHEN NOT v_priority_enabled THEN 0
          WHEN COALESCE(q.priority_level, 'normal') = 'emergency' THEN 0
          WHEN COALESCE(q.priority_level, 'normal') = 'urgent' THEN 1
          WHEN COALESCE(q.priority_level, 'normal') = 'priority' THEN 2
          ELSE 3
        END ASC,
        COALESCE(q.call_order, q.queue_number) ASC,
        q.queue_number ASC
      LIMIT v_limit
      OFFSET v_offset
    ) upcoming_rows;
  END IF;

  RETURN jsonb_build_object(
    'display_enabled', v_display_enabled,
    'queue_date', v_today::text,
    'server_time', now(),
    'settings', jsonb_build_object(
      'welcome_message', CASE WHEN v_has_settings THEN v_settings.display_welcome_message ELSE 'أهلاً بكم في مركز برادة للعيون — يرجى الانتظار حتى ظهور رقم دوركم' END,
      'refresh_seconds', CASE WHEN v_has_settings THEN v_settings.display_refresh_seconds ELSE 10 END,
      'page_size', CASE WHEN v_has_settings THEN v_settings.display_page_size ELSE 8 END,
      'page_interval_seconds', CASE WHEN v_has_settings THEN v_settings.display_page_interval_seconds ELSE 8 END,
      'show_doctor', v_show_doctor,
      'show_room', v_show_room,
      'show_stage', v_show_stage,
      'audio_enabled', CASE WHEN v_has_settings THEN v_settings.display_audio_enabled ELSE true END,
      'voice_announcement', CASE WHEN v_has_settings THEN v_settings.display_voice_announcement ELSE true END,
      'fullscreen_hint', CASE WHEN v_has_settings THEN v_settings.display_fullscreen_hint ELSE true END
    ),
    'stats', jsonb_build_object(
      'waiting_count', v_waiting_count,
      'in_progress_count', v_in_progress_count,
      'completed_count', v_completed_count,
      'total_active_count', v_waiting_count + v_in_progress_count
    ),
    'pagination', jsonb_build_object(
      'total_upcoming', v_total_upcoming,
      'limit', v_limit,
      'offset', v_offset
    ),
    'current_called', v_current_called,
    'upcoming', v_upcoming
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_queue_display(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_queue_display(integer, integer) TO anon, authenticated, service_role;
