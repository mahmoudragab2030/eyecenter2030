// Service layer for HR Mobile Biometric Attendance, Approved Devices,
// Employee Self-Service Portal, and Attendance/Leave/Advance/Correction Requests.
// Strictly reuses existing HR tables and payroll/attendance calculation helpers.
import { supabase } from '@/integrations/supabase/client';
import type {
  HrAdvanceRecord,
  HrAdvanceRepaymentMethod,
  HrAttendanceRecord,
  HrEmployeeRecord,
  HrHolidayRecord,
  HrPayrollItemRecord,
  HrSettingsRecord,
} from './hrTypes';
import type {
  HrAttendanceLocationLogRecord,
  HrAttendanceRequestRecord,
  HrAttendanceRequestStatus,
  HrAttendanceRequestType,
  HrDeviceStatus,
  HrEmployeeAuthenticatorRecord,
  HrEmployeeDeviceRecord,
  HrMobileAdminBundle,
  HrMobileAttendanceEventRecord,
  HrMobileAttendanceSettingsRecord,
  HrMobileEventStatus,
  HrMobileEventType,
  HrMobilePunchPayload,
} from './hrMobileTypes';
import {
  DEFAULT_HR_MOBILE_SETTINGS,
  base64UrlDecode,
  base64UrlEncode,
  cairoServerDateAndHhmm,
  detectDeviceLabel,
  expandDateRangeInclusive,
  generateRandomChallenge,
  isWebAuthnSupported,
  normalizeGoogleMapsUrl,
  validateGpsForAttendance,
} from './hrMobileLogic';
import {
  computeAttendanceMetrics,
  createHrAdvanceRequest,
  getEffectiveBranchShift,
  recordHrAudit,
  saveManualOrCorrectedAttendance,
} from './hrService';

type Row = Record<string, any>;

interface ActorInfo {
  userId?: string;
  name: string;
}

const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const nullableNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export const mapHrMobileSettings = (r: Row | null | undefined): HrMobileAttendanceSettingsRecord => {
  if (!r) return { ...DEFAULT_HR_MOBILE_SETTINGS };
  return {
    id: num(r.id, 1),
    enabled: r.enabled === true,
    requireWebauthn: r.require_webauthn !== false,
    requireGps: r.require_gps !== false,
    enforceSingleDevice: r.enforce_single_device !== false,
    workplaceName: String(r.workplace_name || DEFAULT_HR_MOBILE_SETTINGS.workplaceName),
    workplaceMapsUrl: r.workplace_maps_url ? String(r.workplace_maps_url) : null,
    workplaceLatitude: nullableNum(r.workplace_latitude),
    workplaceLongitude: nullableNum(r.workplace_longitude),
    allowedRadiusMeters: Math.max(20, num(r.allowed_radius_meters, 100)),
    maxGpsAccuracyMeters: Math.max(10, num(r.max_gps_accuracy_meters, 80)),
    locationRetentionDays: Math.max(7, num(r.location_retention_days, 90)),
    duplicateWindowSeconds: Math.max(10, num(r.duplicate_window_seconds, 120)),
    allowLeaveRequests: r.allow_leave_requests !== false,
    allowAdvanceRequests: r.allow_advance_requests !== false,
    allowCorrectionRequests: r.allow_correction_requests !== false,
    updatedByName: r.updated_by_name ? String(r.updated_by_name) : undefined,
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
};

export const mapEmployeeDevice = (r: Row): HrEmployeeDeviceRecord => ({
  id: String(r.id),
  employeeId: String(r.employee_id),
  userId: String(r.user_id),
  deviceKey: String(r.device_key),
  deviceName: String(r.device_name || 'هاتف ذكي'),
  devicePlatform: r.device_platform ? String(r.device_platform) : undefined,
  userAgent: r.user_agent ? String(r.user_agent) : undefined,
  status: (['pending', 'approved', 'revoked'].includes(String(r.status))
    ? String(r.status)
    : 'pending') as HrDeviceStatus,
  isPrimary: r.is_primary === true,
  approvedByName: r.approved_by_name ? String(r.approved_by_name) : undefined,
  approvedAt: r.approved_at ? String(r.approved_at) : undefined,
  revokedByName: r.revoked_by_name ? String(r.revoked_by_name) : undefined,
  revokedAt: r.revoked_at ? String(r.revoked_at) : undefined,
  revocationReason: r.revocation_reason ? String(r.revocation_reason) : undefined,
  lastSeenAt: r.last_seen_at ? String(r.last_seen_at) : undefined,
  createdAt: String(r.created_at || ''),
  updatedAt: String(r.updated_at || ''),
});

export const mapEmployeeAuthenticator = (r: Row): HrEmployeeAuthenticatorRecord => ({
  id: String(r.id),
  employeeId: String(r.employee_id),
  deviceId: r.device_id ? String(r.device_id) : undefined,
  userId: String(r.user_id),
  credentialId: String(r.credential_id),
  publicKeySpki: String(r.public_key_spki || ''),
  algorithm: String(r.algorithm || 'ES256'),
  signCount: Math.max(0, num(r.sign_count, 0)),
  transports: Array.isArray(r.transports) ? r.transports.map(String) : [],
  aaguid: r.aaguid ? String(r.aaguid) : undefined,
  label: r.label ? String(r.label) : undefined,
  isActive: r.is_active !== false,
  lastUsedAt: r.last_used_at ? String(r.last_used_at) : undefined,
  revokedByName: r.revoked_by_name ? String(r.revoked_by_name) : undefined,
  revokedAt: r.revoked_at ? String(r.revoked_at) : undefined,
  createdAt: String(r.created_at || ''),
});

export const mapMobileAttendanceEvent = (r: Row): HrMobileAttendanceEventRecord => ({
  id: String(r.id),
  employeeId: String(r.employee_id),
  userId: r.user_id ? String(r.user_id) : undefined,
  deviceId: r.device_id ? String(r.device_id) : undefined,
  authenticatorId: r.authenticator_id ? String(r.authenticator_id) : undefined,
  attendanceRecordId: r.attendance_record_id ? String(r.attendance_record_id) : undefined,
  eventType: (r.event_type === 'check_out' ? 'check_out' : 'check_in') as HrMobileEventType,
  eventStatus: (r.event_status === 'accepted' ? 'accepted' : 'rejected') as HrMobileEventStatus,
  rejectionCode: r.rejection_code ? String(r.rejection_code) : undefined,
  rejectionReason: r.rejection_reason ? String(r.rejection_reason) : undefined,
  attendanceDate: r.attendance_date ? String(r.attendance_date) : undefined,
  serverHhmm: r.server_hhmm ? String(r.server_hhmm) : undefined,
  serverTimestamp: String(r.server_timestamp || r.created_at || ''),
  latitude: nullableNum(r.latitude),
  longitude: nullableNum(r.longitude),
  accuracyMeters: nullableNum(r.accuracy_meters),
  distanceMeters: nullableNum(r.distance_meters),
  allowedRadiusMeters: nullableNum(r.allowed_radius_meters),
  webauthnVerified: r.webauthn_verified === true,
  deviceInfo: r.device_info && typeof r.device_info === 'object' ? (r.device_info as Record<string, unknown>) : {},
  createdAt: String(r.created_at || ''),
});

export const mapLocationLog = (r: Row): HrAttendanceLocationLogRecord => ({
  id: String(r.id),
  mobileEventId: r.mobile_event_id ? String(r.mobile_event_id) : undefined,
  employeeId: String(r.employee_id),
  eventType: (r.event_type === 'check_out' ? 'check_out' : 'check_in') as HrMobileEventType,
  eventStatus: (r.event_status === 'accepted' ? 'accepted' : 'rejected') as HrMobileEventStatus,
  latitude: nullableNum(r.latitude),
  longitude: nullableNum(r.longitude),
  accuracyMeters: nullableNum(r.accuracy_meters),
  distanceMeters: nullableNum(r.distance_meters),
  isWithinRadius: r.is_within_radius === true,
  retentionExpiresAt: r.retention_expires_at ? String(r.retention_expires_at) : undefined,
  recordedAt: String(r.recorded_at || ''),
});

export const mapAttendanceRequest = (r: Row): HrAttendanceRequestRecord => ({
  id: String(r.id),
  employeeId: String(r.employee_id),
  userId: String(r.user_id),
  requestType: (['leave', 'advance', 'correction'].includes(String(r.request_type))
    ? String(r.request_type)
    : 'leave') as HrAttendanceRequestType,
  status: (['pending', 'approved', 'rejected', 'cancelled'].includes(String(r.status))
    ? String(r.status)
    : 'pending') as HrAttendanceRequestStatus,
  leaveType: r.leave_type ? String(r.leave_type) : undefined,
  startDate: r.start_date ? String(r.start_date) : undefined,
  endDate: r.end_date ? String(r.end_date) : undefined,
  requestedAmount: nullableNum(r.requested_amount),
  repaymentMethod: r.repayment_method ? String(r.repayment_method) : undefined,
  attendanceDate: r.attendance_date ? String(r.attendance_date) : undefined,
  requestedArrivalTime: r.requested_arrival_time ? String(r.requested_arrival_time) : undefined,
  requestedDepartureTime: r.requested_departure_time ? String(r.requested_departure_time) : undefined,
  reason: String(r.reason || ''),
  linkedAdvanceId: r.linked_advance_id ? String(r.linked_advance_id) : undefined,
  linkedAttendanceId: r.linked_attendance_id ? String(r.linked_attendance_id) : undefined,
  reviewedByName: r.reviewed_by_name ? String(r.reviewed_by_name) : undefined,
  reviewedAt: r.reviewed_at ? String(r.reviewed_at) : undefined,
  decisionNote: r.decision_note ? String(r.decision_note) : undefined,
  createdAt: String(r.created_at || ''),
  updatedAt: String(r.updated_at || ''),
});

const mapSelfEmployee = (r: Row): HrEmployeeRecord => ({
  id: String(r.id),
  employeeCode: String(r.employee_code || ''),
  fullName: String(r.full_name || ''),
  nationalId: r.national_id ? String(r.national_id) : undefined,
  mobileNumber: String(r.mobile_number || ''),
  altMobileNumber: r.alt_mobile_number ? String(r.alt_mobile_number) : undefined,
  address: r.address ? String(r.address) : undefined,
  governorate: r.governorate ? String(r.governorate) : undefined,
  dateOfBirth: r.date_of_birth ? String(r.date_of_birth) : undefined,
  gender: r.gender === 'أنثى' ? 'أنثى' : 'ذكر',
  photoUrl: r.photo_url ? String(r.photo_url) : undefined,
  jobTitle: String(r.job_title || ''),
  department: String(r.department || ''),
  branchId: r.branch_id ? String(r.branch_id) : undefined,
  branchName: r.branch_name ? String(r.branch_name) : undefined,
  linkedUserId: r.linked_user_id ? String(r.linked_user_id) : undefined,
  biometricCode: r.biometric_code ? String(r.biometric_code) : undefined,
  employmentStartDate: String(r.employment_start_date || r.hire_date || ''),
  contractType: String(r.contract_type || 'عقد غير محدد المدة'),
  contractExpiryDate: r.contract_expiry_date ? String(r.contract_expiry_date) : undefined,
  employmentStatus: String(r.employment_status || 'active') as HrEmployeeRecord['employmentStatus'],
  isActive: r.is_active !== false,
  isArchived: r.is_archived === true,
  basicSalary: num(r.basic_salary),
  fixedAllowances: num(r.fixed_allowances),
  variableAllowances: num(r.variable_allowances),
  paymentMethod: String(r.payment_method || 'cash') as HrEmployeeRecord['paymentMethod'],
  documents: Array.isArray(r.documents) ? r.documents : [],
  notes: r.notes ? String(r.notes) : undefined,
  createdAt: String(r.created_at || ''),
  updatedAt: String(r.updated_at || ''),
});

const mapSelfAttendance = (r: Row): HrAttendanceRecord => ({
  id: String(r.id),
  employeeId: String(r.employee_id),
  attendanceDate: String(r.attendance_date),
  branchId: r.branch_id ? String(r.branch_id) : undefined,
  branchName: r.branch_name ? String(r.branch_name) : undefined,
  scheduledShift: String(r.scheduled_shift || 'الدوام الرسمي'),
  officialArrivalTime: String(r.official_arrival_time || '09:00'),
  officialDepartureTime: String(r.official_departure_time || '17:00'),
  actualArrivalTime: r.actual_arrival_time ? String(r.actual_arrival_time) : undefined,
  actualDepartureTime: r.actual_departure_time ? String(r.actual_departure_time) : undefined,
  workingMinutes: num(r.working_minutes),
  lateMinutes: num(r.late_minutes),
  earlyDepartureMinutes: num(r.early_departure_minutes),
  overtimeMinutes: num(r.overtime_minutes),
  status: String(r.status || 'present') as HrAttendanceRecord['status'],
  source: String(r.source || 'check_in_out') as HrAttendanceRecord['source'],
  correctionReason: r.correction_reason ? String(r.correction_reason) : undefined,
  modificationHistory: Array.isArray(r.modification_history) ? r.modification_history : [],
  notes: r.notes ? String(r.notes) : undefined,
  createdByName: r.created_by_name ? String(r.created_by_name) : undefined,
  updatedByName: r.updated_by_name ? String(r.updated_by_name) : undefined,
  createdAt: String(r.created_at || ''),
  updatedAt: String(r.updated_at || ''),
});

const mapSelfPayrollItem = (r: Row): HrPayrollItemRecord => ({
  id: String(r.id),
  payrollId: String(r.payroll_id),
  employeeId: String(r.employee_id),
  payrollMonth: String(r.payroll_month),
  employeeCodeSnapshot: String(r.employee_code_snapshot || ''),
  employeeNameSnapshot: String(r.employee_name_snapshot || ''),
  branchNameSnapshot: r.branch_name_snapshot ? String(r.branch_name_snapshot) : undefined,
  departmentSnapshot: r.department_snapshot ? String(r.department_snapshot) : undefined,
  basicSalary: num(r.basic_salary),
  fixedAllowances: num(r.fixed_allowances),
  variableAllowances: num(r.variable_allowances),
  overtimeHours: num(r.overtime_hours),
  overtimeAmount: num(r.overtime_amount),
  bonusesAmount: num(r.bonuses_amount),
  grossSalary: num(r.gross_salary),
  absenceDeduction: num(r.absence_deduction),
  lateDeduction: num(r.late_deduction),
  penaltiesAmount: num(r.penalties_amount),
  advanceDeduction: num(r.advance_deduction),
  otherDeductions: num(r.other_deductions),
  totalDeductions: num(r.total_deductions),
  netSalary: num(r.net_salary),
  attendanceDays: num(r.attendance_days),
  absentDays: num(r.absent_days),
  lateMinutes: num(r.late_minutes),
  earlyDepartureMinutes: num(r.early_departure_minutes),
  manualAdjustment: num(r.manual_adjustment),
  manualAdjustmentNote: r.manual_adjustment_note ? String(r.manual_adjustment_note) : undefined,
  paymentStatus: (['unpaid', 'partial', 'paid'].includes(String(r.payment_status))
    ? String(r.payment_status)
    : 'unpaid') as HrPayrollItemRecord['paymentStatus'],
  paidAmount: nullableNum(r.paid_amount) ?? undefined,
  paymentMethod: String(r.payment_method || 'cash') as HrPayrollItemRecord['paymentMethod'],
  paymentDate: r.payment_date ? String(r.payment_date) : undefined,
  paymentReference: r.payment_reference ? String(r.payment_reference) : undefined,
  paidByName: r.paid_by_name ? String(r.paid_by_name) : undefined,
  appliedAdvanceIds: Array.isArray(r.applied_advance_ids) ? r.applied_advance_ids.map(String) : [],
  appliedDeductionIds: Array.isArray(r.applied_deduction_ids) ? r.applied_deduction_ids.map(String) : [],
  appliedBonusIds: Array.isArray(r.applied_bonus_ids) ? r.applied_bonus_ids.map(String) : [],
  componentBreakdown: r.component_breakdown && typeof r.component_breakdown === 'object' ? r.component_breakdown : undefined,
  notes: r.notes ? String(r.notes) : undefined,
  updatedAt: String(r.updated_at || ''),
});

const mapSelfAdvance = (r: Row): HrAdvanceRecord => ({
  id: String(r.id),
  requestNumber: String(r.request_number || ''),
  employeeId: String(r.employee_id),
  requestedByUserId: r.requested_by_user_id ? String(r.requested_by_user_id) : undefined,
  requestDate: String(r.request_date || ''),
  requestedAmount: num(r.requested_amount),
  approvedAmount: num(r.approved_amount),
  reason: String(r.reason || ''),
  approvalStatus: String(r.approval_status || 'pending') as HrAdvanceRecord['approvalStatus'],
  approvedByName: r.approved_by_name ? String(r.approved_by_name) : undefined,
  approvedAt: r.approved_at ? String(r.approved_at) : undefined,
  rejectionReason: r.rejection_reason ? String(r.rejection_reason) : undefined,
  disbursementDate: r.disbursement_date ? String(r.disbursement_date) : undefined,
  repaymentMethod: String(r.repayment_method || 'full_next_payroll') as HrAdvanceRepaymentMethod,
  installmentAmount: num(r.installment_amount),
  installmentsCount: Math.max(1, num(r.installments_count, 1)),
  remainingBalance: num(r.remaining_balance),
  deductionStartMonth: String(r.deduction_start_month || ''),
  advanceStatus: String(r.advance_status || 'pending_approval') as HrAdvanceRecord['advanceStatus'],
  notes: r.notes ? String(r.notes) : undefined,
  createdByName: r.created_by_name ? String(r.created_by_name) : undefined,
  createdAt: String(r.created_at || ''),
});

export async function fetchAuthoritativeServerClock(): Promise<{
  attendanceDate: string;
  serverHhmm: string;
  serverTimestamp: string;
  source: 'rpc' | 'api' | 'fallback';
}> {
  try {
    const { data, error } = await (supabase as any).rpc('hr_get_server_clock');
    if (!error && data && typeof data === 'object') {
      const d = data as Row;
      if (d.attendance_date && d.server_hhmm && d.server_timestamp) {
        return {
          attendanceDate: String(d.attendance_date),
          serverHhmm: String(d.server_hhmm),
          serverTimestamp: String(d.server_timestamp),
          source: 'rpc',
        };
      }
    }
  } catch {
    // Fall through
  }

  try {
    if (typeof fetch === 'function') {
      const res = await fetch('/api/public/hr-mobile-attendance', {
        method: 'GET',
        cache: 'no-store',
      });
      if (res.ok) {
        const d = (await res.json()) as Row;
        if (d.attendanceDate && d.serverHhmm && d.serverTimestamp) {
          return {
            attendanceDate: String(d.attendanceDate),
            serverHhmm: String(d.serverHhmm),
            serverTimestamp: String(d.serverTimestamp),
            source: 'api',
          };
        }
      }
    }
  } catch {
    // Fall through
  }

  return { ...cairoServerDateAndHhmm(new Date()), source: 'fallback' };
}

export async function loadHrMobileSettings(): Promise<HrMobileAttendanceSettingsRecord> {
  const { data, error } = await supabase
    .from('hr_mobile_attendance_settings' as any)
    .select('*')
    .eq('id', 1)
    .maybeSingle();
  if (error) return { ...DEFAULT_HR_MOBILE_SETTINGS };
  return mapHrMobileSettings(data as Row | null);
}

export async function saveHrMobileSettings(
  next: Partial<HrMobileAttendanceSettingsRecord>,
  actor: ActorInfo,
): Promise<HrMobileAttendanceSettingsRecord> {
  const current = await loadHrMobileSettings();
  const rawMapsUrl =
    next.workplaceMapsUrl !== undefined
      ? (next.workplaceMapsUrl ? next.workplaceMapsUrl.trim() : '')
      : (current.workplaceMapsUrl ? current.workplaceMapsUrl.trim() : '');
  const normalizedMapsUrl = rawMapsUrl ? normalizeGoogleMapsUrl(rawMapsUrl) : null;
  if (rawMapsUrl && !normalizedMapsUrl) {
    throw new Error('رابط موقع العمل غير صالح. يرجى لصق رابط صحيح من Google Maps فقط.');
  }

  const payload = {
    id: 1,
    enabled: next.enabled ?? current.enabled,
    require_webauthn: next.requireWebauthn ?? current.requireWebauthn,
    require_gps: next.requireGps ?? current.requireGps,
    enforce_single_device: next.enforceSingleDevice ?? current.enforceSingleDevice,
    workplace_name: (next.workplaceName ?? current.workplaceName).trim() || 'مركز برادة للعيون',
    workplace_maps_url: normalizedMapsUrl,
    workplace_latitude:
      next.workplaceLatitude !== undefined ? next.workplaceLatitude : current.workplaceLatitude,
    workplace_longitude:
      next.workplaceLongitude !== undefined ? next.workplaceLongitude : current.workplaceLongitude,
    allowed_radius_meters: Math.max(20, Math.min(5000, Math.round(next.allowedRadiusMeters ?? current.allowedRadiusMeters))),
    max_gps_accuracy_meters: Math.max(10, Math.min(500, Math.round(next.maxGpsAccuracyMeters ?? current.maxGpsAccuracyMeters))),
    location_retention_days: Math.max(7, Math.min(365, Math.round(next.locationRetentionDays ?? current.locationRetentionDays))),
    duplicate_window_seconds: Math.max(10, Math.min(3600, Math.round(next.duplicateWindowSeconds ?? current.duplicateWindowSeconds))),
    allow_leave_requests: next.allowLeaveRequests ?? current.allowLeaveRequests,
    allow_advance_requests: next.allowAdvanceRequests ?? current.allowAdvanceRequests,
    allow_correction_requests: next.allowCorrectionRequests ?? current.allowCorrectionRequests,
    updated_by_staff_id: actor.userId || null,
    updated_by_name: actor.name,
    updated_at: new Date().toISOString(),
  };

  const hasCoords = payload.workplace_latitude !== null && payload.workplace_longitude !== null;
  const hasMapsUrl = Boolean(payload.workplace_maps_url);
  if (payload.enabled && payload.require_gps && !hasCoords && !hasMapsUrl) {
    throw new Error('يرجى لصق رابط Google Maps أو تحديد إحداثيات موقع العمل قبل تفعيل الحضور بالهاتف مع GPS');
  }

  const { data: existing } = await supabase
    .from('hr_mobile_attendance_settings' as any)
    .select('id')
    .eq('id', 1)
    .maybeSingle();

  const res = existing
    ? await supabase.from('hr_mobile_attendance_settings' as any).update(payload as any).eq('id', 1).select('*').single()
    : await supabase.from('hr_mobile_attendance_settings' as any).insert([payload] as any).select('*').single();

  if (res.error || !res.data) {
    throw new Error(res.error?.message || 'تعذر حفظ إعدادات الحضور بالهاتف');
  }

  await recordHrAudit({
    actor,
    action: 'MOBILE_ATTENDANCE_SETTINGS_UPDATED',
    entityType: 'hr_mobile_attendance_settings',
    entityId: '1',
    summary: `تحديث إعدادات الحضور بالهاتف (${payload.enabled ? 'مفعّل' : 'معطّل'}، النطاق ${payload.allowed_radius_meters} م)`,
    previousValues: current,
    newValues: payload,
  });

  return mapHrMobileSettings(res.data as Row);
}

export async function loadHrMobileAdminBundle(): Promise<HrMobileAdminBundle> {
  const [settings, devicesRes, authsRes, eventsRes, locRes, reqsRes] = await Promise.all([
    loadHrMobileSettings(),
    supabase.from('hr_employee_devices' as any).select('*').order('created_at', { ascending: false }),
    supabase.from('hr_employee_authenticators' as any).select('*').order('created_at', { ascending: false }),
    supabase.from('hr_mobile_attendance_events' as any).select('*').order('server_timestamp', { ascending: false }).limit(200),
    supabase.from('hr_attendance_location_logs' as any).select('*').order('recorded_at', { ascending: false }).limit(200),
    supabase.from('hr_attendance_requests' as any).select('*').order('created_at', { ascending: false }).limit(200),
  ]);

  return {
    settings,
    devices: Array.isArray(devicesRes.data) ? (devicesRes.data as Row[]).map(mapEmployeeDevice) : [],
    authenticators: Array.isArray(authsRes.data) ? (authsRes.data as Row[]).map(mapEmployeeAuthenticator) : [],
    events: Array.isArray(eventsRes.data) ? (eventsRes.data as Row[]).map(mapMobileAttendanceEvent) : [],
    locationLogs: Array.isArray(locRes.data) ? (locRes.data as Row[]).map(mapLocationLog) : [],
    requests: Array.isArray(reqsRes.data) ? (reqsRes.data as Row[]).map(mapAttendanceRequest) : [],
  };
}

export interface EmployeeSelfServiceBundle {
  employee: HrEmployeeRecord | null;
  settings: HrMobileAttendanceSettingsRecord;
  hrSettings: HrSettingsRecord | null;
  holidays: HrHolidayRecord[];
  devices: HrEmployeeDeviceRecord[];
  authenticators: HrEmployeeAuthenticatorRecord[];
  attendanceRecords: HrAttendanceRecord[];
  payrollItems: HrPayrollItemRecord[];
  advances: HrAdvanceRecord[];
  requests: HrAttendanceRequestRecord[];
  events: HrMobileAttendanceEventRecord[];
}

export async function loadMySelfServiceBundle(
  userId: string,
  hrSettings: HrSettingsRecord | null,
  holidays: HrHolidayRecord[],
): Promise<EmployeeSelfServiceBundle> {
  const settings = await loadHrMobileSettings();
  if (!userId) {
    return { employee: null, settings, hrSettings, holidays, devices: [], authenticators: [], attendanceRecords: [], payrollItems: [], advances: [], requests: [], events: [] };
  }

  const { data: empRow } = await supabase
    .from('hr_employees' as any)
    .select('*')
    .eq('linked_user_id', userId)
    .maybeSingle();

  if (!empRow || (empRow as Row).is_archived === true) {
    return { employee: null, settings, hrSettings, holidays, devices: [], authenticators: [], attendanceRecords: [], payrollItems: [], advances: [], requests: [], events: [] };
  }

  const employee = mapSelfEmployee(empRow as Row);
  const [devRes, authRes, attRes, payRes, advRes, reqRes, evtRes] = await Promise.all([
    supabase.from('hr_employee_devices' as any).select('*').eq('employee_id', employee.id).order('created_at', { ascending: false }),
    supabase.from('hr_employee_authenticators' as any).select('*').eq('employee_id', employee.id).order('created_at', { ascending: false }),
    supabase.from('hr_attendance_records' as any).select('*').eq('employee_id', employee.id).order('attendance_date', { ascending: false }).limit(120),
    supabase.from('hr_payroll_items' as any).select('*').eq('employee_id', employee.id).order('payroll_month', { ascending: false }),
    supabase.from('hr_advances' as any).select('*').eq('employee_id', employee.id).order('created_at', { ascending: false }),
    supabase.from('hr_attendance_requests' as any).select('*').eq('employee_id', employee.id).order('created_at', { ascending: false }),
    supabase.from('hr_mobile_attendance_events' as any).select('*').eq('employee_id', employee.id).order('server_timestamp', { ascending: false }).limit(40),
  ]);

  return {
    employee,
    settings,
    hrSettings,
    holidays,
    devices: Array.isArray(devRes.data) ? (devRes.data as Row[]).map(mapEmployeeDevice) : [],
    authenticators: Array.isArray(authRes.data) ? (authRes.data as Row[]).map(mapEmployeeAuthenticator) : [],
    attendanceRecords: Array.isArray(attRes.data) ? (attRes.data as Row[]).map(mapSelfAttendance) : [],
    payrollItems: Array.isArray(payRes.data) ? (payRes.data as Row[]).map(mapSelfPayrollItem) : [],
    advances: Array.isArray(advRes.data) ? (advRes.data as Row[]).map(mapSelfAdvance) : [],
    requests: Array.isArray(reqRes.data) ? (reqRes.data as Row[]).map(mapAttendanceRequest) : [],
    events: Array.isArray(evtRes.data) ? (evtRes.data as Row[]).map(mapMobileAttendanceEvent) : [],
  };
}

export async function registerEmployeeDeviceAndPasskey(params: {
  employee: HrEmployeeRecord;
  userId: string;
  deviceKey: string;
  customDeviceName?: string;
  attemptWebAuthn?: boolean;
}): Promise<{
  device: HrEmployeeDeviceRecord;
  authenticator: HrEmployeeAuthenticatorRecord | null;
  webauthnRegistered: boolean;
}> {
  if (!params.employee.linkedUserId || params.employee.linkedUserId !== params.userId) {
    throw new Error('لا يمكن تسجيل جهاز إلا لحساب الموظف المرتبط بالمستخدم الحالي');
  }

  const detected = detectDeviceLabel();
  const deviceName = (params.customDeviceName || '').trim() || detected.deviceName;
  const nowIso = new Date().toISOString();

  const { data: existingDev } = await supabase
    .from('hr_employee_devices' as any)
    .select('*')
    .eq('employee_id', params.employee.id)
    .eq('device_key', params.deviceKey)
    .maybeSingle();

  let device: HrEmployeeDeviceRecord;
  if (existingDev) {
    const res = await supabase
      .from('hr_employee_devices' as any)
      .update({
        device_name: deviceName,
        device_platform: detected.devicePlatform,
        user_agent: detected.userAgent,
        last_seen_at: nowIso,
        updated_at: nowIso,
      } as any)
      .eq('id', (existingDev as Row).id)
      .select('*')
      .single();
    if (res.error || !res.data) throw new Error(res.error?.message || 'تعذر تحديث بيانات الجهاز');
    device = mapEmployeeDevice(res.data as Row);
  } else {
    const res = await supabase
      .from('hr_employee_devices' as any)
      .insert([
        {
          employee_id: params.employee.id,
          user_id: params.userId,
          device_key: params.deviceKey,
          device_name: deviceName,
          device_platform: detected.devicePlatform,
          user_agent: detected.userAgent,
          status: 'pending',
          is_primary: false,
          last_seen_at: nowIso,
          created_at: nowIso,
          updated_at: nowIso,
        },
      ] as any)
      .select('*')
      .single();
    if (res.error || !res.data) throw new Error(res.error?.message || 'تعذر تسجيل طلب اعتماد الجهاز');
    device = mapEmployeeDevice(res.data as Row);
  }

  let authenticator: HrEmployeeAuthenticatorRecord | null = null;
  let webauthnRegistered = false;

  if (params.attemptWebAuthn !== false && isWebAuthnSupported()) {
    try {
      const challengeStr = generateRandomChallenge();
      const userIdBytes = new TextEncoder().encode(params.userId);
      const cred = (await navigator.credentials.create({
        publicKey: {
          challenge: base64UrlDecode(challengeStr),
          rp: { name: 'مركز برادة للعيون — الموارد البشرية' },
          user: {
            id: userIdBytes,
            name: params.employee.employeeCode || params.employee.fullName,
            displayName: params.employee.fullName,
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'preferred',
          },
          timeout: 60000,
          attestation: 'none',
        },
      })) as PublicKeyCredential | null;

      if (cred) {
        const resp = cred.response as AuthenticatorAttestationResponse;
        const pubKeyBuf = typeof resp.getPublicKey === 'function' ? resp.getPublicKey() : null;
        const alg = typeof resp.getPublicKeyAlgorithm === 'function' ? resp.getPublicKeyAlgorithm() : -7;
        const transports = typeof resp.getTransports === 'function' ? resp.getTransports() : [];
        const publicKeySpki = pubKeyBuf ? base64UrlEncode(pubKeyBuf) : base64UrlEncode(resp.attestationObject);

        const authRes = await supabase
          .from('hr_employee_authenticators' as any)
          .insert([
            {
              employee_id: params.employee.id,
              device_id: device.id,
              user_id: params.userId,
              credential_id: cred.id,
              public_key_spki: publicKeySpki,
              algorithm: alg === -257 ? 'RS256' : 'ES256',
              sign_count: 0,
              transports,
              label: deviceName,
              is_active: true,
              created_at: nowIso,
            },
          ] as any)
          .select('*')
          .single();

        if (!authRes.error && authRes.data) {
          authenticator = mapEmployeeAuthenticator(authRes.data as Row);
          webauthnRegistered = true;
        }
      }
    } catch {
      // Graceful fallback in unsupported contexts
    }
  }

  return { device, authenticator, webauthnRegistered };
}

export async function verifyEmployeePasskeyAssertion(params: {
  authenticators: HrEmployeeAuthenticatorRecord[];
}): Promise<{
  verified: boolean;
  credentialId?: string;
  challenge?: string;
  authenticatorData?: string;
  signature?: string;
  error?: string;
}> {
  const active = params.authenticators.filter((a) => a.isActive);
  if (!active.length) return { verified: false, error: 'لا يوجد مفتاح أمان (Passkey) مفعّل لهذا الجهاز بعد' };
  if (!isWebAuthnSupported()) return { verified: false, error: 'هذا المتصفح لا يدعم التحقق البيومتري WebAuthn / Passkeys' };

  try {
    let challenge = generateRandomChallenge();
    try {
      const chRes = await fetch('/api/public/hr-mobile-attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'issue-challenge' }),
      });
      if (chRes.ok) {
        const chData = (await chRes.json()) as Row;
        if (typeof chData.challenge === 'string' && chData.challenge.length >= 16) {
          challenge = chData.challenge;
        }
      }
    } catch {
      // Keep CSPRNG challenge
    }

    const assertion = (await navigator.credentials.get({
      publicKey: {
        challenge: base64UrlDecode(challenge),
        allowCredentials: active.map((a) => ({
          type: 'public-key',
          id: base64UrlDecode(a.credentialId),
          transports: a.transports as AuthenticatorTransport[],
        })),
        userVerification: 'required',
        timeout: 60000,
      },
    })) as PublicKeyCredential | null;

    if (!assertion) return { verified: false, error: 'تم إلغاء التحقق من بصمة الجهاز' };
    const resp = assertion.response as AuthenticatorAssertionResponse;
    return {
      verified: true,
      credentialId: assertion.id,
      challenge,
      authenticatorData: base64UrlEncode(resp.authenticatorData),
      signature: base64UrlEncode(resp.signature),
    };
  } catch {
    return { verified: false, error: 'تعذر إتمام التحقق البيومتري عبر الهاتف' };
  }
}

export async function approveEmployeeDevice(params: {
  device: HrEmployeeDeviceRecord;
  enforceSingleDevice: boolean;
  actor: ActorInfo;
  employeeName?: string;
}): Promise<HrEmployeeDeviceRecord> {
  const nowIso = new Date().toISOString();

  if (params.enforceSingleDevice) {
    const { data: existingOthers } = await supabase
      .from('hr_employee_devices' as any)
      .select('id')
      .eq('employee_id', params.device.employeeId)
      .eq('status', 'approved')
      .neq('id', params.device.id);

    if (Array.isArray(existingOthers)) {
      for (const old of existingOthers as Row[]) {
        await supabase
          .from('hr_employee_devices' as any)
          .update({
            status: 'revoked',
            is_primary: false,
            revoked_by_staff_id: params.actor.userId || null,
            revoked_by_name: params.actor.name,
            revoked_at: nowIso,
            revocation_reason: 'تم استبدال الجهاز بجهاز جديد معتمد',
            updated_at: nowIso,
          } as any)
          .eq('id', old.id);

        await supabase
          .from('hr_employee_authenticators' as any)
          .update({ is_active: false, revoked_by_name: params.actor.name, revoked_at: nowIso } as any)
          .eq('device_id', old.id)
          .eq('is_active', true);
      }
    }
  }

  const { data, error } = await supabase
    .from('hr_employee_devices' as any)
    .update({
      status: 'approved',
      is_primary: true,
      approved_by_staff_id: params.actor.userId || null,
      approved_by_name: params.actor.name,
      approved_at: nowIso,
      revocation_reason: null,
      updated_at: nowIso,
    } as any)
    .eq('id', params.device.id)
    .select('*')
    .single();

  if (error || !data) throw new Error(error?.message || 'تعذر اعتماد الجهاز');

  await recordHrAudit({
    actor: params.actor,
    action: 'MOBILE_DEVICE_APPROVED',
    entityType: 'hr_employee_devices',
    entityId: params.device.id,
    summary: `اعتماد هاتف ${params.device.deviceName}${params.employeeName ? ` للموظف ${params.employeeName}` : ''}`,
    newValues: { status: 'approved', is_primary: true, device_key: params.device.deviceKey },
  });

  return mapEmployeeDevice(data as Row);
}

export async function revokeEmployeeDevice(params: {
  device: HrEmployeeDeviceRecord;
  reason: string;
  actor: ActorInfo;
  employeeName?: string;
}): Promise<HrEmployeeDeviceRecord> {
  const reason = params.reason.trim();
  if (!reason) throw new Error('يجب إدخال سبب إلغاء اعتماد الجهاز');
  const nowIso = new Date().toISOString();

  const { data, error } = await supabase
    .from('hr_employee_devices' as any)
    .update({
      status: 'revoked',
      is_primary: false,
      revoked_by_staff_id: params.actor.userId || null,
      revoked_by_name: params.actor.name,
      revoked_at: nowIso,
      revocation_reason: reason,
      updated_at: nowIso,
    } as any)
    .eq('id', params.device.id)
    .select('*')
    .single();

  if (error || !data) throw new Error(error?.message || 'تعذر إلغاء اعتماد الجهاز');

  await supabase
    .from('hr_employee_authenticators' as any)
    .update({ is_active: false, revoked_by_name: params.actor.name, revoked_at: nowIso } as any)
    .eq('device_id', params.device.id)
    .eq('is_active', true);

  await recordHrAudit({
    actor: params.actor,
    action: 'MOBILE_DEVICE_REVOKED',
    entityType: 'hr_employee_devices',
    entityId: params.device.id,
    summary: `إيقاف هاتف ${params.device.deviceName}${params.employeeName ? ` للموظف ${params.employeeName}` : ''} — السبب: ${reason}`,
    newValues: { status: 'revoked', revocation_reason: reason },
  });

  return mapEmployeeDevice(data as Row);
}

export async function revokeEmployeeAuthenticator(params: {
  authenticator: HrEmployeeAuthenticatorRecord;
  actor: ActorInfo;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const { error } = await supabase
    .from('hr_employee_authenticators' as any)
    .update({ is_active: false, revoked_by_name: params.actor.name, revoked_at: nowIso } as any)
    .eq('id', params.authenticator.id);

  if (error) throw new Error(error.message || 'تعذر تعطيل مفتاح الأمان');

  await recordHrAudit({
    actor: params.actor,
    action: 'MOBILE_AUTHENTICATOR_REVOKED',
    entityType: 'hr_employee_authenticators',
    entityId: params.authenticator.id,
    summary: `تعطيل مفتاح WebAuthn للجهاز ${params.authenticator.label || params.authenticator.credentialId.slice(0, 12)}`,
  });
}

async function logMobileEventAndLocation(params: {
  employeeId: string;
  userId: string;
  deviceId?: string;
  authenticatorId?: string;
  attendanceRecordId?: string;
  eventType: HrMobileEventType;
  eventStatus: HrMobileEventStatus;
  rejectionCode?: string;
  rejectionReason?: string;
  attendanceDate: string;
  serverHhmm: string;
  serverTimestamp: string;
  latitude?: number | null;
  longitude?: number | null;
  accuracyMeters?: number | null;
  distanceMeters?: number | null;
  allowedRadiusMeters: number;
  retentionDays: number;
  webauthnVerified: boolean;
  isWithinRadius: boolean;
  deviceInfo: Record<string, unknown>;
}): Promise<HrMobileAttendanceEventRecord | null> {
  const { data: evtRow } = await supabase
    .from('hr_mobile_attendance_events' as any)
    .insert([
      {
        employee_id: params.employeeId,
        user_id: params.userId,
        device_id: params.deviceId || null,
        authenticator_id: params.authenticatorId || null,
        attendance_record_id: params.attendanceRecordId || null,
        event_type: params.eventType,
        event_status: params.eventStatus,
        rejection_code: params.rejectionCode || null,
        rejection_reason: params.rejectionReason || null,
        attendance_date: params.attendanceDate,
        server_hhmm: params.serverHhmm,
        server_timestamp: params.serverTimestamp,
        latitude: params.latitude ?? null,
        longitude: params.longitude ?? null,
        accuracy_meters: params.accuracyMeters ?? null,
        distance_meters: params.distanceMeters ?? null,
        allowed_radius_meters: params.allowedRadiusMeters,
        webauthn_verified: params.webauthnVerified,
        device_info: params.deviceInfo,
        created_at: params.serverTimestamp,
      },
    ] as any)
    .select('*')
    .single();

  if (params.latitude !== null && params.latitude !== undefined && params.longitude !== null && params.longitude !== undefined) {
    const retentionExpiresAt = new Date(
      new Date(params.serverTimestamp).getTime() + params.retentionDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    await supabase.from('hr_attendance_location_logs' as any).insert([
      {
        mobile_event_id: evtRow ? (evtRow as Row).id : null,
        employee_id: params.employeeId,
        event_type: params.eventType,
        event_status: params.eventStatus,
        latitude: params.latitude,
        longitude: params.longitude,
        accuracy_meters: params.accuracyMeters ?? null,
        distance_meters: params.distanceMeters ?? null,
        is_within_radius: params.isWithinRadius,
        retention_expires_at: retentionExpiresAt,
        recorded_at: params.serverTimestamp,
      },
    ] as any);
  }

  return evtRow ? mapMobileAttendanceEvent(evtRow as Row) : null;
}

export async function submitMobileAttendancePunch(params: {
  employee: HrEmployeeRecord;
  userId: string;
  payload: HrMobilePunchPayload;
  settings: HrMobileAttendanceSettingsRecord;
  hrSettings: HrSettingsRecord;
  devices: HrEmployeeDeviceRecord[];
  authenticators: HrEmployeeAuthenticatorRecord[];
  recentEvents: HrMobileAttendanceEventRecord[];
  existingAttendanceRecords: HrAttendanceRecord[];
}): Promise<{
  accepted: boolean;
  attendanceRecord?: HrAttendanceRecord;
  event: HrMobileAttendanceEventRecord | null;
  serverDate: string;
  serverHhmm: string;
  message: string;
  rejectionCode?: string;
}> {
  const {
    employee,
    userId,
    payload,
    settings,
    hrSettings,
    devices,
    authenticators,
    recentEvents,
    existingAttendanceRecords,
  } = params;

  const clock = await fetchAuthoritativeServerClock();
  const deviceInfo = {
    deviceKey: payload.deviceKey,
    deviceName: payload.deviceName || '',
    devicePlatform: payload.devicePlatform || '',
    userAgent: (payload.userAgent || '').slice(0, 200),
    clockSource: clock.source,
  };

  const reject = async (
    code: string,
    reason: string,
    extra?: {
      deviceId?: string;
      authenticatorId?: string;
      distanceMeters?: number | null;
      webauthnVerified?: boolean;
      isWithinRadius?: boolean;
    },
  ) => {
    const evt = await logMobileEventAndLocation({
      employeeId: employee.id,
      userId,
      deviceId: extra?.deviceId,
      authenticatorId: extra?.authenticatorId,
      eventType: payload.eventType,
      eventStatus: 'rejected',
      rejectionCode: code,
      rejectionReason: reason,
      attendanceDate: clock.attendanceDate,
      serverHhmm: clock.serverHhmm,
      serverTimestamp: clock.serverTimestamp,
      latitude: payload.latitude,
      longitude: payload.longitude,
      accuracyMeters: payload.accuracyMeters,
      distanceMeters: extra?.distanceMeters ?? null,
      allowedRadiusMeters: settings.allowedRadiusMeters,
      retentionDays: settings.locationRetentionDays,
      webauthnVerified: Boolean(extra?.webauthnVerified),
      isWithinRadius: Boolean(extra?.isWithinRadius),
      deviceInfo,
    });
    return {
      accepted: false,
      event: evt,
      serverDate: clock.attendanceDate,
      serverHhmm: clock.serverHhmm,
      message: reason,
      rejectionCode: code,
    };
  };

  if (!settings.enabled) {
    return reject('FEATURE_DISABLED', 'ميزة تسجيل الحضور بالهاتف غير مفعّلة حالياً من إدارة الموارد البشرية');
  }
  if (!employee.linkedUserId || employee.linkedUserId !== userId) {
    return reject('OWNERSHIP_MISMATCH', 'لا يمكن تسجيل الحضور إلا لحساب الموظف المرتبط بك');
  }
  if (employee.isArchived || employee.employmentStatus !== 'active') {
    return reject('EMPLOYEE_INACTIVE', 'لا يمكن تسجيل الحضور لموظف غير نشط أو مؤرشف');
  }

  const matchedDevice = devices.find(
    (d) => d.employeeId === employee.id && d.deviceKey === payload.deviceKey,
  );
  if (!matchedDevice) {
    return reject('DEVICE_NOT_REGISTERED', 'هذا الجهاز غير مسجل. يرجى تقديم طلب تسجيل جهاز واعتماده من الموارد البشرية أولاً.');
  }
  if (matchedDevice.status === 'pending') {
    return reject('DEVICE_PENDING_APPROVAL', 'هذا الجهاز بانتظار اعتماد إدارة الموارد البشرية.', { deviceId: matchedDevice.id });
  }
  if (matchedDevice.status !== 'approved') {
    return reject('DEVICE_REVOKED', 'تم إيقاف اعتماد هذا الجهاز من قبل إدارة الموارد البشرية.', { deviceId: matchedDevice.id });
  }
  if (settings.enforceSingleDevice) {
    const otherApproved = devices.find(
      (d) => d.employeeId === employee.id && d.status === 'approved' && d.id !== matchedDevice.id,
    );
    if (otherApproved) {
      return reject('SINGLE_DEVICE_VIOLATION', 'النظام يسمح بجهاز واحد معتمد فقط لكل موظف. يرجى التواصل مع الموارد البشرية لتحديث الجهاز.', {
        deviceId: matchedDevice.id,
      });
    }
  }

  let matchedAuthId: string | undefined;
  let webauthnVerified = false;
  if (payload.webauthnAssertion?.verified && payload.webauthnAssertion.credentialId) {
    const auth = authenticators.find(
      (a) => a.employeeId === employee.id && a.isActive && a.credentialId === payload.webauthnAssertion?.credentialId,
    );
    if (auth) {
      matchedAuthId = auth.id;
      webauthnVerified = true;
    }
  }
  if (settings.requireWebauthn && !webauthnVerified) {
    return reject('WEBAUTHN_REQUIRED', 'يجب إتمام التحقق البيومتري (البصمة / Face ID / رمز قفل الهاتف) عبر جهازك المعتمد.', {
      deviceId: matchedDevice.id,
    });
  }

  const gps = validateGpsForAttendance({
    latitude: payload.latitude,
    longitude: payload.longitude,
    accuracyMeters: payload.accuracyMeters,
    workplaceLatitude: settings.workplaceLatitude,
    workplaceLongitude: settings.workplaceLongitude,
    workplaceMapsUrl: settings.workplaceMapsUrl,
    allowedRadiusMeters: settings.allowedRadiusMeters,
    maxGpsAccuracyMeters: settings.maxGpsAccuracyMeters,
    requireGps: settings.requireGps,
  });
  if (!gps.valid) {
    return reject(gps.code || 'GPS_INVALID', gps.reason || 'الموقع الجغرافي غير صالح', {
      deviceId: matchedDevice.id,
      authenticatorId: matchedAuthId,
      distanceMeters: gps.distanceMeters,
      webauthnVerified,
      isWithinRadius: false,
    });
  }

  const nowMs = new Date(clock.serverTimestamp).getTime();
  const windowMs = settings.duplicateWindowSeconds * 1000;
  const recentDup = recentEvents.find((e) => {
    if (e.employeeId !== employee.id || e.eventStatus !== 'accepted' || e.eventType !== payload.eventType) return false;
    const ts = new Date(e.serverTimestamp).getTime();
    return Number.isFinite(ts) && Math.abs(nowMs - ts) < windowMs;
  });
  if (recentDup) {
    return reject('DUPLICATE_WINDOW', `تم تسجيل ${payload.eventType === 'check_in' ? 'حضور' : 'انصراف'} قبل لحظات. يرجى الانتظار قبل إعادة المحاولة.`, {
      deviceId: matchedDevice.id,
      authenticatorId: matchedAuthId,
      distanceMeters: gps.distanceMeters,
      webauthnVerified,
      isWithinRadius: true,
    });
  }

  const existingToday = existingAttendanceRecords.find(
    (r) => r.employeeId === employee.id && r.attendanceDate === clock.attendanceDate,
  );
  if (payload.eventType === 'check_in' && existingToday?.actualArrivalTime) {
    return reject('ALREADY_CHECKED_IN', `تم تسجيل حضورك مسبقاً اليوم (${clock.attendanceDate}) الساعة ${existingToday.actualArrivalTime}`, {
      deviceId: matchedDevice.id,
      authenticatorId: matchedAuthId,
      distanceMeters: gps.distanceMeters,
      webauthnVerified,
      isWithinRadius: true,
    });
  }
  if (payload.eventType === 'check_out' && !existingToday?.actualArrivalTime) {
    return reject('CHECK_OUT_WITHOUT_CHECK_IN', 'لا يمكن تسجيل الانصراف قبل تسجيل الحضور لهذا اليوم', {
      deviceId: matchedDevice.id,
      authenticatorId: matchedAuthId,
      distanceMeters: gps.distanceMeters,
      webauthnVerified,
      isWithinRadius: true,
    });
  }
  if (payload.eventType === 'check_out' && existingToday?.actualDepartureTime) {
    return reject('ALREADY_CHECKED_OUT', `تم تسجيل انصرافك مسبقاً اليوم الساعة ${existingToday.actualDepartureTime}`, {
      deviceId: matchedDevice.id,
      authenticatorId: matchedAuthId,
      distanceMeters: gps.distanceMeters,
      webauthnVerified,
      isWithinRadius: true,
    });
  }

  const shift = getEffectiveBranchShift(employee, hrSettings);
  const officialArrival = existingToday?.officialArrivalTime || shift.shiftStart;
  const officialDeparture = existingToday?.officialDepartureTime || shift.shiftEnd;
  const actualArrival = payload.eventType === 'check_in' ? clock.serverHhmm : existingToday?.actualArrivalTime;
  const actualDeparture = payload.eventType === 'check_out' ? clock.serverHhmm : existingToday?.actualDepartureTime;

  const metrics = computeAttendanceMetrics({
    officialArrivalTime: officialArrival,
    officialDepartureTime: officialDeparture,
    actualArrivalTime: actualArrival,
    actualDepartureTime: actualDeparture,
    lateGraceMinutes: hrSettings.lateGraceMinutes,
    earlyDepartureGraceMinutes: hrSettings.earlyDepartureGraceMinutes,
    overtimeMinMinutes: hrSettings.overtimeMinMinutes,
  });

  const noteTag = `حضور بالهاتف (${matchedDevice.deviceName}${gps.distanceMeters !== null ? ` • ${Math.round(gps.distanceMeters)} م` : ''})`;
  let savedRecordRow: Row | null = null;

  if (existingToday) {
    const { data, error } = await supabase
      .from('hr_attendance_records' as any)
      .update({
        actual_arrival_time: actualArrival || null,
        actual_departure_time: actualDeparture || null,
        working_minutes: metrics.workingMinutes,
        late_minutes: metrics.lateMinutes,
        early_departure_minutes: metrics.earlyDepartureMinutes,
        overtime_minutes: metrics.overtimeMinutes,
        status: metrics.resolvedStatus,
        notes: existingToday.notes ? `${existingToday.notes} | ${noteTag}` : noteTag,
        updated_by_staff_id: userId,
        updated_by_name: employee.fullName,
        updated_at: clock.serverTimestamp,
      } as any)
      .eq('id', existingToday.id)
      .select('*')
      .single();
    if (error || !data) {
      return reject('ATTENDANCE_WRITE_FAILED', error?.message || 'تعذر حفظ سجل الحضور', {
        deviceId: matchedDevice.id,
        authenticatorId: matchedAuthId,
        distanceMeters: gps.distanceMeters,
        webauthnVerified,
        isWithinRadius: true,
      });
    }
    savedRecordRow = data as Row;
  } else {
    const { data, error } = await supabase
      .from('hr_attendance_records' as any)
      .insert([
        {
          employee_id: employee.id,
          attendance_date: clock.attendanceDate,
          branch_id: employee.branchId || null,
          branch_name: employee.branchName || null,
          scheduled_shift: shift.shiftName,
          official_arrival_time: officialArrival,
          official_departure_time: officialDeparture,
          actual_arrival_time: actualArrival || null,
          actual_departure_time: actualDeparture || null,
          working_minutes: metrics.workingMinutes,
          late_minutes: metrics.lateMinutes,
          early_departure_minutes: metrics.earlyDepartureMinutes,
          overtime_minutes: metrics.overtimeMinutes,
          status: metrics.resolvedStatus,
          source: 'check_in_out',
          notes: noteTag,
          created_by_staff_id: userId,
          created_by_name: employee.fullName,
          updated_by_staff_id: userId,
          updated_by_name: employee.fullName,
          created_at: clock.serverTimestamp,
          updated_at: clock.serverTimestamp,
        },
      ] as any)
      .select('*')
      .single();
    if (error || !data) {
      return reject('ATTENDANCE_WRITE_FAILED', error?.message || 'تعذر حفظ سجل الحضور', {
        deviceId: matchedDevice.id,
        authenticatorId: matchedAuthId,
        distanceMeters: gps.distanceMeters,
        webauthnVerified,
        isWithinRadius: true,
      });
    }
    savedRecordRow = data as Row;
  }

  await supabase
    .from('hr_employee_devices' as any)
    .update({ last_seen_at: clock.serverTimestamp, updated_at: clock.serverTimestamp } as any)
    .eq('id', matchedDevice.id);

  if (matchedAuthId) {
    const prevCount = authenticators.find((a) => a.id === matchedAuthId)?.signCount || 0;
    await supabase
      .from('hr_employee_authenticators' as any)
      .update({ last_used_at: clock.serverTimestamp, sign_count: prevCount + 1 } as any)
      .eq('id', matchedAuthId);
  }

  const savedAttendance = mapSelfAttendance(savedRecordRow);
  const evt = await logMobileEventAndLocation({
    employeeId: employee.id,
    userId,
    deviceId: matchedDevice.id,
    authenticatorId: matchedAuthId,
    attendanceRecordId: savedAttendance.id,
    eventType: payload.eventType,
    eventStatus: 'accepted',
    attendanceDate: clock.attendanceDate,
    serverHhmm: clock.serverHhmm,
    serverTimestamp: clock.serverTimestamp,
    latitude: payload.latitude,
    longitude: payload.longitude,
    accuracyMeters: payload.accuracyMeters,
    distanceMeters: gps.distanceMeters,
    allowedRadiusMeters: settings.allowedRadiusMeters,
    retentionDays: settings.locationRetentionDays,
    webauthnVerified,
    isWithinRadius: true,
    deviceInfo,
  });

  return {
    accepted: true,
    attendanceRecord: savedAttendance,
    event: evt,
    serverDate: clock.attendanceDate,
    serverHhmm: clock.serverHhmm,
    message:
      payload.eventType === 'check_in'
        ? `تم تسجيل حضورك بنجاح بتوقيت الخادم الساعة ${clock.serverHhmm}`
        : `تم تسجيل انصرافك بنجاح بتوقيت الخادم الساعة ${clock.serverHhmm}`,
  };
}

export async function submitAttendanceRequest(params: {
  employee: HrEmployeeRecord;
  userId: string;
  requestType: HrAttendanceRequestType;
  reason: string;
  leaveType?: string;
  startDate?: string;
  endDate?: string;
  requestedAmount?: number;
  repaymentMethod?: HrAdvanceRepaymentMethod;
  attendanceDate?: string;
  requestedArrivalTime?: string;
  requestedDepartureTime?: string;
  settings: HrMobileAttendanceSettingsRecord;
}): Promise<HrAttendanceRequestRecord> {
  if (!params.employee.linkedUserId || params.employee.linkedUserId !== params.userId) {
    throw new Error('لا يمكن تقديم طلب إلا لحساب الموظف المرتبط بك');
  }
  const reason = params.reason.trim();
  if (!reason) throw new Error('يجب كتابة سبب الطلب');

  if (params.requestType === 'leave') {
    if (!params.settings.allowLeaveRequests) throw new Error('تقديم طلبات الإجازة معطّل حالياً');
    if (!params.startDate || !params.endDate) throw new Error('يرجى تحديد تاريخ بداية ونهاية الإجازة');
    if (params.endDate < params.startDate) throw new Error('تاريخ نهاية الإجازة لا يمكن أن يسبق تاريخ البداية');
  } else if (params.requestType === 'advance') {
    if (!params.settings.allowAdvanceRequests) throw new Error('تقديم طلبات السلف معطّل حالياً');
    if (!params.requestedAmount || params.requestedAmount <= 0) throw new Error('مبلغ السلفة يجب أن يكون أكبر من صفر');
  } else if (params.requestType === 'correction') {
    if (!params.settings.allowCorrectionRequests) throw new Error('تقديم طلبات تصحيح الحضور معطّل حالياً');
    if (!params.attendanceDate) throw new Error('يرجى تحديد التاريخ المراد تصحيحه');
    if (!params.requestedArrivalTime && !params.requestedDepartureTime) {
      throw new Error('يرجى إدخال وقت الحضور أو وقت الانصراف الصحيح');
    }
  }

  const nowIso = new Date().toISOString();
  const { data, error } = await supabase
    .from('hr_attendance_requests' as any)
    .insert([
      {
        employee_id: params.employee.id,
        user_id: params.userId,
        request_type: params.requestType,
        status: 'pending',
        leave_type: params.leaveType || null,
        start_date: params.startDate || null,
        end_date: params.endDate || null,
        requested_amount: params.requestedAmount ?? null,
        repayment_method: params.repaymentMethod || null,
        attendance_date: params.attendanceDate || null,
        requested_arrival_time: params.requestedArrivalTime || null,
        requested_departure_time: params.requestedDepartureTime || null,
        reason,
        created_at: nowIso,
        updated_at: nowIso,
      },
    ] as any)
    .select('*')
    .single();

  if (error || !data) throw new Error(error?.message || 'تعذر إرسال الطلب');
  return mapAttendanceRequest(data as Row);
}

export async function cancelMyPendingRequest(requestId: string): Promise<HrAttendanceRequestRecord> {
  const { data, error } = await supabase
    .from('hr_attendance_requests' as any)
    .update({ status: 'cancelled', updated_at: new Date().toISOString() } as any)
    .eq('id', requestId)
    .eq('status', 'pending')
    .select('*')
    .single();
  if (error || !data) throw new Error(error?.message || 'لا يمكن إلغاء هذا الطلب');
  return mapAttendanceRequest(data as Row);
}

export async function reviewAttendanceRequest(params: {
  request: HrAttendanceRequestRecord;
  decision: 'approved' | 'rejected';
  decisionNote?: string;
  actor: ActorInfo;
  employee: HrEmployeeRecord;
  hrSettings: HrSettingsRecord;
  existingAttendanceRecords: HrAttendanceRecord[];
  existingAdvances: HrAdvanceRecord[];
}): Promise<HrAttendanceRequestRecord> {
  const { request, decision, actor, employee, hrSettings } = params;
  if (request.status !== 'pending') throw new Error('تمت مراجعة هذا الطلب مسبقاً');
  const nowIso = new Date().toISOString();
  let linkedAdvanceId: string | undefined;
  let linkedAttendanceId: string | undefined;

  if (decision === 'approved') {
    if (request.requestType === 'leave' && request.startDate && request.endDate) {
      const dates = expandDateRangeInclusive(request.startDate, request.endDate, 31);
      for (const dt of dates) {
        const existingRec = params.existingAttendanceRecords.find(
          (r) => r.employeeId === employee.id && r.attendanceDate === dt,
        );
        const saved = await saveManualOrCorrectedAttendance({
          existingRecord: existingRec,
          employee,
          attendanceDate: dt,
          status: 'official_leave',
          correctionReason: existingRec ? `موافقة على ${request.leaveType || 'طلب إجازة'}: ${request.reason}` : undefined,
          notes: `${request.leaveType || 'إجازة معتمدة'}: ${request.reason}`,
          settings: hrSettings,
          actor,
        });
        if (!linkedAttendanceId) linkedAttendanceId = saved.id;
      }
    } else if (request.requestType === 'advance' && request.requestedAmount && request.requestedAmount > 0) {
      const deductionMonth = cairoServerDateAndHhmm(new Date()).attendanceDate.slice(0, 7);
      const adv = await createHrAdvanceRequest({
        employee,
        requestedAmount: request.requestedAmount,
        reason: request.reason,
        repaymentMethod:
          request.repaymentMethod === 'payroll_installments' || request.repaymentMethod === 'installments'
            ? 'payroll_installments'
            : 'full_next_payroll',
        installmentsCount:
          request.repaymentMethod === 'payroll_installments' || request.repaymentMethod === 'installments'
            ? 3
            : 1,
        deductionStartMonth: deductionMonth,
        notes: `محوّل من بوابة الموظف (طلب رقم ${request.id.slice(0, 8)})`,
        existingAdvances: params.existingAdvances,
        actor,
      });
      linkedAdvanceId = adv.id;
    } else if (request.requestType === 'correction' && request.attendanceDate) {
      const existingRec = params.existingAttendanceRecords.find(
        (r) => r.employeeId === employee.id && r.attendanceDate === request.attendanceDate,
      );
      const saved = await saveManualOrCorrectedAttendance({
        existingRecord: existingRec,
        employee,
        attendanceDate: request.attendanceDate,
        actualArrivalTime: request.requestedArrivalTime || existingRec?.actualArrivalTime,
        actualDepartureTime: request.requestedDepartureTime || existingRec?.actualDepartureTime,
        status: existingRec?.status === 'absent' ? 'present' : existingRec?.status || 'present',
        correctionReason: `اعتماد طلب تصحيح حضور من بوابة الموظف: ${request.reason}`,
        notes: `تصحيح حضور معتمد — ${request.reason}`,
        settings: hrSettings,
        actor,
      });
      linkedAttendanceId = saved.id;
    }
  }

  const { data, error } = await supabase
    .from('hr_attendance_requests' as any)
    .update({
      status: decision,
      linked_advance_id: linkedAdvanceId || null,
      linked_attendance_id: linkedAttendanceId || null,
      reviewed_by_staff_id: actor.userId || null,
      reviewed_by_name: actor.name,
      reviewed_at: nowIso,
      decision_note: (params.decisionNote || '').trim() || null,
      updated_at: nowIso,
    } as any)
    .eq('id', request.id)
    .select('*')
    .single();

  if (error || !data) throw new Error(error?.message || 'تعذر حفظ قرار مراجعة الطلب');

  await recordHrAudit({
    actor,
    action: decision === 'approved' ? 'EMPLOYEE_REQUEST_APPROVED' : 'EMPLOYEE_REQUEST_REJECTED',
    entityType: 'hr_attendance_requests',
    entityId: request.id,
    summary: `${decision === 'approved' ? 'اعتماد' : 'رفض'} ${request.requestType} للموظف ${employee.fullName}`,
    newValues: { status: decision, linkedAdvanceId, linkedAttendanceId, decisionNote: params.decisionNote || null },
  });

  return mapAttendanceRequest(data as Row);
}

export async function purgeExpiredLocationLogs(actor: ActorInfo): Promise<number> {
  const nowIso = new Date().toISOString();
  const { data: expired } = await supabase
    .from('hr_attendance_location_logs' as any)
    .select('id')
    .lt('retention_expires_at', nowIso);

  const count = Array.isArray(expired) ? expired.length : 0;
  if (count === 0) return 0;

  const { error } = await supabase
    .from('hr_attendance_location_logs' as any)
    .delete()
    .lt('retention_expires_at', nowIso);
  if (error) throw new Error(error.message || 'تعذر حذف سجلات الموقع المنتهية');

  await recordHrAudit({
    actor,
    action: 'LOCATION_LOGS_PURGED',
    entityType: 'hr_attendance_location_logs',
    entityId: 'retention',
    summary: `تنظيف ${count} سجل موقع جغرافي منتهي الصلاحية وفق سياسة الاحتفاظ`,
  });
  return count;
}

export async function linkUserAccountToEmployee(params: {
  employeeId: string;
  userId: string;
  actor: ActorInfo;
}): Promise<HrEmployeeRecord> {
  const employeeId = params.employeeId.trim();
  const userId = params.userId.trim();
  if (!employeeId || !userId) {
    throw new Error('يرجى اختيار سجل الموظف وحساب المستخدم المطلوب ربطه');
  }

  const nowIso = new Date().toISOString();

  // Detach any other record currently linked to this same user to prevent ambiguous self-service lookup
  await supabase
    .from('hr_employees' as any)
    .update({ linked_user_id: null, updated_at: nowIso } as any)
    .eq('linked_user_id', userId)
    .neq('id', employeeId);

  const { data, error } = await supabase
    .from('hr_employees' as any)
    .update({
      linked_user_id: userId,
      updated_by_staff_id: params.actor.userId || null,
      updated_by_name: params.actor.name,
      updated_at: nowIso,
    } as any)
    .eq('id', employeeId)
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'تعذر ربط حساب المستخدم بسجل الموظف');
  }

  const mapped = mapSelfEmployee(data as Row);
  await recordHrAudit({
    actor: params.actor,
    action: 'EMPLOYEE_USER_LINKED',
    entityType: 'hr_employees',
    entityId: employeeId,
    summary: `ربط حساب النظام (${params.actor.name}) بسجل الموظف ${mapped.fullName}`,
    newValues: { linkedUserId: userId, employeeCode: mapped.employeeCode },
  });
  return mapped;
}

