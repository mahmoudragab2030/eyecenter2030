-- Additive migration: allow storing a Google Maps link directly for HR Mobile Attendance
-- workplace verification without requiring manual latitude/longitude coordinates.
-- Strictly non-destructive: preserves all existing rows, columns, and policies.

ALTER TABLE public.hr_mobile_attendance_settings
  ADD COLUMN IF NOT EXISTS workplace_maps_url text;
