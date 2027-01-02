-- Additive migration for HR Mobile Biometric Attendance (WebAuthn / Passkeys + GPS)
-- & Employee Self-Service Portal.
-- Strictly non-destructive: creates new tables only, preserves all existing tables and data.
-- Feature is disabled by default (enabled = false).
-- NEVER collects or stores actual fingerprint or facial biometric templates (public key metadata only).

CREATE OR REPLACE FUNCTION public.hr_employee_id_for_user(_uid uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT e.id
  FROM public.hr_employees e
  WHERE e.linked_user_id = _uid
    AND COALESCE(e.is_archived, false) = false
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.hr_get_server_clock()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'server_timestamp', now(),
    'attendance_date', to_char(now() AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD'),
    'server_hhmm', to_char(now() AT TIME ZONE 'Africa/Cairo', 'HH24:MI')
  );
$$;

REVOKE ALL ON FUNCTION public.hr_employee_id_for_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hr_employee_id_for_user(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.hr_get_server_clock() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hr_get_server_clock() TO authenticated, service_role;

-- 1. Mobile Attendance Settings (singleton id = 1, disabled by default)
CREATE TABLE IF NOT EXISTS public.hr_mobile_attendance_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  require_webauthn boolean NOT NULL DEFAULT true,
  require_gps boolean NOT NULL DEFAULT true,
  enforce_single_device boolean NOT NULL DEFAULT true,
  workplace_name text NOT NULL DEFAULT 'مركز برادة للعيون',
  workplace_latitude double precision,
  workplace_longitude double precision,
  allowed_radius_meters integer NOT NULL DEFAULT 100 CHECK (allowed_radius_meters >= 20 AND allowed_radius_meters <= 5000),
  max_gps_accuracy_meters integer NOT NULL DEFAULT 80 CHECK (max_gps_accuracy_meters >= 10 AND max_gps_accuracy_meters <= 500),
  location_retention_days integer NOT NULL DEFAULT 90 CHECK (location_retention_days >= 7 AND location_retention_days <= 365),
  duplicate_window_seconds integer NOT NULL DEFAULT 120 CHECK (duplicate_window_seconds >= 10 AND duplicate_window_seconds <= 3600),
  allow_leave_requests boolean NOT NULL DEFAULT true,
  allow_advance_requests boolean NOT NULL DEFAULT true,
  allow_correction_requests boolean NOT NULL DEFAULT true,
  updated_by_staff_id uuid,
  updated_by_name text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.hr_mobile_attendance_settings (id, enabled)
VALUES (1, false)
ON CONFLICT (id) DO NOTHING;

-- 2. Employee Approved Devices (single approved device enforced by HR policy)
CREATE TABLE IF NOT EXISTS public.hr_employee_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.hr_employees(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  device_key text NOT NULL,
  device_name text NOT NULL,
  device_platform text,
  user_agent text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'revoked')),
  is_primary boolean NOT NULL DEFAULT false,
  approved_by_staff_id uuid,
  approved_by_name text,
  approved_at timestamptz,
  revoked_by_staff_id uuid,
  revoked_by_name text,
  revoked_at timestamptz,
  revocation_reason text,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, device_key)
);

CREATE INDEX IF NOT EXISTS idx_hr_employee_devices_employee ON public.hr_employee_devices(employee_id, status);
CREATE INDEX IF NOT EXISTS idx_hr_employee_devices_user ON public.hr_employee_devices(user_id);

-- 3. WebAuthn / Passkey Authenticators (PUBLIC KEY METADATA ONLY — NO BIOMETRIC DATA)
CREATE TABLE IF NOT EXISTS public.hr_employee_authenticators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.hr_employees(id) ON DELETE CASCADE,
  device_id uuid REFERENCES public.hr_employee_devices(id) ON DELETE SET NULL,
  user_id uuid NOT NULL,
  credential_id text NOT NULL UNIQUE,
  public_key_spki text NOT NULL,
  algorithm text NOT NULL DEFAULT 'ES256',
  sign_count bigint NOT NULL DEFAULT 0,
  transports jsonb NOT NULL DEFAULT '[]'::jsonb,
  aaguid text,
  label text,
  is_active boolean NOT NULL DEFAULT true,
  last_used_at timestamptz,
  revoked_by_name text,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_employee_auth_emp ON public.hr_employee_authenticators(employee_id, is_active);

-- 4. Short-lived WebAuthn Challenges (service_role only)
CREATE TABLE IF NOT EXISTS public.hr_webauthn_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  challenge text NOT NULL UNIQUE,
  purpose text NOT NULL CHECK (purpose IN ('register', 'assert')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Immutable Mobile Attendance Events Log (accepted & rejected attempts)
CREATE TABLE IF NOT EXISTS public.hr_mobile_attendance_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.hr_employees(id) ON DELETE CASCADE,
  user_id uuid,
  device_id uuid REFERENCES public.hr_employee_devices(id) ON DELETE SET NULL,
  authenticator_id uuid REFERENCES public.hr_employee_authenticators(id) ON DELETE SET NULL,
  attendance_record_id uuid REFERENCES public.hr_attendance_records(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN ('check_in', 'check_out')),
  event_status text NOT NULL CHECK (event_status IN ('accepted', 'rejected')),
  rejection_code text,
  rejection_reason text,
  attendance_date date,
  server_hhmm text,
  server_timestamp timestamptz NOT NULL DEFAULT now(),
  latitude double precision,
  longitude double precision,
  accuracy_meters double precision,
  distance_meters double precision,
  allowed_radius_meters integer,
  webauthn_verified boolean NOT NULL DEFAULT false,
  device_info jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_mobile_events_emp_ts ON public.hr_mobile_attendance_events(employee_id, server_timestamp DESC);

-- 6. Geolocation Logs with Retention Expiry
CREATE TABLE IF NOT EXISTS public.hr_attendance_location_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mobile_event_id uuid REFERENCES public.hr_mobile_attendance_events(id) ON DELETE SET NULL,
  employee_id uuid NOT NULL REFERENCES public.hr_employees(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('check_in', 'check_out')),
  event_status text NOT NULL CHECK (event_status IN ('accepted', 'rejected')),
  latitude double precision,
  longitude double precision,
  accuracy_meters double precision,
  distance_meters double precision,
  is_within_radius boolean NOT NULL DEFAULT false,
  retention_expires_at timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_location_logs_retention ON public.hr_attendance_location_logs(retention_expires_at);

-- 7. Employee Self-Service Requests (Leave, Advance, Attendance Correction)
CREATE TABLE IF NOT EXISTS public.hr_attendance_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.hr_employees(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  request_type text NOT NULL CHECK (request_type IN ('leave', 'advance', 'correction')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  leave_type text,
  start_date date,
  end_date date,
  requested_amount numeric(12,2),
  repayment_method text,
  attendance_date date,
  requested_arrival_time text,
  requested_departure_time text,
  reason text NOT NULL,
  linked_advance_id uuid REFERENCES public.hr_advances(id) ON DELETE SET NULL,
  linked_attendance_id uuid REFERENCES public.hr_attendance_records(id) ON DELETE SET NULL,
  reviewed_by_staff_id uuid,
  reviewed_by_name text,
  reviewed_at timestamptz,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_attendance_requests_emp ON public.hr_attendance_requests(employee_id, status);

-- Enable Row Level Security on all new tables
ALTER TABLE public.hr_mobile_attendance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_employee_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_employee_authenticators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_webauthn_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_mobile_attendance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_attendance_location_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_attendance_requests ENABLE ROW LEVEL SECURITY;

-- Policies: Settings
DROP POLICY IF EXISTS hr_mobile_settings_read ON public.hr_mobile_attendance_settings;
CREATE POLICY hr_mobile_settings_read ON public.hr_mobile_attendance_settings
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS hr_mobile_settings_write ON public.hr_mobile_attendance_settings;
CREATE POLICY hr_mobile_settings_write ON public.hr_mobile_attendance_settings
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_permission(auth.uid(), 'hr_manage_location_settings') OR public.has_permission(auth.uid(), 'hr_manage_settings'))
  WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.has_permission(auth.uid(), 'hr_manage_location_settings') OR public.has_permission(auth.uid(), 'hr_manage_settings'));

-- Policies: Employee Devices
DROP POLICY IF EXISTS hr_employee_devices_select ON public.hr_employee_devices;
CREATE POLICY hr_employee_devices_select ON public.hr_employee_devices
  FOR SELECT TO authenticated
  USING (
    employee_id = public.hr_employee_id_for_user(auth.uid())
    OR public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_manage_mobile_devices')
    OR public.has_permission(auth.uid(), 'hr_monitor_live_attendance')
  );

DROP POLICY IF EXISTS hr_employee_devices_insert ON public.hr_employee_devices;
CREATE POLICY hr_employee_devices_insert ON public.hr_employee_devices
  FOR INSERT TO authenticated
  WITH CHECK (
    (employee_id = public.hr_employee_id_for_user(auth.uid()) AND user_id = auth.uid() AND status = 'pending')
    OR public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_manage_mobile_devices')
  );

DROP POLICY IF EXISTS hr_employee_devices_update ON public.hr_employee_devices;
CREATE POLICY hr_employee_devices_update ON public.hr_employee_devices
  FOR UPDATE TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_manage_mobile_devices')
    OR (user_id = auth.uid() AND employee_id = public.hr_employee_id_for_user(auth.uid()))
  )
  WITH CHECK (
    public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_manage_mobile_devices')
    OR (user_id = auth.uid() AND employee_id = public.hr_employee_id_for_user(auth.uid()))
  );

-- Policies: WebAuthn Authenticators
DROP POLICY IF EXISTS hr_employee_auth_select ON public.hr_employee_authenticators;
CREATE POLICY hr_employee_auth_select ON public.hr_employee_authenticators
  FOR SELECT TO authenticated
  USING (
    employee_id = public.hr_employee_id_for_user(auth.uid())
    OR public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_manage_mobile_devices')
  );

DROP POLICY IF EXISTS hr_employee_auth_insert ON public.hr_employee_authenticators;
CREATE POLICY hr_employee_auth_insert ON public.hr_employee_authenticators
  FOR INSERT TO authenticated
  WITH CHECK (
    (employee_id = public.hr_employee_id_for_user(auth.uid()) AND user_id = auth.uid())
    OR public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_manage_mobile_devices')
  );

DROP POLICY IF EXISTS hr_employee_auth_update ON public.hr_employee_authenticators;
CREATE POLICY hr_employee_auth_update ON public.hr_employee_authenticators
  FOR UPDATE TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_manage_mobile_devices')
    OR (user_id = auth.uid() AND employee_id = public.hr_employee_id_for_user(auth.uid()))
  );

-- Policies: Challenges (service_role only — zero client access)
DROP POLICY IF EXISTS hr_webauthn_challenges_deny_all ON public.hr_webauthn_challenges;
CREATE POLICY hr_webauthn_challenges_deny_all ON public.hr_webauthn_challenges
  FOR ALL TO authenticated USING (false) WITH CHECK (false);

-- Policies: Mobile Events (immutable)
DROP POLICY IF EXISTS hr_mobile_events_select ON public.hr_mobile_attendance_events;
CREATE POLICY hr_mobile_events_select ON public.hr_mobile_attendance_events
  FOR SELECT TO authenticated
  USING (
    employee_id = public.hr_employee_id_for_user(auth.uid())
    OR public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_monitor_live_attendance')
    OR public.has_permission(auth.uid(), 'hr_manage_mobile_devices')
  );

DROP POLICY IF EXISTS hr_mobile_events_insert ON public.hr_mobile_attendance_events;
CREATE POLICY hr_mobile_events_insert ON public.hr_mobile_attendance_events
  FOR INSERT TO authenticated
  WITH CHECK (
    (employee_id = public.hr_employee_id_for_user(auth.uid()) AND user_id = auth.uid())
    OR public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_monitor_live_attendance')
  );

-- Policies: Location Logs
DROP POLICY IF EXISTS hr_location_logs_select ON public.hr_attendance_location_logs;
CREATE POLICY hr_location_logs_select ON public.hr_attendance_location_logs
  FOR SELECT TO authenticated
  USING (
    employee_id = public.hr_employee_id_for_user(auth.uid())
    OR public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_monitor_live_attendance')
    OR public.has_permission(auth.uid(), 'hr_manage_location_settings')
  );

DROP POLICY IF EXISTS hr_location_logs_insert ON public.hr_attendance_location_logs;
CREATE POLICY hr_location_logs_insert ON public.hr_attendance_location_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    employee_id = public.hr_employee_id_for_user(auth.uid())
    OR public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_monitor_live_attendance')
  );

DROP POLICY IF EXISTS hr_location_logs_delete_expired ON public.hr_attendance_location_logs;
CREATE POLICY hr_location_logs_delete_expired ON public.hr_attendance_location_logs
  FOR DELETE TO authenticated
  USING (
    retention_expires_at IS NOT NULL
    AND retention_expires_at < now()
    AND (public.has_role(auth.uid(), 'admin') OR public.has_permission(auth.uid(), 'hr_manage_location_settings'))
  );

-- Policies: Employee Self-Service Requests
DROP POLICY IF EXISTS hr_attendance_requests_select ON public.hr_attendance_requests;
CREATE POLICY hr_attendance_requests_select ON public.hr_attendance_requests
  FOR SELECT TO authenticated
  USING (
    employee_id = public.hr_employee_id_for_user(auth.uid())
    OR public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_manage_attendance_requests')
  );

DROP POLICY IF EXISTS hr_attendance_requests_insert ON public.hr_attendance_requests;
CREATE POLICY hr_attendance_requests_insert ON public.hr_attendance_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    employee_id = public.hr_employee_id_for_user(auth.uid())
    AND user_id = auth.uid()
    AND status = 'pending'
  );

DROP POLICY IF EXISTS hr_attendance_requests_update ON public.hr_attendance_requests;
CREATE POLICY hr_attendance_requests_update ON public.hr_attendance_requests
  FOR UPDATE TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR public.has_permission(auth.uid(), 'hr_manage_attendance_requests')
    OR (user_id = auth.uid() AND status = 'pending')
  );

-- Additive Self-Service SELECT Policies on Existing HR Tables (own record ONLY)
DROP POLICY IF EXISTS hr_employees_self_select ON public.hr_employees;
CREATE POLICY hr_employees_self_select ON public.hr_employees
  FOR SELECT TO authenticated
  USING (linked_user_id = auth.uid() AND COALESCE(is_archived, false) = false);

DROP POLICY IF EXISTS hr_attendance_self_select ON public.hr_attendance_records;
CREATE POLICY hr_attendance_self_select ON public.hr_attendance_records
  FOR SELECT TO authenticated
  USING (employee_id = public.hr_employee_id_for_user(auth.uid()));

DROP POLICY IF EXISTS hr_payroll_items_self_select ON public.hr_payroll_items;
CREATE POLICY hr_payroll_items_self_select ON public.hr_payroll_items
  FOR SELECT TO authenticated
  USING (employee_id = public.hr_employee_id_for_user(auth.uid()));

DROP POLICY IF EXISTS hr_advances_self_select ON public.hr_advances;
CREATE POLICY hr_advances_self_select ON public.hr_advances
  FOR SELECT TO authenticated
  USING (employee_id = public.hr_employee_id_for_user(auth.uid()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.hr_mobile_attendance_settings TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.hr_employee_devices TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.hr_employee_authenticators TO authenticated, service_role;
GRANT ALL ON public.hr_webauthn_challenges TO service_role;
GRANT SELECT, INSERT ON public.hr_mobile_attendance_events TO authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON public.hr_attendance_location_logs TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.hr_attendance_requests TO authenticated, service_role;
