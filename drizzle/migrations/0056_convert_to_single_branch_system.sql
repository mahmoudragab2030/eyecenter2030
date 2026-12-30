-- 0056_convert_to_single_branch_system.sql
-- Safe, non-destructive, production-ready migration converting the clinic from
-- Multi-Branch (0051/0052/0053) to a unified Single-Branch Clinic Management System.
--
-- SAFETY GUARANTEES:
-- 1. Does NOT edit, delete, or rename any previous migration (0000..0055).
-- 2. Does NOT drop clinic_locations or any table/column holding real clinic data.
-- 3. Keeps ONE active main clinic location record; marks any extra locations inactive
--    (no destructive DELETE) so all historical FKs remain intact.
-- 4. Unifies all operational records onto the single main clinic location ID.
-- 5. Drops per-branch booking validation trigger & restrictive branch RLS policies
--    so staff access relies solely on existing module/section permissions.
-- 6. Fully compatible with backup_export() / backup_restore() and live Supabase data.

DO $$
DECLARE
  v_main_id UUID;
  v_main_name TEXT;
  v_app_name TEXT := 'المركز الرئيسي';
  v_phone TEXT := NULL;
  v_tbl TEXT;
  v_branch_tables TEXT[] := ARRAY[
    'bookings',
    'operations',
    'complaints',
    'patient_queue_entries',
    'emr_encounters',
    'accounting_accounts',
    'accounting_revenues',
    'accounting_expenses',
    'accounting_transfers',
    'accounting_vouchers',
    'patient_billing_records',
    'patient_billing_transactions',
    'payments',
    'contracting_companies',
    'partner_activities',
    'partners',
    'offers',
    'marketing_campaigns',
    'marketing_leads',
    'patient_experience_evaluations',
    'hr_employees',
    'hr_attendance_records',
    'hr_biometric_devices',
    'hr_payrolls'
  ];
  v_rls_tables TEXT[] := ARRAY[
    'bookings',
    'operations',
    'complaints',
    'patient_queue_entries',
    'emr_encounters',
    'accounting_accounts',
    'accounting_revenues',
    'accounting_expenses',
    'accounting_transfers',
    'accounting_vouchers',
    'patient_billing_records',
    'patient_billing_transactions',
    'payments',
    'contracting_companies',
    'partner_activities',
    'marketing_leads',
    'patient_experience_evaluations',
    'hr_employees',
    'hr_attendance_records',
    'hr_payrolls'
  ];
BEGIN
  -- 1. Select or create the single active main clinic location
  SELECT id, name
    INTO v_main_id, v_main_name
    FROM public.clinic_locations
   WHERE is_main = true
   ORDER BY display_order ASC, created_at ASC
   LIMIT 1;

  IF v_main_id IS NULL THEN
    SELECT id, name
      INTO v_main_id, v_main_name
      FROM public.clinic_locations
     ORDER BY is_active DESC, display_order ASC, created_at ASC
     LIMIT 1;
  END IF;

  IF v_main_id IS NULL THEN
    BEGIN
      SELECT COALESCE(NULLIF(TRIM(app_name), ''), 'المركز الرئيسي'),
             NULLIF(TRIM(contact_phone), '')
        INTO v_app_name, v_phone
        FROM public.app_settings_public
       LIMIT 1;
    EXCEPTION WHEN OTHERS THEN
      v_app_name := 'المركز الرئيسي';
      v_phone := NULL;
    END;

    INSERT INTO public.clinic_locations (
      id, name, governorate, city, address, phone, is_active, is_main, branch_code, display_order
    ) VALUES (
      gen_random_uuid(),
      COALESCE(v_app_name, 'المركز الرئيسي'),
      '',
      '',
      'المركز الرئيسي',
      v_phone,
      true,
      true,
      'MAIN',
      1
    )
    RETURNING id, name INTO v_main_id, v_main_name;
  END IF;

  -- Mark the chosen record as the single active main location, deactivate any extra rows safely
  UPDATE public.clinic_locations
     SET is_main = true,
         is_active = true,
         branch_code = COALESCE(NULLIF(TRIM(branch_code), ''), 'MAIN')
   WHERE id = v_main_id;

  UPDATE public.clinic_locations
     SET is_main = false,
         is_active = false
   WHERE id <> v_main_id
     AND (is_main = true OR is_active = true);

  -- 2. Unify all existing records onto the single main clinic location (preserve all rows)
  FOREACH v_tbl IN ARRAY v_branch_tables LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      IF EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = v_tbl
           AND column_name = 'branch_id'
      ) THEN
        EXECUTE format(
          'UPDATE public.%I SET branch_id = $1 WHERE branch_id IS DISTINCT FROM $1',
          v_tbl
        ) USING v_main_id;
      END IF;
    END IF;
  END LOOP;

  IF to_regclass('public.bookings') IS NOT NULL AND EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'bookings'
       AND column_name = 'location_id'
  ) THEN
    UPDATE public.bookings
       SET location_id = v_main_id
     WHERE location_id IS DISTINCT FROM v_main_id;
  END IF;

  IF to_regclass('public.operations') IS NOT NULL AND EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'operations'
       AND column_name = 'branch_name'
  ) THEN
    UPDATE public.operations
       SET branch_name = v_main_name
     WHERE branch_name IS DISTINCT FROM v_main_name;
  END IF;

  IF to_regclass('public.accounting_transfers') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'accounting_transfers' AND column_name = 'from_branch_id'
    ) THEN
      UPDATE public.accounting_transfers
         SET from_branch_id = v_main_id
       WHERE from_branch_id IS DISTINCT FROM v_main_id;
    END IF;
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'accounting_transfers' AND column_name = 'to_branch_id'
    ) THEN
      UPDATE public.accounting_transfers
         SET to_branch_id = v_main_id
       WHERE to_branch_id IS DISTINCT FROM v_main_id;
    END IF;
  END IF;

  -- 3. Unify all staff profiles to single-branch global scope and drop deprecated branch permissions
  IF to_regclass('public.profiles') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'branch_scope'
    ) THEN
      UPDATE public.profiles
         SET branch_scope = 'all',
             default_branch_id = v_main_id
       WHERE branch_scope IS DISTINCT FROM 'all'
          OR default_branch_id IS DISTINCT FROM v_main_id;
    END IF;

    -- Remove deprecated multi-branch permission flags while preserving all other module permissions
    UPDATE public.profiles
       SET permissions = COALESCE(
         (
           SELECT jsonb_agg(elem)
             FROM jsonb_array_elements_text(
               CASE WHEN jsonb_typeof(permissions) = 'array' THEN permissions ELSE '[]'::jsonb END
             ) AS elem
            WHERE elem NOT IN (
              'branches_manage',
              'branches_view_all',
              'branches_compare_reports',
              'branches_manage_assignments'
            )
         ),
         '[]'::jsonb
       )
     WHERE jsonb_typeof(permissions) = 'array'
       AND (
         permissions ? 'branches_manage'
         OR permissions ? 'branches_view_all'
         OR permissions ? 'branches_compare_reports'
         OR permissions ? 'branches_manage_assignments'
       );
  END IF;

  -- 4. Remove RESTRICTIVE branch-isolation RLS policies (existing module RLS policies stay intact)
  FOREACH v_tbl IN ARRAY v_rls_tables LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS "Branch isolation scope" ON public.%I', v_tbl);
    END IF;
  END LOOP;

  -- 5. Remove per-branch doctor booking restriction trigger (keeps capacity & slot triggers intact)
  IF to_regclass('public.bookings') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_validate_booking_doctor_branch ON public.bookings;
  END IF;
END $$;

-- 6. Replace branch helper functions so any legacy database caller operates in unified single-branch mode
CREATE OR REPLACE FUNCTION public.is_central_branch_admin(_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    public.has_role(_user_id, 'admin')
    OR EXISTS (
      SELECT 1
        FROM public.profiles p
       WHERE p.user_id = _user_id
         AND COALESCE(p.is_active, true) = true
    ),
    false
  );
$$;

CREATE OR REPLACE FUNCTION public.has_branch_access(_user_id UUID, _branch_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    _user_id IS NOT NULL
    AND (
      public.has_role(_user_id, 'admin')
      OR EXISTS (
        SELECT 1
          FROM public.profiles p
         WHERE p.user_id = _user_id
           AND COALESCE(p.is_active, true) = true
      )
    ),
    false
  );
$$;

-- Keep bookings.branch_id and bookings.location_id defaulted to the single main clinic location
CREATE OR REPLACE FUNCTION public.sync_booking_branch_location()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_main_id UUID;
BEGIN
  IF NEW.branch_id IS NULL AND NEW.location_id IS NOT NULL THEN
    NEW.branch_id := NEW.location_id;
  ELSIF NEW.location_id IS NULL AND NEW.branch_id IS NOT NULL THEN
    NEW.location_id := NEW.branch_id;
  ELSIF NEW.branch_id IS NULL AND NEW.location_id IS NULL THEN
    SELECT id INTO v_main_id
      FROM public.clinic_locations
     WHERE is_main = true
     ORDER BY display_order ASC, created_at ASC
     LIMIT 1;
    IF v_main_id IS NOT NULL THEN
      NEW.branch_id := v_main_id;
      NEW.location_id := v_main_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
