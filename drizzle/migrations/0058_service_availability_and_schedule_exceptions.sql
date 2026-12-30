-- Migration 0058: Service Availability & Clinic Schedule Exceptions
-- Additive, idempotent, zero-data-loss enhancement preserving all existing records,
-- single-branch architecture (0056), and backup functions (0057).

-- ---------------------------------------------------------------------------
-- 1. Extend public.services with safe backward-compatible availability columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.services
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_publicly_bookable BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_staff_bookable BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS available_from DATE,
  ADD COLUMN IF NOT EXISTS available_until DATE,
  ADD COLUMN IF NOT EXISTS use_custom_schedule BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS weekly_schedule JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS unavailable_message TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'services_available_date_range_check'
      AND conrelid = 'public.services'::regclass
  ) THEN
    ALTER TABLE public.services
      ADD CONSTRAINT services_available_date_range_check
      CHECK (
        available_until IS NULL
        OR available_from IS NULL
        OR available_until >= available_from
      );
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_services_availability
  ON public.services (is_active, is_publicly_bookable, is_staff_bookable);

-- ---------------------------------------------------------------------------
-- 2. Create public.clinic_schedule_exceptions (holidays, closures, overrides)
--    Never alters regular weekly_schedule on clinic_locations.
--    location_id is nullable so records apply cleanly to the unified clinic.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.clinic_schedule_exceptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id UUID REFERENCES public.clinic_locations(id) ON DELETE CASCADE,
  exception_date DATE NOT NULL,
  exception_type TEXT NOT NULL CHECK (
    exception_type IN (
      'holiday',
      'temporary_closure',
      'emergency_closure',
      'special_working_day',
      'extended_hours',
      'temporary_change'
    )
  ),
  is_closed BOOLEAN NOT NULL DEFAULT true,
  shifts JSONB NOT NULL DEFAULT '[]'::jsonb,
  reason TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_clinic_schedule_exceptions_date_active
  ON public.clinic_schedule_exceptions (exception_date, is_active);

CREATE INDEX IF NOT EXISTS idx_clinic_schedule_exceptions_loc_date
  ON public.clinic_schedule_exceptions (location_id, exception_date);

-- Prevent duplicate active exception entries for the exact same date & location
CREATE UNIQUE INDEX IF NOT EXISTS idx_clinic_schedule_exceptions_unique_active
  ON public.clinic_schedule_exceptions (
    COALESCE(location_id, '00000000-0000-0000-0000-000000000000'::uuid),
    exception_date
  )
  WHERE is_active = true;

-- ---------------------------------------------------------------------------
-- 3. Permission helper for schedule / content management
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_manage_content_or_settings_permission(_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    public.has_manage_settings_permission(_uid)
    OR EXISTS (
      SELECT 1
      FROM public.user_roles ur
      WHERE ur.user_id = _uid
        AND ur.role = 'admin'
    )
    OR EXISTS (
      SELECT 1
      FROM public.staff_profiles sp
      WHERE sp.user_id = _uid
        AND COALESCE(sp.is_active, true) = true
        AND (
          COALESCE(sp.permissions, '[]'::jsonb) ? 'manage_content'
          OR COALESCE(sp.permissions, '[]'::jsonb) ? 'manage_services'
          OR COALESCE(sp.permissions, '[]'::jsonb) ? 'manage_settings'
        )
    ),
    false
  );
$$;

REVOKE ALL ON FUNCTION public.has_manage_content_or_settings_permission(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_manage_content_or_settings_permission(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Row-Level Security for public.clinic_schedule_exceptions
-- ---------------------------------------------------------------------------
ALTER TABLE public.clinic_schedule_exceptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read active schedule exceptions" ON public.clinic_schedule_exceptions;
CREATE POLICY "Public can read active schedule exceptions"
  ON public.clinic_schedule_exceptions
  FOR SELECT
  TO anon, authenticated
  USING (
    is_active = true
    OR public.has_manage_settings_permission(auth.uid())
  );

DROP POLICY IF EXISTS "Settings managers can insert schedule exceptions" ON public.clinic_schedule_exceptions;
CREATE POLICY "Settings managers can insert schedule exceptions"
  ON public.clinic_schedule_exceptions
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_manage_settings_permission(auth.uid()));

DROP POLICY IF EXISTS "Settings managers can update schedule exceptions" ON public.clinic_schedule_exceptions;
CREATE POLICY "Settings managers can update schedule exceptions"
  ON public.clinic_schedule_exceptions
  FOR UPDATE
  TO authenticated
  USING (public.has_manage_settings_permission(auth.uid()))
  WITH CHECK (public.has_manage_settings_permission(auth.uid()));

DROP POLICY IF EXISTS "Settings managers can delete schedule exceptions" ON public.clinic_schedule_exceptions;
CREATE POLICY "Settings managers can delete schedule exceptions"
  ON public.clinic_schedule_exceptions
  FOR DELETE
  TO authenticated
  USING (public.has_manage_settings_permission(auth.uid()));

-- ---------------------------------------------------------------------------
-- 5. Server-side validation trigger on public.bookings for service availability
--    and exceptional clinic closures / special working hours.
--    Runs alongside existing enforce_doctor_hourly_capacity() trigger.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_booking_service_and_exceptions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking_date date;
  v_slot_min integer;
  v_exc public.clinic_schedule_exceptions%ROWTYPE;
  v_svc public.services%ROWTYPE;
  v_dow text;
  v_day_cfg jsonb;
  v_shift jsonb;
  v_shift_start integer;
  v_shift_end integer;
  v_shift_ok boolean := false;
  v_is_staff boolean := false;
BEGIN
  IF NEW.status IS DISTINCT FROM 'confirmed' THEN
    RETURN NEW;
  END IF;

  -- Allow staff with explicit override permission + reason (already verified in enforce_doctor_hourly_capacity)
  IF COALESCE(NEW.booking_source, 'website') IN ('staff', 'admin')
     AND NULLIF(trim(COALESCE(NEW.override_reason, '')), '') IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- Preserve historical confirmed bookings when unrelated fields change
  IF TG_OP = 'UPDATE'
     AND OLD.status = 'confirmed'
     AND NEW.service IS NOT DISTINCT FROM OLD.service
     AND NEW.location_id IS NOT DISTINCT FROM OLD.location_id
     AND NEW.date IS NOT DISTINCT FROM OLD.date
     AND NEW.time IS NOT DISTINCT FROM OLD.time THEN
    RETURN NEW;
  END IF;

  BEGIN
    v_booking_date := NEW.date::date;
  EXCEPTION
    WHEN others THEN
      RETURN NEW;
  END;

  v_slot_min := public.parse_clinic_slot_minutes(NEW.time);
  v_is_staff := COALESCE(NEW.booking_source, 'website') IN ('staff', 'admin');

  -- A. Check active clinic schedule exception for the exact booking date
  SELECT * INTO v_exc
  FROM public.clinic_schedule_exceptions e
  WHERE e.is_active = true
    AND e.exception_date = v_booking_date
    AND (e.location_id IS NULL OR NEW.location_id IS NULL OR e.location_id = NEW.location_id)
  ORDER BY (CASE WHEN e.location_id = NEW.location_id THEN 0 ELSE 1 END), e.updated_at DESC
  LIMIT 1;

  IF FOUND THEN
    IF v_exc.is_closed IS TRUE THEN
      RAISE EXCEPTION 'CLINIC_EXCEPTION_CLOSED' USING ERRCODE = 'P0001',
        HINT = COALESCE(NULLIF(trim(v_exc.reason), ''), 'المركز مغلق في هذا اليوم بشكل استثنائي');
    END IF;

    IF v_slot_min < 0 THEN
      RAISE EXCEPTION 'OUTSIDE_WORKING_HOURS' USING ERRCODE = 'P0001',
        HINT = 'الوقت المختار غير صالح أو خارج ساعات العمل الاستثنائية';
    END IF;

    v_shift_ok := false;
    FOR v_shift IN SELECT * FROM jsonb_array_elements(COALESCE(v_exc.shifts, '[]'::jsonb))
    LOOP
      v_shift_start := public.parse_clinic_hhmm_minutes(v_shift->>'start');
      v_shift_end := public.parse_clinic_hhmm_minutes(v_shift->>'end');
      IF v_shift_start >= 0 AND v_shift_end > v_shift_start AND v_slot_min >= v_shift_start AND v_slot_min < v_shift_end THEN
        v_shift_ok := true;
        EXIT;
      END IF;
    END LOOP;

    IF NOT v_shift_ok THEN
      RAISE EXCEPTION 'OUTSIDE_EXCEPTION_HOURS' USING ERRCODE = 'P0001',
        HINT = 'الوقت المختار خارج ساعات العمل الاستثنائية المحددة لهذا اليوم';
    END IF;
  END IF;

  -- B. Check service availability & custom weekly schedule (if matched in public.services)
  IF NULLIF(trim(COALESCE(NEW.service, '')), '') IS NOT NULL THEN
    SELECT * INTO v_svc
    FROM public.services s
    WHERE trim(s.title) = trim(NEW.service)
    ORDER BY s.created_at
    LIMIT 1;

    IF FOUND THEN
      IF COALESCE(v_svc.is_active, true) IS NOT TRUE THEN
        RAISE EXCEPTION 'SERVICE_DISABLED' USING ERRCODE = 'P0001',
          HINT = COALESCE(NULLIF(trim(v_svc.unavailable_message), ''), 'هذه الخدمة متوقفة مؤقتاً ولا يمكن حجزها حالياً');
      END IF;

      IF NOT v_is_staff AND COALESCE(v_svc.is_publicly_bookable, true) IS NOT TRUE THEN
        RAISE EXCEPTION 'SERVICE_NOT_PUBLIC' USING ERRCODE = 'P0001',
          HINT = COALESCE(NULLIF(trim(v_svc.unavailable_message), ''), 'هذه الخدمة غير متاحة للحجز الإلكتروني حالياً');
      END IF;

      IF v_is_staff AND COALESCE(v_svc.is_staff_bookable, true) IS NOT TRUE THEN
        RAISE EXCEPTION 'SERVICE_NOT_STAFF_BOOKABLE' USING ERRCODE = 'P0001',
          HINT = COALESCE(NULLIF(trim(v_svc.unavailable_message), ''), 'هذه الخدمة غير متاحة للحجز عبر الموظفين حالياً');
      END IF;

      IF v_svc.available_from IS NOT NULL AND v_booking_date < v_svc.available_from THEN
        RAISE EXCEPTION 'SERVICE_OUT_OF_DATE_RANGE' USING ERRCODE = 'P0001',
          HINT = 'هذه الخدمة غير متاحة في التاريخ المختار';
      END IF;

      IF v_svc.available_until IS NOT NULL AND v_booking_date > v_svc.available_until THEN
        RAISE EXCEPTION 'SERVICE_OUT_OF_DATE_RANGE' USING ERRCODE = 'P0001',
          HINT = 'انتهت فترة إتاحة هذه الخدمة في التاريخ المختار';
      END IF;

      IF COALESCE(v_svc.use_custom_schedule, false) IS TRUE THEN
        v_dow := EXTRACT(DOW FROM v_booking_date)::integer::text;
        v_day_cfg := v_svc.weekly_schedule -> v_dow;
        IF v_day_cfg IS NULL OR COALESCE((v_day_cfg->>'enabled')::boolean, false) IS NOT TRUE THEN
          RAISE EXCEPTION 'SERVICE_CLOSED_DAY' USING ERRCODE = 'P0001',
            HINT = 'هذه الخدمة غير متاحة في اليوم المختار حسب جدولها';
        END IF;

        IF v_slot_min < 0 THEN
          RAISE EXCEPTION 'SERVICE_OUTSIDE_HOURS' USING ERRCODE = 'P0001',
            HINT = 'الوقت المختار غير صالح أو خارج مواعيد هذه الخدمة';
        END IF;

        v_shift_ok := false;
        FOR v_shift IN SELECT * FROM jsonb_array_elements(COALESCE(v_day_cfg->'shifts', '[]'::jsonb))
        LOOP
          v_shift_start := public.parse_clinic_hhmm_minutes(v_shift->>'start');
          v_shift_end := public.parse_clinic_hhmm_minutes(v_shift->>'end');
          IF v_shift_start >= 0 AND v_shift_end > v_shift_start AND v_slot_min >= v_shift_start AND v_slot_min < v_shift_end THEN
            v_shift_ok := true;
            EXIT;
          END IF;
        END LOOP;

        IF NOT v_shift_ok THEN
          RAISE EXCEPTION 'SERVICE_OUTSIDE_HOURS' USING ERRCODE = 'P0001',
            HINT = 'الوقت المختار خارج ساعات إتاحة هذه الخدمة في هذا اليوم';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_booking_service_and_exceptions() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_validate_booking_service_and_exceptions ON public.bookings;
CREATE TRIGGER trg_validate_booking_service_and_exceptions
  BEFORE INSERT OR UPDATE ON public.bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_booking_service_and_exceptions();
