-- Migration 0055: Fix public waiting display visibility (additive, zero PII)
-- Keeps active in-exam / in-investigation turns visible after is_called is cleared,
-- and shows today's booked-but-not-yet-arrived turns after arrived waiting turns.
-- Zero schema loss, zero PII exposed, anon table locks unchanged.

CREATE OR REPLACE FUNCTION public.map_queue_stage_to_public_label(_stage text, _is_called boolean)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN COALESCE(_is_called, false) THEN 'جاري النداء'
    WHEN _stage = 'تم الحجز' THEN 'بانتظار الوصول'
    WHEN _stage = 'داخل الكشف' THEN 'داخل الكشف'
    WHEN _stage IN ('في انتظار الفحوصات', 'داخل الفحوصات') THEN 'قسم الفحوصات'
    WHEN _stage = 'العودة للطبيب' THEN 'متابعة الدور'
    WHEN _stage = 'تم إنهاء الزيارة' THEN 'مكتمل'
    ELSE 'في الانتظار'
  END;
$$;

REVOKE ALL ON FUNCTION public.map_queue_stage_to_public_label(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.map_queue_stage_to_public_label(text, boolean) TO anon, authenticated, service_role;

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
      WHERE (
        primary_status = 'وصل المريض'
        AND current_stage IN ('وصل المريض', 'تم التسجيل والاستقبال', 'في انتظار الطبيب', 'في انتظار الفحوصات', 'العودة للطبيب')
      ) OR primary_status = 'تم الحجز'
    )::integer,
    COUNT(*) FILTER (
      WHERE primary_status = 'وصل المريض'
        AND current_stage IN ('داخل الكشف', 'داخل الفحوصات')
    )::integer,
    COUNT(*) FILTER (
      WHERE primary_status = 'تم إنهاء الزيارة'
    )::integer,
    COUNT(*) FILTER (
      WHERE COALESCE(is_called, false) = false
        AND (
          (
            primary_status = 'وصل المريض'
            AND current_stage IN ('وصل المريض', 'تم التسجيل والاستقبال', 'في انتظار الطبيب', 'في انتظار الفحوصات', 'العودة للطبيب')
          )
          OR primary_status = 'تم الحجز'
        )
    )::integer
  INTO
    v_waiting_count,
    v_in_progress_count,
    v_completed_count,
    v_total_upcoming
  FROM public.patient_queue_entries
  WHERE queue_date = v_today;

  IF v_display_enabled THEN
    -- Currently called turns first, followed by active in-exam / in-investigation turns
    SELECT COALESCE(
      jsonb_agg(item ORDER BY is_called_sort DESC, activity_at_sort DESC NULLS LAST, qn ASC),
      '[]'::jsonb
    )
    INTO v_current_called
    FROM (
      SELECT
        COALESCE(q.is_called, false) AS is_called_sort,
        CASE
          WHEN COALESCE(q.is_called, false) THEN q.called_at
          ELSE COALESCE(q.stage_started_at, q.called_at, q.updated_at)
        END AS activity_at_sort,
        q.queue_number AS qn,
        jsonb_strip_nulls(
          jsonb_build_object(
            'queue_number', q.queue_number,
            'called_at', CASE WHEN COALESCE(q.is_called, false) THEN q.called_at ELSE NULL END,
            'call_count', CASE WHEN COALESCE(q.is_called, false) THEN COALESCE(q.call_count, 1) ELSE NULL END,
            'doctor_name', CASE WHEN v_show_doctor THEN q.doctor_name ELSE NULL END,
            'room_label', CASE
              WHEN v_show_room THEN NULLIF(btrim(COALESCE(q.room_label, v_doctor_rooms ->> q.doctor_name, '')), '')
              ELSE NULL
            END,
            'public_stage', CASE
              WHEN v_show_stage THEN public.map_queue_stage_to_public_label(q.current_stage, COALESCE(q.is_called, false))
              ELSE NULL
            END,
            'is_priority', (COALESCE(q.priority_level, 'normal') <> 'normal')
          )
        ) AS item
      FROM public.patient_queue_entries q
      WHERE q.queue_date = v_today
        AND q.primary_status = 'وصل المريض'
        AND (
          COALESCE(q.is_called, false) = true
          OR q.current_stage IN ('داخل الكشف', 'داخل الفحوصات')
        )
      ORDER BY
        COALESCE(q.is_called, false) DESC,
        CASE
          WHEN COALESCE(q.is_called, false) THEN q.called_at
          ELSE COALESCE(q.stage_started_at, q.called_at, q.updated_at)
        END DESC NULLS LAST,
        q.queue_number ASC
      LIMIT 6
    ) called_rows;

    -- Paginated upcoming queue: arrived waiting patients first, then today's booked patients (zero PII)
    SELECT COALESCE(
      jsonb_agg(item ORDER BY arrival_tier ASC, sort_prio ASC, sort_call_order ASC, qn ASC),
      '[]'::jsonb
    )
    INTO v_upcoming
    FROM (
      SELECT
        CASE WHEN q.primary_status = 'وصل المريض' THEN 0 ELSE 1 END AS arrival_tier,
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
        AND COALESCE(q.is_called, false) = false
        AND (
          (
            q.primary_status = 'وصل المريض'
            AND q.current_stage IN ('وصل المريض', 'تم التسجيل والاستقبال', 'في انتظار الطبيب', 'في انتظار الفحوصات', 'العودة للطبيب')
          )
          OR q.primary_status = 'تم الحجز'
        )
      ORDER BY
        CASE WHEN q.primary_status = 'وصل المريض' THEN 0 ELSE 1 END ASC,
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
