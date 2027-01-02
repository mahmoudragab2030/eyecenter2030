import { supabase } from '@/integrations/supabase/client';
import { cairoTodayStr } from './dateUtils';
import { parseFlexibleTimeToMinutes } from './clinicLocations';
import {
  isPreviewMockBridgeEnabled,
  pullQueueDisplayBridgeSnapshot,
} from './queueDisplayBridge';
import {
  calculatePatientAge,
  formatPatientFullAddress,
  getPatientsDemographicsByIds,
  mapDemographicRow,
  normalizePatientCodeInput,
  type PatientDemographicSummary,
} from './operationsPatientLink';
import { ensureClinicErpSchemaReady, type StaffActor } from './patientsService';
import { hasQueuePermission, type PermissionUser } from './permissions';
import {
  ACTIVE_CLINIC_STAGES,
  IN_EXAM_STAGES,
  PRIMARY_VISIT_STATUSES,
  QUEUE_JOURNEY_STAGES,
  QUEUE_PRIORITY_LABELS,
  QUEUE_PRIORITY_LEVELS,
  QUEUE_PRIORITY_WEIGHT,
  TERMINAL_PRIMARY_STATUSES,
  WAITING_QUEUE_STAGES,
  type PublicQueueDisplayItem,
  type PublicQueueDisplayPayload,
  type QueueBookingInput,
  type QueueDoctorStatsRow,
  type QueueEntryRecord,
  type QueueEventType,
  type QueueJourneyEventRecord,
  type QueueJourneyStage,
  type QueuePeakHourRow,
  type QueuePeriodComparison,
  type QueuePrimaryStatus,
  type QueuePriorityLevel,
  type QueueSettingsRecord,
  type QueueSortMode,
  type QueueStageStatsRow,
  type QueueStageStatus,
  type QueueStatisticsSummary,
} from './patientQueueTypes';

export const DEFAULT_DISPLAY_WELCOME_MESSAGE =
  'أهلاً بكم في مركز برادة للعيون — يرجى الانتظار حتى ظهور رقم دوركم';

const DEFAULT_QUEUE_SETTINGS: QueueSettingsRecord = {
  id: 1,
  autoSyncTodayBookings: true,
  delayThresholdMinutes: 30,
  delayWarningMinutes: 20,
  enableOperationalStages: true,
  defaultQueueSort: 'arrival_then_appointment',
  requireCancelReason: false,
  priorityOrderEnabled: true,
  displayEnabled: true,
  displayWelcomeMessage: DEFAULT_DISPLAY_WELCOME_MESSAGE,
  displayRefreshSeconds: 10,
  displayPageSize: 8,
  displayPageIntervalSeconds: 8,
  displayShowDoctor: true,
  displayShowRoom: true,
  displayShowStage: true,
  displayAudioEnabled: true,
  displayVoiceAnnouncement: true,
  displayFullscreenHint: true,
  doctorRooms: {},
};

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
};

const normalizeDoctorRooms = (raw: unknown): Record<string, string> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = String(key || '').trim();
    const cleanVal = String(val || '').trim();
    if (cleanKey && cleanVal) out[cleanKey] = cleanVal.slice(0, 60);
  }
  return out;
};

/** Safe public-facing stage label — never exposes clinical sub-stages, measurements, or dilation drops. */
export function mapStageToPublicLabel(stage: string, isCalled = false): string {
  if (isCalled) return 'جاري النداء';
  if (stage === 'داخل الكشف') return 'داخل الكشف';
  if (stage === 'في انتظار الفحوصات' || stage === 'داخل الفحوصات') return 'قسم الفحوصات';
  if (stage === 'العودة للطبيب') return 'متابعة الدور';
  if (stage === 'تم إنهاء الزيارة') return 'مكتمل';
  return 'في الانتظار';
}

/** Stable deduplication key so polling/refresh never repeats the same voice announcement. */
export function buildTurnAnnouncementKey(item?: PublicQueueDisplayItem | null): string | null {
  if (!item || !Number.isFinite(item.queueNumber)) return null;
  if (!item.calledAt && !item.callCount) return null;
  return `${item.queueNumber}:${item.calledAt || ''}:${item.callCount || 0}`;
}

/** Arabic announcement text including patient name when displayed on screen. */
export function buildArabicTurnAnnouncementText(
  item: PublicQueueDisplayItem,
  showRoom = true,
): string {
  const cleanName = item.patientName?.trim();
  const base = cleanName
    ? `الدور رقم ${item.queueNumber}، ${cleanName}`
    : `الدور رقم ${item.queueNumber}`;
  if (showRoom && item.roomLabel?.trim()) {
    return `${base}، يرجى التوجه إلى ${item.roomLabel.trim()}`;
  }
  return `${base}، يرجى التوجه للاستقبال`;
}

const isMissingRpcError = (error: { code?: string; message?: string } | null | undefined): boolean => {
  if (!error) return false;
  return (
    error.code === '42883' ||
    error.code === 'PGRST202' ||
    /could not find the function/i.test(error.message || '')
  );
};

const isPermissionDeniedError = (error: { code?: string; message?: string } | null | undefined): boolean => {
  if (!error) return false;
  return error.code === '42501' || /permission denied|row-level security|صلاحية/i.test(error.message || '');
};

const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export function buildAppointmentDisplayNumber(booking: {
  databaseId?: string;
  id?: number;
  instapayBookingRef?: string;
  paymobReference?: string;
}): string {
  if (booking.instapayBookingRef?.trim()) return booking.instapayBookingRef.trim();
  if (booking.paymobReference?.trim()) return booking.paymobReference.trim();
  if (booking.databaseId) {
    return `BK-${booking.databaseId.replace(/-/g, '').slice(-6).toUpperCase()}`;
  }
  return booking.id ? `BK-${String(booking.id)}` : '—';
}

const VALID_SORT_MODES: ReadonlySet<QueueSortMode> = new Set([
  'priority_then_arrival',
  'arrival_then_appointment',
  'appointment_time',
  'queue_number',
  'longest_wait',
]);

const normalizePriorityLevel = (value: unknown): QueuePriorityLevel => {
  const s = String(value || 'normal') as QueuePriorityLevel;
  return (QUEUE_PRIORITY_LEVELS as readonly string[]).includes(s) ? s : 'normal';
};

export function getQueuePriorityWeight(priorityLevel?: QueuePriorityLevel): number {
  return QUEUE_PRIORITY_WEIGHT[priorityLevel || 'normal'] ?? QUEUE_PRIORITY_WEIGHT.normal;
}

export function sortQueueEntries(
  entries: QueueEntryRecord[],
  sortMode: QueueSortMode = 'arrival_then_appointment',
  nowMs: number = Date.now(),
): QueueEntryRecord[] {
  const list = [...entries];
  const statusRank = (entry: QueueEntryRecord) => {
    if (entry.primaryStatus === 'وصل المريض') return 0;
    if (entry.primaryStatus === 'تم الحجز') return 1;
    return 2;
  };
  list.sort((a, b) => {
    if (sortMode === 'queue_number') {
      return a.queueNumber - b.queueNumber;
    }
    if (sortMode === 'appointment_time') {
      const am = parseFlexibleTimeToMinutes(a.appointmentTime || '') ?? 9999;
      const bm = parseFlexibleTimeToMinutes(b.appointmentTime || '') ?? 9999;
      if (am !== bm) return am - bm;
      return a.queueNumber - b.queueNumber;
    }

    const ra = statusRank(a);
    const rb = statusRank(b);
    if (ra !== rb) return ra - rb;

    if (sortMode === 'priority_then_arrival') {
      const pa = getQueuePriorityWeight(a.priorityLevel);
      const pb = getQueuePriorityWeight(b.priorityLevel);
      if (pa !== pb) return pa - pb;
    }

    if (sortMode === 'longest_wait') {
      const wa = a.arrivedAt ? Math.max(0, nowMs - new Date(a.arrivedAt).getTime()) : -1;
      const wb = b.arrivedAt ? Math.max(0, nowMs - new Date(b.arrivedAt).getTime()) : -1;
      if (wa !== wb) return wb - wa;
      const pa = getQueuePriorityWeight(a.priorityLevel);
      const pb = getQueuePriorityWeight(b.priorityLevel);
      if (pa !== pb) return pa - pb;
    }

    if (a.callOrder !== b.callOrder) return a.callOrder - b.callOrder;
    return a.queueNumber - b.queueNumber;
  });
  return list;
}

const mapSettingsRow = (r: Record<string, unknown> | null | undefined): QueueSettingsRecord => {
  if (!r) return { ...DEFAULT_QUEUE_SETTINGS };
  const rawSort = String(r.default_queue_sort || '') as QueueSortMode;
  const welcome =
    typeof r.display_welcome_message === 'string' && r.display_welcome_message.trim()
      ? r.display_welcome_message.trim()
      : DEFAULT_DISPLAY_WELCOME_MESSAGE;
  return {
    id: Number(r.id || 1),
    autoSyncTodayBookings: r.auto_sync_today_bookings !== false,
    delayThresholdMinutes: clampInt(r.delay_threshold_minutes, 30, 5, 480),
    delayWarningMinutes: clampInt(r.delay_warning_minutes, 20, 5, 480),
    enableOperationalStages: r.enable_operational_stages !== false,
    defaultQueueSort: VALID_SORT_MODES.has(rawSort) ? rawSort : 'arrival_then_appointment',
    requireCancelReason: Boolean(r.require_cancel_reason),
    priorityOrderEnabled: r.priority_order_enabled !== false,
    displayEnabled: r.display_enabled !== false,
    displayWelcomeMessage: welcome,
    displayRefreshSeconds: clampInt(r.display_refresh_seconds, 10, 5, 120),
    displayPageSize: clampInt(r.display_page_size, 8, 2, 20),
    displayPageIntervalSeconds: clampInt(r.display_page_interval_seconds, 8, 3, 60),
    displayShowDoctor: r.display_show_doctor !== false,
    displayShowRoom: r.display_show_room !== false,
    displayShowStage: r.display_show_stage !== false,
    displayAudioEnabled: r.display_audio_enabled !== false,
    displayVoiceAnnouncement: r.display_voice_announcement !== false,
    displayFullscreenHint: r.display_fullscreen_hint !== false,
    doctorRooms: normalizeDoctorRooms(r.doctor_rooms),
    updatedByStaffId: r.updated_by_staff_id ? String(r.updated_by_staff_id) : undefined,
    updatedByStaffName: r.updated_by_staff_name ? String(r.updated_by_staff_name) : undefined,
    updatedAt: r.updated_at ? String(r.updated_at) : undefined,
  };
};

export const mapQueueEntryRow = (r: Record<string, unknown>): QueueEntryRecord => ({
  id: String(r.id || ''),
  queueDate: String(r.queue_date || ''),
  queueNumber: Number(r.queue_number || 1),
  callOrder: Number(r.call_order || r.queue_number || 1),
  bookingId: r.booking_id ? String(r.booking_id) : undefined,
  branchId: r.branch_id ? String(r.branch_id) : undefined,
  bookingRef: r.booking_ref ? String(r.booking_ref) : undefined,
  patientId: r.patient_id ? String(r.patient_id) : undefined,
  patientCode: r.patient_code ? String(r.patient_code) : undefined,
  patientName: String(r.patient_name || ''),
  patientPhone: String(r.patient_phone || ''),
  patientAddress: r.patient_address ? String(r.patient_address) : undefined,
  patientAge:
    typeof r.patient_age === 'number'
      ? r.patient_age
      : r.patient_age !== null && r.patient_age !== undefined && r.patient_age !== ''
        ? Number(r.patient_age)
        : undefined,
  doctorId: r.doctor_id ? String(r.doctor_id) : undefined,
  doctorName: String(r.doctor_name || ''),
  roomLabel: r.room_label ? String(r.room_label) : undefined,
  serviceName: r.service_name ? String(r.service_name) : undefined,
  appointmentDate: String(r.appointment_date || r.queue_date || ''),
  appointmentTime: r.appointment_time ? String(r.appointment_time) : undefined,
  bookingStatusSnapshot: String(r.booking_status_snapshot || 'confirmed'),
  primaryStatus: (r.primary_status as QueuePrimaryStatus) || 'تم الحجز',
  currentStage: (r.current_stage as QueueJourneyStage) || 'تم الحجز',
  stageStatus: (r.stage_status as QueueStageStatus) || 'in_progress',
  stageStatusReason: r.stage_status_reason ? String(r.stage_status_reason) : undefined,
  stageStartedAt: r.stage_started_at ? String(r.stage_started_at) : undefined,
  priorityLevel: normalizePriorityLevel(r.priority_level),
  priorityReason: r.priority_reason ? String(r.priority_reason) : undefined,
  isCalled: Boolean(r.is_called),
  calledAt: r.called_at ? String(r.called_at) : undefined,
  calledByStaffId: r.called_by_staff_id ? String(r.called_by_staff_id) : undefined,
  calledByName: r.called_by_name ? String(r.called_by_name) : undefined,
  callCount: Number(r.call_count || 0),
  lastRecalledAt: r.last_recalled_at ? String(r.last_recalled_at) : undefined,
  skippedAt: r.skipped_at ? String(r.skipped_at) : undefined,
  skippedByStaffId: r.skipped_by_staff_id ? String(r.skipped_by_staff_id) : undefined,
  skippedByName: r.skipped_by_name ? String(r.skipped_by_name) : undefined,
  skipReason: r.skip_reason ? String(r.skip_reason) : undefined,
  skipCount: Number(r.skip_count || 0),
  examStartedAt: r.exam_started_at ? String(r.exam_started_at) : undefined,
  dilationStartedAt: r.dilation_started_at ? String(r.dilation_started_at) : undefined,
  dilationDurationMinutes:
    r.dilation_duration_minutes !== null &&
    r.dilation_duration_minutes !== undefined &&
    Number.isFinite(Number(r.dilation_duration_minutes))
      ? Number(r.dilation_duration_minutes)
      : undefined,
  clinicalPrepNote: r.clinical_prep_note ? String(r.clinical_prep_note) : undefined,
  arrivedAt: r.arrived_at ? String(r.arrived_at) : undefined,
  arrivedByStaffId: r.arrived_by_staff_id ? String(r.arrived_by_staff_id) : undefined,
  arrivedByName: r.arrived_by_name ? String(r.arrived_by_name) : undefined,
  completedAt: r.completed_at ? String(r.completed_at) : undefined,
  completedByStaffId: r.completed_by_staff_id ? String(r.completed_by_staff_id) : undefined,
  completedByName: r.completed_by_name ? String(r.completed_by_name) : undefined,
  noShowAt: r.no_show_at ? String(r.no_show_at) : undefined,
  noShowByStaffId: r.no_show_by_staff_id ? String(r.no_show_by_staff_id) : undefined,
  noShowByName: r.no_show_by_name ? String(r.no_show_by_name) : undefined,
  cancelledAt: r.cancelled_at ? String(r.cancelled_at) : undefined,
  cancelledByStaffId: r.cancelled_by_staff_id ? String(r.cancelled_by_staff_id) : undefined,
  cancelledByName: r.cancelled_by_name ? String(r.cancelled_by_name) : undefined,
  cancellationReason: r.cancellation_reason ? String(r.cancellation_reason) : undefined,
  lastUpdatedByStaffId: r.last_updated_by_staff_id ? String(r.last_updated_by_staff_id) : undefined,
  lastUpdatedByName: r.last_updated_by_name ? String(r.last_updated_by_name) : undefined,
  lastUpdatedAt: String(r.last_updated_at || r.updated_at || r.created_at || ''),
  notes: r.notes ? String(r.notes) : undefined,
  createdAt: String(r.created_at || ''),
  updatedAt: String(r.updated_at || ''),
});

export const mapJourneyEventRow = (r: Record<string, unknown>): QueueJourneyEventRecord => ({
  id: String(r.id || ''),
  queueEntryId: String(r.queue_entry_id || ''),
  bookingId: r.booking_id ? String(r.booking_id) : undefined,
  patientId: r.patient_id ? String(r.patient_id) : undefined,
  eventType: (r.event_type as QueueEventType) || 'status_change',
  fromPrimaryStatus: r.from_primary_status ? String(r.from_primary_status) : undefined,
  toPrimaryStatus: String(r.to_primary_status || ''),
  fromStage: r.from_stage ? String(r.from_stage) : undefined,
  toStage: String(r.to_stage || ''),
  stageStatus: r.stage_status ? (String(r.stage_status) as QueueStageStatus) : undefined,
  oldValue: r.old_value ? String(r.old_value) : undefined,
  newValue: r.new_value ? String(r.new_value) : undefined,
  actorStaffId: r.actor_staff_id ? String(r.actor_staff_id) : undefined,
  actorStaffName: String(r.actor_staff_name || 'موظف'),
  notes: r.notes ? String(r.notes) : undefined,
  reason: r.reason ? String(r.reason) : undefined,
  isCorrection: Boolean(r.is_correction),
  durationFromPreviousSeconds:
    typeof r.duration_from_previous_seconds === 'number'
      ? r.duration_from_previous_seconds
      : r.duration_from_previous_seconds !== null &&
          r.duration_from_previous_seconds !== undefined &&
          Number.isFinite(Number(r.duration_from_previous_seconds))
        ? Number(r.duration_from_previous_seconds)
        : null,
  occurredAt: String(r.occurred_at || r.created_at || ''),
  createdAt: String(r.created_at || ''),
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
export async function loadQueueSettings(): Promise<QueueSettingsRecord> {
  await ensureClinicErpSchemaReady();
  const { data, error } = await supabase
    .from('patient_queue_settings' as any)
    .select('*')
    .eq('id', 1)
    .maybeSingle();
  if (error) return { ...DEFAULT_QUEUE_SETTINGS };
  return mapSettingsRow(data as unknown as Record<string, unknown>);
}

export async function saveQueueSettings(
  user: PermissionUser,
  settings: Partial<QueueSettingsRecord>,
  actor: StaffActor,
): Promise<QueueSettingsRecord> {
  if (!hasQueuePermission(user, 'queue_manage_settings')) {
    throw new Error('ليس لديك صلاحية تعديل إعدادات انتظار المرضى');
  }
  const current = await loadQueueSettings();
  const payload = {
    id: 1,
    auto_sync_today_bookings: settings.autoSyncTodayBookings ?? current.autoSyncTodayBookings,
    delay_threshold_minutes: clampInt(settings.delayThresholdMinutes ?? current.delayThresholdMinutes, 30, 5, 480),
    delay_warning_minutes: clampInt(settings.delayWarningMinutes ?? current.delayWarningMinutes, 20, 5, 480),
    enable_operational_stages: settings.enableOperationalStages ?? current.enableOperationalStages,
    default_queue_sort: settings.defaultQueueSort ?? current.defaultQueueSort,
    require_cancel_reason: settings.requireCancelReason ?? current.requireCancelReason,
    priority_order_enabled: settings.priorityOrderEnabled ?? current.priorityOrderEnabled ?? true,
    display_enabled: settings.displayEnabled ?? current.displayEnabled ?? true,
    display_welcome_message:
      (settings.displayWelcomeMessage ?? current.displayWelcomeMessage ?? DEFAULT_DISPLAY_WELCOME_MESSAGE).trim() ||
      DEFAULT_DISPLAY_WELCOME_MESSAGE,
    display_refresh_seconds: clampInt(settings.displayRefreshSeconds ?? current.displayRefreshSeconds, 10, 5, 120),
    display_page_size: clampInt(settings.displayPageSize ?? current.displayPageSize, 8, 2, 20),
    display_page_interval_seconds: clampInt(
      settings.displayPageIntervalSeconds ?? current.displayPageIntervalSeconds,
      8,
      3,
      60,
    ),
    display_show_doctor: settings.displayShowDoctor ?? current.displayShowDoctor ?? true,
    display_show_room: settings.displayShowRoom ?? current.displayShowRoom ?? true,
    display_show_stage: settings.displayShowStage ?? current.displayShowStage ?? true,
    display_audio_enabled: settings.displayAudioEnabled ?? current.displayAudioEnabled ?? true,
    display_voice_announcement: settings.displayVoiceAnnouncement ?? current.displayVoiceAnnouncement ?? true,
    display_fullscreen_hint: settings.displayFullscreenHint ?? current.displayFullscreenHint ?? true,
    doctor_rooms: normalizeDoctorRooms(settings.doctorRooms ?? current.doctorRooms),
    updated_by_staff_id: actor.userId || null,
    updated_by_staff_name: actor.name || 'مدير النظام',
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('patient_queue_settings' as any)
    .upsert(payload as any)
    .select()
    .single();
  if (error || !data) {
    throw new Error(error?.message || 'تعذر حفظ إعدادات قائمة الانتظار');
  }
  return mapSettingsRow(data as unknown as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Minimal Patient & Appointment Lookup (Never matches by name alone)
// ---------------------------------------------------------------------------
export async function lookupQueuePatientByCode(
  user: PermissionUser,
  rawCode: string,
): Promise<{ patient: PatientDemographicSummary | null; unauthorized?: boolean }> {
  if (!user || (user.role !== 'admin' && !user.permissions.some((p) => p.startsWith('queue_')))) {
    return { patient: null, unauthorized: true };
  }
  const normalized = normalizePatientCodeInput(rawCode);
  if (!normalized) return { patient: null };

  const { data, error } = await supabase.rpc('lookup_queue_patient_by_code' as any, {
    _code: normalized,
  });

  if (!error) {
    const rows = Array.isArray(data)
      ? (data as unknown as Record<string, unknown>[])
      : data
        ? [data as unknown as Record<string, unknown>]
        : [];
    return { patient: rows.length > 0 ? mapDemographicRow(rows[0]) : null };
  }

  if (isPermissionDeniedError(error)) {
    return { patient: null, unauthorized: true };
  }
  if (!isMissingRpcError(error)) {
    throw new Error('تعذر البحث عن كود المريض حالياً');
  }

  const { data: pRows, error: pErr } = await supabase
    .from('patients' as any)
    .select('id, file_number, full_name, phone, phone2, email, age, governorate, center, address')
    .ilike('file_number', normalized)
    .limit(1);
  if (pErr) {
    if (isPermissionDeniedError(pErr)) return { patient: null, unauthorized: true };
    throw new Error('تعذر البحث عن كود المريض');
  }
  if (Array.isArray(pRows) && pRows.length > 0) {
    const row = pRows[0] as unknown as Record<string, unknown>;
    if (normalizePatientCodeInput(String(row.file_number || '')) === normalized) {
      return { patient: mapDemographicRow(row) };
    }
  }
  return { patient: null };
}

export async function loadQueueEntries(options?: {
  queueDate?: string;
  fromDate?: string;
  toDate?: string;
}): Promise<QueueEntryRecord[]> {
  await ensureClinicErpSchemaReady();
  let query = supabase.from('patient_queue_entries' as any).select('*');
  if (options?.queueDate) {
    query = query.eq('queue_date', options.queueDate);
  } else {
    if (options?.fromDate) query = query.gte('queue_date', options.fromDate);
    if (options?.toDate) query = query.lte('queue_date', options.toDate);
  }
  const { data, error } = await query
    .order('queue_date', { ascending: false })
    .order('call_order', { ascending: true })
    .order('queue_number', { ascending: true });
  if (error) throw new Error(error.message || 'تعذر تحميل قائمة انتظار المرضى');
  const rows = Array.isArray(data)
    ? (data as unknown as Record<string, unknown>[]).map(mapQueueEntryRow)
    : [];
  return rows.sort((a, b) => {
    if (a.queueDate !== b.queueDate) return b.queueDate.localeCompare(a.queueDate);
    if (a.callOrder !== b.callOrder) return a.callOrder - b.callOrder;
    return a.queueNumber - b.queueNumber;
  });
}

export async function loadQueueJourneyEvents(options?: {
  queueEntryId?: string;
  queueEntryIds?: string[];
}): Promise<QueueJourneyEventRecord[]> {
  let query = supabase.from('patient_queue_journey_events' as any).select('*');
  if (options?.queueEntryId) {
    query = query.eq('queue_entry_id', options.queueEntryId);
  } else if (options?.queueEntryIds && options.queueEntryIds.length > 0) {
    query = query.in('queue_entry_id', options.queueEntryIds.slice(0, 300));
  }
  const { data, error } = await query.order('occurred_at', { ascending: true });
  if (error) throw new Error(error.message || 'تعذر تحميل سجل رحلة المريض');
  return Array.isArray(data)
    ? (data as unknown as Record<string, unknown>[]).map(mapJourneyEventRow)
    : [];
}

async function getNextQueueNumberForDate(queueDate: string): Promise<number> {
  const { data } = await supabase
    .from('patient_queue_entries' as any)
    .select('queue_number, call_order')
    .eq('queue_date', queueDate);
  const rows = Array.isArray(data) ? (data as unknown as Array<Record<string, unknown>>) : [];
  let maxNum = 0;
  for (const r of rows) {
    const qn = Number(r.queue_number || 0);
    if (Number.isFinite(qn) && qn > maxNum) maxNum = qn;
  }
  return maxNum + 1;
}

async function appendJourneyEvent(input: {
  queueEntryId: string;
  bookingId?: string;
  patientId?: string;
  eventType: QueueEventType;
  fromPrimaryStatus?: string;
  toPrimaryStatus: string;
  fromStage?: string;
  toStage: string;
  stageStatus?: QueueStageStatus;
  oldValue?: string;
  newValue?: string;
  actor: StaffActor;
  notes?: string;
  reason?: string;
  isCorrection?: boolean;
  occurredAt?: string;
}): Promise<QueueJourneyEventRecord> {
  const occurredAt = input.occurredAt || new Date().toISOString();

  // Calculate duration from previous recorded event ONLY if a real timestamp exists
  let durationFromPreviousSeconds: number | null = null;
  const { data: prevRows } = await supabase
    .from('patient_queue_journey_events' as any)
    .select('occurred_at')
    .eq('queue_entry_id', input.queueEntryId)
    .order('occurred_at', { ascending: false })
    .limit(1);

  const lastPrev =
    Array.isArray(prevRows) && prevRows.length > 0
      ? (prevRows[0] as unknown as Record<string, unknown>)
      : null;
  if (lastPrev?.occurred_at) {
    const prevMs = new Date(String(lastPrev.occurred_at)).getTime();
    const curMs = new Date(occurredAt).getTime();
    if (Number.isFinite(prevMs) && Number.isFinite(curMs) && curMs >= prevMs) {
      durationFromPreviousSeconds = Math.round((curMs - prevMs) / 1000);
    }
  }

  const { data, error } = await supabase
    .from('patient_queue_journey_events' as any)
    .insert({
      id: crypto.randomUUID(),
      queue_entry_id: input.queueEntryId,
      booking_id: input.bookingId || null,
      patient_id: input.patientId || null,
      event_type: input.eventType,
      from_primary_status: input.fromPrimaryStatus || null,
      to_primary_status: input.toPrimaryStatus,
      from_stage: input.fromStage || null,
      to_stage: input.toStage,
      stage_status: input.stageStatus || null,
      old_value: input.oldValue || null,
      new_value: input.newValue || null,
      actor_staff_id: input.actor.userId || null,
      actor_staff_name: input.actor.name || 'موظف',
      notes: input.notes?.trim() || null,
      reason: input.reason?.trim() || null,
      is_correction: Boolean(input.isCorrection),
      duration_from_previous_seconds: durationFromPreviousSeconds,
      occurred_at: occurredAt,
    } as any)
    .select()
    .single();

  if (error || !data) {
    throw new Error(error?.message || 'تعذر توثيق مرحلة رحلة المريض');
  }
  return mapJourneyEventRow(data as unknown as Record<string, unknown>);
}

/**
 * Helper to invoke SECURITY DEFINER RPC for same-day queue sync.
 */
async function syncConfirmedBookingViaRpc(
  bookingId: string,
): Promise<{ handled: boolean; missingRpc: boolean }> {
  const { error } = await supabase.rpc('sync_confirmed_booking_to_queue' as any, {
    _booking_id: bookingId,
  });
  if (!error) return { handled: true, missingRpc: false };
  if (isMissingRpcError(error)) return { handled: false, missingRpc: true };
  if (isPermissionDeniedError(error)) {
    throw new Error('ليس لديك صلاحية تهيئة مواعيد قائمة الانتظار');
  }
  return { handled: false, missingRpc: false };
}

/**
 * Ensures every confirmed booking for `queueDate` has a corresponding queue entry
 * and keeps existing entries synced with booking/patient edits without creating duplicates.
 */
export async function syncBookingsToQueue(
  user: PermissionUser,
  bookings: QueueBookingInput[],
  queueDate: string,
  actor: StaffActor,
): Promise<QueueEntryRecord[]> {
  if (!hasQueuePermission(user, 'queue_view') && !user?.permissions?.some((p) => p.startsWith('queue_'))) {
    throw new Error('ليس لديك صلاحية عرض قائمة انتظار المرضى');
  }

  const targetBookings = bookings.filter(
    (b) => Boolean(b.databaseId) && b.date === queueDate && b.status !== 'cancelled',
  );
  if (targetBookings.length === 0) {
    return loadQueueEntries({ queueDate });
  }

  const existing = await loadQueueEntries({ queueDate });
  const existingByBookingIdMap = new Map<string, QueueEntryRecord>();
  for (const e of existing) {
    if (e.bookingId) existingByBookingIdMap.set(e.bookingId, e);
  }

  const patientIds = targetBookings
    .map((b) => b.patientId)
    .filter((id): id is string => Boolean(id));
  const demographicsById =
    patientIds.length > 0 ? await getPatientsDemographicsByIds(patientIds).catch(() => ({})) : {};

  // Keep existing queue entries for `queueDate` synchronized with any booking/patient updates
  for (const b of targetBookings) {
    const existingEntry = b.databaseId ? existingByBookingIdMap.get(b.databaseId) : undefined;
    if (!existingEntry) continue;

    const demo = b.patientId ? demographicsById[b.patientId] : undefined;
    const resolvedName = demo?.fullName || b.patientName;
    const resolvedPhone = demo?.phone || b.phone;
    const resolvedAddress = demo?.fullAddress || b.address || undefined;
    const resolvedAge =
      demo?.resolvedAge ?? (b.age !== undefined ? calculatePatientAge(demo?.dateOfBirth, b.age) : undefined);
    const resolvedCode = demo?.fileNumber || demo?.mrn || undefined;

    const reactivateCancelled =
      existingEntry.primaryStatus === 'تم إلغاء الزيارة' ||
      (existingEntry.primaryStatus === 'لم يحضر' && existingEntry.bookingStatusSnapshot === 'cancelled');

    const needsFieldSync =
      reactivateCancelled ||
      existingEntry.patientName !== resolvedName ||
      existingEntry.patientPhone !== resolvedPhone ||
      (resolvedAddress !== undefined && (existingEntry.patientAddress || undefined) !== resolvedAddress) ||
      (resolvedAge !== undefined && existingEntry.patientAge !== resolvedAge) ||
      (resolvedCode !== undefined && (existingEntry.patientCode || undefined) !== resolvedCode) ||
      existingEntry.doctorName !== b.doctorName ||
      (existingEntry.serviceName || undefined) !== (b.service || undefined) ||
      existingEntry.appointmentDate !== b.date ||
      (existingEntry.appointmentTime || undefined) !== (b.time || undefined) ||
      existingEntry.bookingStatusSnapshot !== (b.status || 'confirmed');

    if (needsFieldSync) {
      if (reactivateCancelled && b.databaseId) {
        const rpcRes = await syncConfirmedBookingViaRpc(b.databaseId);
        if (rpcRes.handled) continue;
      }
      const nowIso = new Date().toISOString();
      const { error: updErr } = await supabase
        .from('patient_queue_entries' as any)
        .update({
          ...(reactivateCancelled
            ? {
                primary_status: 'تم الحجز',
                current_stage: 'تم الحجز',
                is_called: false,
                called_at: null,
                called_by_staff_id: null,
                called_by_name: null,
                arrived_at: null,
                arrived_by_staff_id: null,
                arrived_by_name: null,
                completed_at: null,
                completed_by_staff_id: null,
                completed_by_name: null,
                no_show_at: null,
                no_show_by_staff_id: null,
                no_show_by_name: null,
                cancelled_at: null,
                cancelled_by_staff_id: null,
                cancelled_by_name: null,
                cancellation_reason: null,
              }
            : {}),
          patient_id: b.patientId || existingEntry.patientId || null,
          patient_code: resolvedCode || existingEntry.patientCode || null,
          patient_name: resolvedName,
          patient_phone: resolvedPhone,
          patient_address: resolvedAddress ?? existingEntry.patientAddress ?? null,
          patient_age: resolvedAge ?? existingEntry.patientAge ?? null,
          doctor_name: b.doctorName,
          service_name: b.service || null,
          appointment_date: b.date,
          appointment_time: b.time || null,
          booking_status_snapshot: b.status || 'confirmed',
          last_updated_by_staff_id: actor.userId || null,
          last_updated_by_name: actor.name || 'موظف',
          last_updated_at: nowIso,
          updated_at: nowIso,
        } as any)
        .eq('id', existingEntry.id);

      if (updErr && isPermissionDeniedError(updErr) && b.databaseId) {
        await syncConfirmedBookingViaRpc(b.databaseId).catch(() => undefined);
      }
    }
  }

  const missingBookings = targetBookings.filter(
    (b) => b.databaseId && !existingByBookingIdMap.has(b.databaseId),
  );
  if (missingBookings.length === 0) {
    return loadQueueEntries({ queueDate });
  }

  let nextNum = await getNextQueueNumberForDate(queueDate);
  const sortedMissing = [...missingBookings].sort((a, b) => {
    const aMin = parseFlexibleTimeToMinutes(a.time || '');
    const bMin = parseFlexibleTimeToMinutes(b.time || '');
    const aVal = aMin === null ? Number.MAX_SAFE_INTEGER : aMin;
    const bVal = bMin === null ? Number.MAX_SAFE_INTEGER : bMin;
    return aVal - bVal;
  });

  for (const b of sortedMissing) {
    const bookingId = b.databaseId!;
    const demo = b.patientId ? demographicsById[b.patientId] : undefined;
    const resolvedName = demo?.fullName || b.patientName;
    const resolvedPhone = demo?.phone || b.phone;
    const resolvedAddress = demo?.fullAddress || b.address || undefined;
    const resolvedAge =
      demo?.resolvedAge ?? (b.age !== undefined ? calculatePatientAge(demo?.dateOfBirth, b.age) : undefined);
    const resolvedCode = demo?.fileNumber || demo?.mrn || undefined;

    // Re-check DB by booking_id to avoid races AND move/reactivate entries previously scheduled for another date
    const { data: dupeCheck } = await supabase
      .from('patient_queue_entries' as any)
      .select('id, queue_date, primary_status, booking_status_snapshot')
      .eq('booking_id', bookingId)
      .maybeSingle();

    if (dupeCheck) {
      const dupeRow = dupeCheck as unknown as Record<string, unknown>;
      const dupeStatus = String(dupeRow.primary_status || 'تم الحجز') as QueuePrimaryStatus;
      const dupeQueueDate = String(dupeRow.queue_date || '');
      const canMoveToQueueDate =
        (dupeQueueDate !== queueDate &&
          (dupeStatus === 'تم الحجز' || TERMINAL_PRIMARY_STATUSES.has(dupeStatus))) ||
        dupeStatus === 'تم إلغاء الزيارة' ||
        (dupeStatus === 'لم يحضر' && String(dupeRow.booking_status_snapshot || '') === 'cancelled');

      if (canMoveToQueueDate) {
        const rpcRes = await syncConfirmedBookingViaRpc(bookingId);
        if (rpcRes.handled) continue;

        const num = nextNum++;
        const nowIso = new Date().toISOString();
        await supabase
          .from('patient_queue_entries' as any)
          .update({
            queue_date: queueDate,
            queue_number: num,
            call_order: num,
            primary_status: 'تم الحجز',
            current_stage: 'تم الحجز',
            is_called: false,
            called_at: null,
            called_by_staff_id: null,
            called_by_name: null,
            arrived_at: null,
            arrived_by_staff_id: null,
            arrived_by_name: null,
            completed_at: null,
            completed_by_staff_id: null,
            completed_by_name: null,
            no_show_at: null,
            no_show_by_staff_id: null,
            no_show_by_name: null,
            cancelled_at: null,
            cancelled_by_staff_id: null,
            cancelled_by_name: null,
            cancellation_reason: null,
            patient_id: b.patientId || null,
            patient_code: resolvedCode || null,
            patient_name: resolvedName,
            patient_phone: resolvedPhone,
            patient_address: resolvedAddress || null,
            patient_age: resolvedAge ?? null,
            doctor_name: b.doctorName,
            service_name: b.service || null,
            appointment_date: b.date,
            appointment_time: b.time || null,
            booking_status_snapshot: b.status || 'confirmed',
            last_updated_by_staff_id: actor.userId || null,
            last_updated_by_name: actor.name || 'موظف',
            last_updated_at: nowIso,
            updated_at: nowIso,
          } as any)
          .eq('id', String(dupeRow.id));
      }
      continue;
    }

    const rpcInsertRes = await syncConfirmedBookingViaRpc(bookingId);
    if (rpcInsertRes.handled) continue;

    const num = nextNum++;
    const nowIso = new Date().toISOString();
    const { data: inserted, error } = await supabase
      .from('patient_queue_entries' as any)
      .insert({
        id: crypto.randomUUID(),
        queue_date: queueDate,
        queue_number: num,
        call_order: num,
        booking_id: bookingId,
        booking_ref: buildAppointmentDisplayNumber(b),
        patient_id: b.patientId || null,
        patient_code: resolvedCode || null,
        patient_name: resolvedName,
        patient_phone: resolvedPhone,
        patient_address: resolvedAddress || null,
        patient_age: resolvedAge ?? null,
        doctor_name: b.doctorName,
        service_name: b.service || null,
        appointment_date: b.date,
        appointment_time: b.time || null,
        booking_status_snapshot: b.status || 'confirmed',
        primary_status: 'تم الحجز',
        current_stage: 'تم الحجز',
        priority_level: 'normal',
        is_called: false,
        last_updated_by_staff_id: actor.userId || null,
        last_updated_by_name: actor.name || 'موظف',
        last_updated_at: nowIso,
      } as any)
      .select()
      .single();

    if (error) {
      if (error.code === '23505') continue;
      if (isPermissionDeniedError(error)) {
        throw new Error('ليس لديك صلاحية تهيئة مواعيد قائمة الانتظار');
      }
      continue;
    }

    if (inserted) {
      await appendJourneyEvent({
        queueEntryId: String((inserted as any).id),
        bookingId,
        patientId: b.patientId,
        eventType: 'status_change',
        toPrimaryStatus: 'تم الحجز',
        toStage: 'تم الحجز',
        actor,
        notes: 'استيراد الموعد القائم إلى جدول الانتظار اليومي',
        occurredAt: nowIso,
      }).catch(() => undefined);
    }
  }

  return loadQueueEntries({ queueDate });
}

/**
 * Creates a single queue entry directly from an existing appointment or verified patient code
 * (preventing duplicate queue entries for the same appointment).
 */
export async function createOrGetQueueEntryFromBookingOrPatient(
  user: PermissionUser,
  input: {
    queueDate?: string;
    booking?: QueueBookingInput;
    patient?: PatientDemographicSummary;
    walkInName?: string;
    walkInPhone?: string;
    doctorName?: string;
    roomLabel?: string;
    serviceName?: string;
    appointmentTime?: string;
    initialStatus?: QueuePrimaryStatus;
    priorityLevel?: QueuePriorityLevel;
    priorityReason?: string;
    notes?: string;
  },
  actor: StaffActor,
): Promise<QueueEntryRecord> {
  const targetStatus: QueuePrimaryStatus = input.initialStatus || 'تم الحجز';
  if (targetStatus === 'وصل المريض' && !hasQueuePermission(user, 'queue_mark_arrived')) {
    throw new Error('ليس لديك صلاحية تسجيل وصول المريض');
  }
  if (!hasQueuePermission(user, 'queue_view') && targetStatus === 'تم الحجز') {
    throw new Error('ليس لديك صلاحية إضافة سجل لقائمة الانتظار');
  }

  const booking = input.booking;
  const bookingId = booking?.databaseId;
  if (bookingId) {
    const { data: existingRow } = await supabase
      .from('patient_queue_entries' as any)
      .select('*')
      .eq('booking_id', bookingId)
      .maybeSingle();

    if (existingRow) {
      const existingEntry = mapQueueEntryRow(existingRow as unknown as Record<string, unknown>);
      if (targetStatus === 'وصل المريض') {
        if (existingEntry.primaryStatus === 'وصل المريض') {
          throw new Error('تم تسجيل وصول المريض لهذا الموعد مسبقاً');
        }
        if (TERMINAL_PRIMARY_STATUSES.has(existingEntry.primaryStatus)) {
          throw new Error(
            `حالة هذا الموعد الحالية (${existingEntry.primaryStatus}). استخدم "تصحيح الحالة" عند الحاجة.`,
          );
        }
        return updateQueuePrimaryStatus(user, existingEntry, 'وصل المريض', actor, {
          notes: input.notes,
        });
      }
      return existingEntry;
    }
  }

  const patient = input.patient;
  const resolvedPatientId = patient?.id || booking?.patientId;
  const resolvedName = (patient?.fullName || booking?.patientName || input.walkInName || '').trim();
  const resolvedPhone = (patient?.phone || booking?.phone || input.walkInPhone || '').trim();
  if (!resolvedName || !resolvedPhone) {
    throw new Error('بيانات المريض أو الموعد غير مكتملة');
  }

  const queueDate = input.queueDate || booking?.date || cairoTodayStr();

  // Prevent duplicate active walk-in entries for the same patient on the same visit date
  if (!bookingId && resolvedPatientId) {
    const { data: sameDayRows } = await supabase
      .from('patient_queue_entries' as any)
      .select('id, primary_status, doctor_name, queue_number')
      .eq('queue_date', queueDate)
      .eq('patient_id', resolvedPatientId);
    const activeDupe = (Array.isArray(sameDayRows) ? sameDayRows : []).find(
      (r: any) => r.primary_status === 'تم الحجز' || r.primary_status === 'وصل المريض',
    ) as Record<string, unknown> | undefined;
    if (activeDupe) {
      throw new Error(
        `المريض مسجل بالفعل اليوم برقم دور #${activeDupe.queue_number} (${activeDupe.primary_status}) ولا يمكن تكرار التسجيل لنفس الزيارة`,
      );
    }
  }

  const queueNum = await getNextQueueNumberForDate(queueDate);
  const nowIso = new Date().toISOString();
  const isArrived = targetStatus === 'وصل المريض';

  const insertPayload: Record<string, unknown> = {
    id: crypto.randomUUID(),
    queue_date: queueDate,
    queue_number: queueNum,
    call_order: queueNum,
    booking_id: bookingId || null,
    booking_ref: booking ? buildAppointmentDisplayNumber(booking) : null,
    patient_id: resolvedPatientId || null,
    patient_code: patient?.fileNumber || patient?.mrn || null,
    patient_name: resolvedName,
    patient_phone: resolvedPhone,
    patient_address:
      patient?.fullAddress || booking?.address || formatPatientFullAddress(patient || {}) || null,
    patient_age: patient?.resolvedAge ?? booking?.age ?? null,
    doctor_name: (booking?.doctorName || input.doctorName || 'العيادة العامة').trim(),
    room_label: input.roomLabel?.trim() || null,
    service_name: booking?.service || input.serviceName || 'كشف عيون',
    appointment_date: booking?.date || queueDate,
    appointment_time: booking?.time || input.appointmentTime || null,
    booking_status_snapshot: booking?.status || 'confirmed',
    primary_status: targetStatus,
    current_stage: targetStatus,
    stage_status: 'in_progress',
    stage_started_at: nowIso,
    priority_level: normalizePriorityLevel(input.priorityLevel),
    priority_reason: input.priorityReason?.trim() || null,
    is_called: false,
    call_count: 0,
    skip_count: 0,
    arrived_at: isArrived ? nowIso : null,
    arrived_by_staff_id: isArrived ? actor.userId || null : null,
    arrived_by_name: isArrived ? actor.name || 'موظف' : null,
    last_updated_by_staff_id: actor.userId || null,
    last_updated_by_name: actor.name || 'موظف',
    last_updated_at: nowIso,
    notes: input.notes?.trim() || null,
  };

  const { data, error } = await supabase
    .from('patient_queue_entries' as any)
    .insert(insertPayload as any)
    .select()
    .single();
  if (error || !data) {
    if (error?.code === '23505') {
      throw new Error('تم تسجيل هذا الموعد مسبقاً في قائمة الانتظار ولا يمكن تكراره');
    }
    throw new Error(error?.message || 'تعذر تسجيل المريض في قائمة الانتظار');
  }

  const created = mapQueueEntryRow(data as unknown as Record<string, unknown>);
  await appendJourneyEvent({
    queueEntryId: created.id,
    bookingId: created.bookingId,
    patientId: created.patientId,
    eventType: 'status_change',
    toPrimaryStatus: created.primaryStatus,
    toStage: created.currentStage,
    actor,
    notes: input.notes || (isArrived ? 'تم تسجيل وصول المريض مباشرة' : 'تمت إضافة الموعد لقائمة الانتظار'),
    occurredAt: nowIso,
  });

  return created;
}

// ---------------------------------------------------------------------------
// Safe Primary Visit Status & Operational Stage Transitions
// ---------------------------------------------------------------------------
export function validatePrimaryStatusTransition(
  fromStatus: QueuePrimaryStatus,
  toStatus: QueuePrimaryStatus,
  isCorrection = false,
): string | null {
  if (isCorrection) return null;
  if (fromStatus === toStatus) {
    if (toStatus === 'وصل المريض') return 'تم تسجيل وصول المريض لهذا الموعد مسبقاً';
    return `الحالة الحالية هي بالفعل (${toStatus})`;
  }
  if (TERMINAL_PRIMARY_STATUSES.has(fromStatus)) {
    return `لا يمكن تغيير حالة الزيارة بعد (${fromStatus}) إلا عبر إجراء "تصحيح الحالة" الموثق`;
  }
  if (fromStatus === 'تم الحجز' && toStatus === 'تم إنهاء الزيارة') {
    return 'يرجى تسجيل وصول المريض أولاً قبل إنهاء الزيارة (أو استخدام تصحيح الحالة الموثق)';
  }
  return null;
}

export async function updateQueuePrimaryStatus(
  user: PermissionUser,
  entry: QueueEntryRecord,
  nextStatus: QueuePrimaryStatus,
  actor: StaffActor,
  options?: {
    notes?: string;
    reason?: string;
    isCorrection?: boolean;
    nextStage?: QueueJourneyStage;
  },
): Promise<QueueEntryRecord> {
  const isCorrection = Boolean(options?.isCorrection);

  if (isCorrection) {
    if (!hasQueuePermission(user, 'queue_correct_status')) {
      throw new Error('ليس لديك صلاحية تصحيح حالة الانتظار');
    }
    if (!options?.reason?.trim()) {
      throw new Error('يجب كتابة سبب التوثيق عند تصحيح حالة الانتظار');
    }
  } else {
    if (nextStatus === 'وصل المريض' && !hasQueuePermission(user, 'queue_mark_arrived')) {
      throw new Error('ليس لديك صلاحية تسجيل وصول المريض');
    }
    if (nextStatus === 'تم إنهاء الزيارة' && !hasQueuePermission(user, 'queue_mark_completed')) {
      throw new Error('ليس لديك صلاحية تأكيد إنهاء الزيارة');
    }
    if (nextStatus === 'لم يحضر' && !hasQueuePermission(user, 'queue_mark_no_show')) {
      throw new Error('ليس لديك صلاحية تسجيل عدم الحضور (لم يحضر)');
    }
    if (nextStatus === 'تم إلغاء الزيارة' && !hasQueuePermission(user, 'queue_cancel_visit')) {
      throw new Error('ليس لديك صلاحية إلغاء الزيارة في قائمة الانتظار');
    }
    if (nextStatus === 'تم الحجز' && !hasQueuePermission(user, 'queue_correct_status')) {
      throw new Error('إرجاع الحالة يتطلب صلاحية تصحيح حالة الانتظار');
    }
  }

  const transitionErr = validatePrimaryStatusTransition(entry.primaryStatus, nextStatus, isCorrection);
  if (transitionErr) {
    throw new Error(transitionErr);
  }

  const nowIso = new Date().toISOString();
  const targetStage: QueueJourneyStage =
    options?.nextStage && nextStatus === 'وصل المريض'
      ? options.nextStage
      : (nextStatus as QueueJourneyStage);

  const updatePayload: Record<string, unknown> = {
    primary_status: nextStatus,
    current_stage: targetStage,
    last_updated_by_staff_id: actor.userId || null,
    last_updated_by_name: actor.name || 'موظف',
    last_updated_at: nowIso,
    updated_at: nowIso,
  };

  if (options?.notes !== undefined) {
    updatePayload.notes = options.notes.trim() || null;
  }

  if (nextStatus === 'وصل المريض') {
    updatePayload.arrived_at = isCorrection && entry.arrivedAt ? entry.arrivedAt : nowIso;
    updatePayload.arrived_by_staff_id = actor.userId || entry.arrivedByStaffId || null;
    updatePayload.arrived_by_name = actor.name || entry.arrivedByName || 'موظف';
    if (isCorrection) {
      updatePayload.completed_at = null;
      updatePayload.no_show_at = null;
      updatePayload.cancelled_at = null;
    }
  } else if (nextStatus === 'تم إنهاء الزيارة') {
    updatePayload.completed_at = nowIso;
    updatePayload.completed_by_staff_id = actor.userId || null;
    updatePayload.completed_by_name = actor.name || 'موظف';
    updatePayload.is_called = false;
  } else if (nextStatus === 'لم يحضر') {
    updatePayload.no_show_at = nowIso;
    updatePayload.no_show_by_staff_id = actor.userId || null;
    updatePayload.no_show_by_name = actor.name || 'موظف';
    updatePayload.is_called = false;
  } else if (nextStatus === 'تم إلغاء الزيارة') {
    updatePayload.cancelled_at = nowIso;
    updatePayload.cancelled_by_staff_id = actor.userId || null;
    updatePayload.cancelled_by_name = actor.name || 'موظف';
    updatePayload.cancellation_reason = options?.reason?.trim() || options?.notes?.trim() || null;
    updatePayload.is_called = false;
  } else if (nextStatus === 'تم الحجز') {
    updatePayload.is_called = false;
    updatePayload.arrived_at = null;
    updatePayload.completed_at = null;
    updatePayload.no_show_at = null;
    updatePayload.cancelled_at = null;
  }

  const { data, error } = await supabase
    .from('patient_queue_entries' as any)
    .update(updatePayload as any)
    .eq('id', entry.id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(error?.message || 'تعذر تحديث حالة الزيارة في قائمة الانتظار');
  }

  const updated = mapQueueEntryRow(data as unknown as Record<string, unknown>);
  await appendJourneyEvent({
    queueEntryId: entry.id,
    bookingId: entry.bookingId,
    patientId: entry.patientId,
    eventType: isCorrection ? 'correction' : 'status_change',
    fromPrimaryStatus: entry.primaryStatus,
    toPrimaryStatus: updated.primaryStatus,
    fromStage: entry.currentStage,
    toStage: updated.currentStage,
    actor,
    notes: options?.notes,
    reason: options?.reason,
    isCorrection,
    occurredAt: nowIso,
  });

  return updated;
}

export async function updateQueueOperationalStage(
  user: PermissionUser,
  entry: QueueEntryRecord,
  nextStage: QueueJourneyStage,
  actor: StaffActor,
  options?: { notes?: string; isReturnCorrection?: boolean; reason?: string },
): Promise<QueueEntryRecord> {
  if (
    !hasQueuePermission(user, 'queue_manage_ordering') &&
    !hasQueuePermission(user, 'queue_correct_status') &&
    !hasQueuePermission(user, 'queue_mark_arrived')
  ) {
    throw new Error('ليس لديك صلاحية تحديث مرحلة رحلة المريض');
  }
  if (options?.isReturnCorrection && !hasQueuePermission(user, 'queue_correct_status')) {
    throw new Error('إرجاع المريض لمرحلة سابقة يتطلب صلاحية تصحيح حالة الانتظار');
  }
  if (entry.primaryStatus !== 'وصل المريض') {
    throw new Error('يمكن التنقل بين مراحل العيادة فقط أثناء تواجد المريض ("وصل المريض")');
  }
  if (!ACTIVE_CLINIC_STAGES.includes(nextStage)) {
    throw new Error('المرحلة المختارة غير متاحة كمرحلة تشغيلية داخلية');
  }
  if (entry.currentStage === nextStage) {
    return entry;
  }

  const nowIso = new Date().toISOString();
  const examStartUpdate =
    nextStage === 'داخل الكشف' && !entry.examStartedAt ? { exam_started_at: nowIso } : {};
  const { data, error } = await supabase
    .from('patient_queue_entries' as any)
    .update({
      current_stage: nextStage,
      stage_status: 'in_progress',
      stage_status_reason: null,
      stage_started_at: nowIso,
      is_called: IN_EXAM_STAGES.has(nextStage) ? false : entry.isCalled,
      ...examStartUpdate,
      last_updated_by_staff_id: actor.userId || null,
      last_updated_by_name: actor.name || 'موظف',
      last_updated_at: nowIso,
      updated_at: nowIso,
    } as any)
    .eq('id', entry.id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(error?.message || 'تعذر تحديث المرحلة الحالية للمريض');
  }

  const updated = mapQueueEntryRow(data as unknown as Record<string, unknown>);
  await appendJourneyEvent({
    queueEntryId: entry.id,
    bookingId: entry.bookingId,
    patientId: entry.patientId,
    eventType: options?.isReturnCorrection ? 'correction' : 'stage_change',
    fromPrimaryStatus: entry.primaryStatus,
    toPrimaryStatus: entry.primaryStatus,
    fromStage: entry.currentStage,
    toStage: nextStage,
    stageStatus: 'in_progress',
    oldValue: entry.currentStage,
    newValue: nextStage,
    actor,
    notes: options?.notes,
    reason: options?.reason,
    isCorrection: Boolean(options?.isReturnCorrection),
    occurredAt: nowIso,
  });

  return updated;
}

export async function updateQueueStageStatus(
  user: PermissionUser,
  entry: QueueEntryRecord,
  stageStatus: QueueStageStatus,
  actor: StaffActor,
  reason?: string,
): Promise<QueueEntryRecord> {
  if (
    !hasQueuePermission(user, 'queue_manage_ordering') &&
    !hasQueuePermission(user, 'queue_correct_status') &&
    !hasQueuePermission(user, 'queue_mark_arrived')
  ) {
    throw new Error('ليس لديك صلاحية تحديث حالة المرحلة');
  }
  const cleanReason = reason?.trim() || '';
  if ((stageStatus === 'skipped' || stageStatus === 'paused') && !cleanReason) {
    throw new Error('يجب إدخال سبب واضح عند تخطي أو إيقاف المرحلة');
  }
  const nowIso = new Date().toISOString();
  const { data, error } = await supabase
    .from('patient_queue_entries' as any)
    .update({
      stage_status: stageStatus,
      stage_status_reason: cleanReason || null,
      last_updated_by_staff_id: actor.userId || null,
      last_updated_by_name: actor.name || 'موظف',
      last_updated_at: nowIso,
      updated_at: nowIso,
    } as any)
    .eq('id', entry.id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(error?.message || 'تعذر تحديث حالة المرحلة');
  }
  const updated = mapQueueEntryRow(data as unknown as Record<string, unknown>);
  await appendJourneyEvent({
    queueEntryId: entry.id,
    bookingId: entry.bookingId,
    patientId: entry.patientId,
    eventType: 'stage_status_change',
    fromPrimaryStatus: entry.primaryStatus,
    toPrimaryStatus: entry.primaryStatus,
    fromStage: entry.currentStage,
    toStage: entry.currentStage,
    stageStatus,
    oldValue: entry.stageStatus || 'in_progress',
    newValue: stageStatus,
    actor,
    reason: cleanReason || undefined,
    notes: `تغيير حالة المرحلة (${entry.currentStage})`,
    occurredAt: nowIso,
  }).catch(() => undefined);
  return updated;
}

/** Staff-only eye-care prep & dilation drops timer helper (never exposed to /queue-display). */
export async function updateQueueClinicalPrep(
  user: PermissionUser,
  entry: QueueEntryRecord,
  payload: {
    dilationStartedAt?: string | null;
    dilationDurationMinutes?: number | null;
    clinicalPrepNote?: string | null;
    roomLabel?: string | null;
  },
  actor: StaffActor,
): Promise<QueueEntryRecord> {
  if (
    !hasQueuePermission(user, 'queue_manage_ordering') &&
    !hasQueuePermission(user, 'queue_mark_arrived') &&
    !hasQueuePermission(user, 'queue_correct_status')
  ) {
    throw new Error('ليس لديك صلاحية تحديث بيانات التحضير السريري');
  }
  const nowIso = new Date().toISOString();
  const patch: Record<string, unknown> = {
    last_updated_by_staff_id: actor.userId || null,
    last_updated_by_name: actor.name || 'موظف',
    last_updated_at: nowIso,
    updated_at: nowIso,
  };
  if (payload.dilationStartedAt !== undefined) patch.dilation_started_at = payload.dilationStartedAt;
  if (payload.dilationDurationMinutes !== undefined) {
    patch.dilation_duration_minutes =
      payload.dilationDurationMinutes === null
        ? null
        : clampInt(payload.dilationDurationMinutes, 20, 1, 180);
  }
  if (payload.clinicalPrepNote !== undefined) {
    patch.clinical_prep_note = payload.clinicalPrepNote?.trim() || null;
  }
  if (payload.roomLabel !== undefined) {
    patch.room_label = payload.roomLabel?.trim() || null;
  }

  const { data, error } = await supabase
    .from('patient_queue_entries' as any)
    .update(patch as any)
    .eq('id', entry.id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(error?.message || 'تعذر حفظ بيانات التحضير');
  }
  return mapQueueEntryRow(data as unknown as Record<string, unknown>);
}

export async function updateQueueEntryPriority(
  user: PermissionUser,
  entry: QueueEntryRecord,
  priorityLevel: QueuePriorityLevel,
  actor: StaffActor,
  priorityReason?: string,
): Promise<QueueEntryRecord> {
  if (
    !hasQueuePermission(user, 'queue_manage_ordering') &&
    !hasQueuePermission(user, 'queue_correct_status') &&
    !hasQueuePermission(user, 'queue_mark_arrived')
  ) {
    throw new Error('ليس لديك صلاحية تعديل أولوية المريض في قائمة الانتظار');
  }
  const normalized = normalizePriorityLevel(priorityLevel);
  const oldPriority = normalizePriorityLevel(entry.priorityLevel);
  const nowIso = new Date().toISOString();
  const cleanReason = priorityReason?.trim() || null;

  const { data, error } = await supabase
    .from('patient_queue_entries' as any)
    .update({
      priority_level: normalized,
      priority_reason: cleanReason,
      last_updated_by_staff_id: actor.userId || null,
      last_updated_by_name: actor.name || 'موظف',
      last_updated_at: nowIso,
      updated_at: nowIso,
    } as any)
    .eq('id', entry.id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(error?.message || 'تعذر تحديث أولوية المريض');
  }

  const updated = mapQueueEntryRow(data as unknown as Record<string, unknown>);
  await appendJourneyEvent({
    queueEntryId: entry.id,
    bookingId: entry.bookingId,
    patientId: entry.patientId,
    eventType: 'priority_change',
    fromPrimaryStatus: entry.primaryStatus,
    toPrimaryStatus: entry.primaryStatus,
    fromStage: entry.currentStage,
    toStage: entry.currentStage,
    oldValue: QUEUE_PRIORITY_LABELS[oldPriority],
    newValue: QUEUE_PRIORITY_LABELS[normalized],
    actor,
    reason: cleanReason || undefined,
    notes: `تعديل أولوية الدور من (${QUEUE_PRIORITY_LABELS[oldPriority]}) إلى (${QUEUE_PRIORITY_LABELS[normalized]})`,
    occurredAt: nowIso,
  }).catch(() => undefined);

  return updated;
}

const CALL_COOLDOWN_MS = 3000;

export async function callNextPatientInQueue(
  user: PermissionUser,
  entries: QueueEntryRecord[],
  actor: StaffActor,
  doctorFilter?: string,
  sortMode: QueueSortMode = 'priority_then_arrival',
  options?: { roomLabel?: string; cooldownMs?: number },
): Promise<QueueEntryRecord | null> {
  if (!hasQueuePermission(user, 'queue_manage_ordering')) {
    throw new Error('ليس لديك صلاحية مناداة المريض التالي أو تعديل الترتيب');
  }
  const waitingCandidates = sortQueueEntries(
    entries.filter(
      (e) =>
        e.primaryStatus === 'وصل المريض' &&
        WAITING_QUEUE_STAGES.has(e.currentStage) &&
        !e.isCalled &&
        (!doctorFilter || e.doctorName === doctorFilter),
    ),
    sortMode === 'appointment_time' || sortMode === 'queue_number'
      ? 'priority_then_arrival'
      : sortMode,
  );

  // Fallback to already-called waiting candidates only if no uncalled candidate exists
  const fallbackCandidates =
    waitingCandidates.length === 0
      ? sortQueueEntries(
          entries.filter(
            (e) =>
              e.primaryStatus === 'وصل المريض' &&
              WAITING_QUEUE_STAGES.has(e.currentStage) &&
              (!doctorFilter || e.doctorName === doctorFilter),
          ),
          sortMode === 'appointment_time' || sortMode === 'queue_number'
            ? 'priority_then_arrival'
            : sortMode,
        )
      : waitingCandidates;

  const nextCandidate = fallbackCandidates[0];
  if (!nextCandidate) return null;

  const cooldown = options?.cooldownMs ?? CALL_COOLDOWN_MS;
  if (nextCandidate.calledAt && nextCandidate.isCalled && cooldown > 0) {
    const elapsed = Date.now() - new Date(nextCandidate.calledAt).getTime();
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < cooldown) {
      throw new Error('تمت مناداة هذا الدور للتو — يرجى الانتظار لحظات قبل إعادة النداء');
    }
  }

  const nowIso = new Date().toISOString();
  const nextStage: QueueJourneyStage =
    nextCandidate.currentStage === 'وصل المريض' || nextCandidate.currentStage === 'تم التسجيل والاستقبال'
      ? 'في انتظار الطبيب'
      : nextCandidate.currentStage;
  const nextCallCount = Number(nextCandidate.callCount || 0) + 1;

  const { data, error } = await supabase
    .from('patient_queue_entries' as any)
    .update({
      is_called: true,
      called_at: nowIso,
      called_by_staff_id: actor.userId || null,
      called_by_name: actor.name || 'موظف',
      call_count: nextCallCount,
      room_label: options?.roomLabel?.trim() || nextCandidate.roomLabel || null,
      current_stage: nextStage,
      stage_status: 'in_progress',
      stage_started_at: nextStage !== nextCandidate.currentStage ? nowIso : nextCandidate.stageStartedAt || nowIso,
      last_updated_by_staff_id: actor.userId || null,
      last_updated_by_name: actor.name || 'موظف',
      last_updated_at: nowIso,
      updated_at: nowIso,
    } as any)
    .eq('id', nextCandidate.id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(error?.message || 'تعذر مناداة المريض التالي');
  }

  const updated = mapQueueEntryRow(data as unknown as Record<string, unknown>);
  await appendJourneyEvent({
    queueEntryId: nextCandidate.id,
    bookingId: nextCandidate.bookingId,
    patientId: nextCandidate.patientId,
    eventType: 'called_next',
    fromPrimaryStatus: nextCandidate.primaryStatus,
    toPrimaryStatus: nextCandidate.primaryStatus,
    fromStage: nextCandidate.currentStage,
    toStage: updated.currentStage,
    stageStatus: 'in_progress',
    actor,
    notes: `مناداة الدور رقم ${nextCandidate.queueNumber}`,
    occurredAt: nowIso,
  });

  return updated;
}

export async function recallQueueEntry(
  user: PermissionUser,
  entry: QueueEntryRecord,
  actor: StaffActor,
  options?: { roomLabel?: string; cooldownMs?: number },
): Promise<QueueEntryRecord> {
  if (!hasQueuePermission(user, 'queue_manage_ordering')) {
    throw new Error('ليس لديك صلاحية إعادة مناداة الدور');
  }
  if (TERMINAL_PRIMARY_STATUSES.has(entry.primaryStatus) || entry.primaryStatus !== 'وصل المريض') {
    throw new Error('يمكن إعادة المناداة فقط للمريض الحاضر داخل العيادة');
  }
  const cooldown = options?.cooldownMs ?? CALL_COOLDOWN_MS;
  if (entry.calledAt && cooldown > 0) {
    const elapsed = Date.now() - new Date(entry.calledAt).getTime();
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < cooldown) {
      throw new Error('تمت مناداة هذا الدور للتو — يرجى الانتظار بضع ثوانٍ قبل إعادة المناداة');
    }
  }
  const nowIso = new Date().toISOString();
  const nextCallCount = Number(entry.callCount || 0) + 1;

  const { data, error } = await supabase
    .from('patient_queue_entries' as any)
    .update({
      is_called: true,
      called_at: nowIso,
      last_recalled_at: nowIso,
      called_by_staff_id: actor.userId || null,
      called_by_name: actor.name || 'موظف',
      call_count: nextCallCount,
      room_label: options?.roomLabel?.trim() || entry.roomLabel || null,
      last_updated_by_staff_id: actor.userId || null,
      last_updated_by_name: actor.name || 'موظف',
      last_updated_at: nowIso,
      updated_at: nowIso,
    } as any)
    .eq('id', entry.id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(error?.message || 'تعذر إعادة مناداة الدور');
  }

  const updated = mapQueueEntryRow(data as unknown as Record<string, unknown>);
  await appendJourneyEvent({
    queueEntryId: entry.id,
    bookingId: entry.bookingId,
    patientId: entry.patientId,
    eventType: 'recalled',
    fromPrimaryStatus: entry.primaryStatus,
    toPrimaryStatus: entry.primaryStatus,
    fromStage: entry.currentStage,
    toStage: entry.currentStage,
    oldValue: String(entry.callCount || 0),
    newValue: String(nextCallCount),
    actor,
    notes: `إعادة مناداة الدور رقم ${entry.queueNumber} (المرة ${nextCallCount})`,
    occurredAt: nowIso,
  }).catch(() => undefined);

  return updated;
}

export async function skipQueueEntry(
  user: PermissionUser,
  entry: QueueEntryRecord,
  allDayEntries: QueueEntryRecord[],
  actor: StaffActor,
  reason: string,
): Promise<QueueEntryRecord> {
  if (!hasQueuePermission(user, 'queue_manage_ordering')) {
    throw new Error('ليس لديك صلاحية تخطي الدور في قائمة الانتظار');
  }
  const cleanReason = reason.trim();
  if (!cleanReason) {
    throw new Error('يجب كتابة سبب واضح عند تخطي الدور');
  }
  if (entry.primaryStatus !== 'وصل المريض') {
    throw new Error('يمكن تخطي الدور فقط للمرضى الحاضرين في قائمة الانتظار');
  }

  const maxOrder = allDayEntries.reduce(
    (max, item) => (Number.isFinite(item.callOrder) && item.callOrder > max ? item.callOrder : max),
    entry.callOrder,
  );
  const nextCallOrder = maxOrder + 1;
  const nextSkipCount = Number(entry.skipCount || 0) + 1;
  const nowIso = new Date().toISOString();

  const { data, error } = await supabase
    .from('patient_queue_entries' as any)
    .update({
      is_called: false,
      call_order: nextCallOrder,
      skipped_at: nowIso,
      skipped_by_staff_id: actor.userId || null,
      skipped_by_name: actor.name || 'موظف',
      skip_reason: cleanReason,
      skip_count: nextSkipCount,
      stage_status: 'skipped',
      stage_status_reason: cleanReason,
      last_updated_by_staff_id: actor.userId || null,
      last_updated_by_name: actor.name || 'موظف',
      last_updated_at: nowIso,
      updated_at: nowIso,
    } as any)
    .eq('id', entry.id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(error?.message || 'تعذر تخطي الدور');
  }

  const updated = mapQueueEntryRow(data as unknown as Record<string, unknown>);
  await appendJourneyEvent({
    queueEntryId: entry.id,
    bookingId: entry.bookingId,
    patientId: entry.patientId,
    eventType: 'skipped',
    fromPrimaryStatus: entry.primaryStatus,
    toPrimaryStatus: entry.primaryStatus,
    fromStage: entry.currentStage,
    toStage: entry.currentStage,
    stageStatus: 'skipped',
    oldValue: String(entry.callOrder),
    newValue: String(nextCallOrder),
    actor,
    reason: cleanReason,
    notes: `تخطي الدور رقم ${entry.queueNumber}`,
    occurredAt: nowIso,
  }).catch(() => undefined);

  return updated;
}

export async function reorderQueueEntry(
  user: PermissionUser,
  entry: QueueEntryRecord,
  swapWith: QueueEntryRecord,
  actor: StaffActor,
): Promise<void> {
  if (!hasQueuePermission(user, 'queue_manage_ordering')) {
    throw new Error('ليس لديك صلاحية تعديل ترتيب قائمة الانتظار');
  }
  const nowIso = new Date().toISOString();
  const orderA = entry.callOrder;
  const orderB = swapWith.callOrder === orderA ? orderA + 1 : swapWith.callOrder;

  const [res1, res2] = await Promise.all([
    supabase
      .from('patient_queue_entries' as any)
      .update({
        call_order: orderB,
        last_updated_by_staff_id: actor.userId || null,
        last_updated_by_name: actor.name || 'موظف',
        last_updated_at: nowIso,
        updated_at: nowIso,
      } as any)
      .eq('id', entry.id),
    supabase
      .from('patient_queue_entries' as any)
      .update({
        call_order: orderA,
        last_updated_by_staff_id: actor.userId || null,
        last_updated_by_name: actor.name || 'موظف',
        last_updated_at: nowIso,
        updated_at: nowIso,
      } as any)
      .eq('id', swapWith.id),
  ]);
  if (res1.error || res2.error) {
    throw new Error(res1.error?.message || res2.error?.message || 'تعذر تغيير ترتيب الانتظار');
  }
}

// ---------------------------------------------------------------------------
// Reliable Timestamp Calculations & Statistics (Never fabricates timestamps)
// ---------------------------------------------------------------------------
export function computeEntryWaitingMinutes(
  entry: QueueEntryRecord,
  journeyEvents?: QueueJourneyEventRecord[],
  nowMs: number = Date.now(),
): number | null {
  if (!entry.arrivedAt) return null;
  const arrivedMs = new Date(entry.arrivedAt).getTime();
  if (!Number.isFinite(arrivedMs)) return null;

  // If still waiting in clinic, live waiting duration since arrival
  if (entry.primaryStatus === 'وصل المريض' && WAITING_QUEUE_STAGES.has(entry.currentStage)) {
    if (nowMs < arrivedMs) return null;
    return Math.round((nowMs - arrivedMs) / 60000);
  }

  // Otherwise check the earliest real exam entry timestamp, or completion/cancellation timestamp
  const firstExamEvent = (journeyEvents || []).find(
    (ev) => ev.queueEntryId === entry.id && ev.toStage === 'داخل الكشف',
  );
  const endTs = firstExamEvent?.occurredAt || entry.completedAt || entry.cancelledAt;
  if (!endTs) return null;

  const endMs = new Date(endTs).getTime();
  if (!Number.isFinite(endMs) || endMs < arrivedMs) return null;
  return Math.round((endMs - arrivedMs) / 60000);
}

export function computeEntryVisitDurationMinutes(entry: QueueEntryRecord): number | null {
  if (!entry.arrivedAt || !entry.completedAt) return null;
  const arrivedMs = new Date(entry.arrivedAt).getTime();
  const completedMs = new Date(entry.completedAt).getTime();
  if (!Number.isFinite(arrivedMs) || !Number.isFinite(completedMs) || completedMs < arrivedMs) {
    return null;
  }
  return Math.round((completedMs - arrivedMs) / 60000);
}

export function isQueueEntryDelayed(
  entry: QueueEntryRecord,
  delayThresholdMinutes: number,
  todayStr: string = cairoTodayStr(),
  nowDate: Date = new Date(),
): boolean {
  if (TERMINAL_PRIMARY_STATUSES.has(entry.primaryStatus)) return false;

  if (entry.primaryStatus === 'وصل المريض' && WAITING_QUEUE_STAGES.has(entry.currentStage)) {
    const waited = computeEntryWaitingMinutes(entry, undefined, nowDate.getTime());
    return waited !== null && waited >= delayThresholdMinutes;
  }

  if (
    entry.primaryStatus === 'تم الحجز' &&
    entry.appointmentDate === todayStr &&
    entry.appointmentTime
  ) {
    const apptMin = parseFlexibleTimeToMinutes(entry.appointmentTime);
    if (apptMin !== null) {
      const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes();
      return nowMin - apptMin >= delayThresholdMinutes;
    }
  }
  return false;
}

export function formatMinutesArabic(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '—';
  if (minutes < 1) return 'أقل من دقيقة';
  if (minutes < 60) return `${Math.round(minutes)} د`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return m > 0 ? `${h} س ${m} د` : `${h} س`;
}

export function formatSecondsArabic(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${Math.round(seconds)} ث`;
  return formatMinutesArabic(seconds / 60);
}

export function computeEntryExamDurationMinutes(
  entry: QueueEntryRecord,
  journeyEvents?: QueueJourneyEventRecord[],
): number | null {
  let startTs = entry.examStartedAt;
  const entryEvents = (journeyEvents || [])
    .filter((ev) => ev.queueEntryId === entry.id)
    .sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime());

  if (!startTs) {
    const startEv = entryEvents.find((ev) => ev.toStage === 'داخل الكشف');
    startTs = startEv?.occurredAt;
  }
  if (!startTs) return null;

  const startMs = new Date(startTs).getTime();
  if (!Number.isFinite(startMs)) return null;

  const leaveEv = entryEvents.find(
    (ev) => ev.fromStage === 'داخل الكشف' && ev.toStage !== 'داخل الكشف' && new Date(ev.occurredAt).getTime() >= startMs,
  );
  const endTs = leaveEv?.occurredAt || entry.completedAt;
  if (!endTs) return null;

  const endMs = new Date(endTs).getTime();
  if (!Number.isFinite(endMs) || endMs < startMs) return null;
  return Math.round((endMs - startMs) / 60000);
}

export function computeQueueStageBreakdown(
  entries: QueueEntryRecord[],
  journeyEvents: QueueJourneyEventRecord[],
): QueueStageStatsRow[] {
  const stageCurrent = new Map<string, number>();
  const stageDurations = new Map<string, number[]>();
  const stageTransitions = new Map<string, number>();

  for (const e of entries) {
    stageCurrent.set(e.currentStage, (stageCurrent.get(e.currentStage) || 0) + 1);
  }

  for (const ev of journeyEvents) {
    stageTransitions.set(ev.toStage, (stageTransitions.get(ev.toStage) || 0) + 1);
    if (
      ev.fromStage &&
      ev.durationFromPreviousSeconds !== null &&
      ev.durationFromPreviousSeconds !== undefined &&
      ev.durationFromPreviousSeconds >= 0 &&
      ev.durationFromPreviousSeconds <= 12 * 3600
    ) {
      const list = stageDurations.get(ev.fromStage) || [];
      list.push(ev.durationFromPreviousSeconds / 60);
      stageDurations.set(ev.fromStage, list);
    }
  }

  const avg = (list: number[]): number | null =>
    list.length === 0 ? null : Math.round((list.reduce((s, n) => s + n, 0) / list.length) * 10) / 10;

  return QUEUE_JOURNEY_STAGES.filter(
    (st) =>
      (stageCurrent.get(st) || 0) > 0 ||
      (stageTransitions.get(st) || 0) > 0 ||
      (stageDurations.get(st)?.length || 0) > 0,
  ).map((stage) => ({
    stage,
    currentCount: stageCurrent.get(stage) || 0,
    transitionCount: stageTransitions.get(stage) || 0,
    averageDurationMinutes: avg(stageDurations.get(stage) || []),
  }));
}

export function computeQueuePeakHours(entries: QueueEntryRecord[]): QueuePeakHourRow[] {
  const buckets = new Map<number, number>();
  for (const e of entries) {
    let hour: number | null = null;
    if (e.arrivedAt) {
      const d = new Date(e.arrivedAt);
      if (Number.isFinite(d.getTime())) hour = d.getHours();
    } else if (e.appointmentTime) {
      const mins = parseFlexibleTimeToMinutes(e.appointmentTime);
      if (mins !== null) hour = Math.floor(mins / 60);
    }
    if (hour !== null && hour >= 0 && hour <= 23) {
      buckets.set(hour, (buckets.get(hour) || 0) + 1);
    }
  }
  return Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([hour, count]) => ({
      hour,
      label: `${String(hour).padStart(2, '0')}:00`,
      count,
    }));
}

export function computeQueuePeriodComparison(
  currentSummary: QueueStatisticsSummary,
  previousSummary: QueueStatisticsSummary,
  currentLabel: string,
  previousLabel: string,
): QueuePeriodComparison {
  const makeMetric = (
    label: string,
    current: number | null | undefined,
    previous: number | null | undefined,
    unit?: string,
  ) => {
    const c = current ?? null;
    const p = previous ?? null;
    const delta = c !== null && p !== null ? Math.round((c - p) * 10) / 10 : null;
    return { label, current: c, previous: p, delta, unit };
  };

  return {
    currentLabel,
    previousLabel,
    metrics: [
      makeMetric('إجمالي المرضى', currentSummary.totalAppointments, previousSummary.totalAppointments),
      makeMetric('المرضى الذين حضروا', currentSummary.arrivedCount, previousSummary.arrivedCount),
      makeMetric('الزيارات المكتملة', currentSummary.completedCount, previousSummary.completedCount),
      makeMetric('لم يحضر', currentSummary.noShowCount, previousSummary.noShowCount),
      makeMetric('الملغاة', currentSummary.cancelledCount, previousSummary.cancelledCount),
      makeMetric('المتأخرون عن الحد', currentSummary.delayedCount, previousSummary.delayedCount),
      makeMetric('متوسط الانتظار', currentSummary.averageWaitingMinutes, previousSummary.averageWaitingMinutes, 'د'),
      makeMetric('متوسط مدة الزيارة', currentSummary.averageVisitDurationMinutes, previousSummary.averageVisitDurationMinutes, 'د'),
      makeMetric('متوسط وقت الكشف', currentSummary.averageExamDurationMinutes ?? null, previousSummary.averageExamDurationMinutes ?? null, 'د'),
    ],
  };
}

export function computeQueueStatistics(
  entries: QueueEntryRecord[],
  journeyEvents: QueueJourneyEventRecord[],
  delayThresholdMinutes: number,
  todayStr: string = cairoTodayStr(),
  nowDate: Date = new Date(),
): QueueStatisticsSummary {
  const nowMs = nowDate.getTime();
  const waitSamples: number[] = [];
  const visitSamples: number[] = [];
  const examSamples: number[] = [];
  const doctorBuckets = new Map<
    string,
    {
      total: number;
      arrived: number;
      completed: number;
      noShow: number;
      cancelled: number;
      waiting: number;
      delayed: number;
      waits: number[];
      visits: number[];
      exams: number[];
    }
  >();

  let arrivedCount = 0;
  let completedCount = 0;
  let noShowCount = 0;
  let cancelledCount = 0;
  let currentlyWaitingCount = 0;
  let inExamCount = 0;
  let delayedCount = 0;

  for (const e of entries) {
    const docKey = e.doctorName || 'غير محدد';
    if (!doctorBuckets.has(docKey)) {
      doctorBuckets.set(docKey, {
        total: 0,
        arrived: 0,
        completed: 0,
        noShow: 0,
        cancelled: 0,
        waiting: 0,
        delayed: 0,
        waits: [],
        visits: [],
        exams: [],
      });
    }
    const bucket = doctorBuckets.get(docKey)!;
    bucket.total += 1;

    if (e.arrivedAt || e.primaryStatus === 'وصل المريض' || e.primaryStatus === 'تم إنهاء الزيارة') {
      if (e.primaryStatus !== 'تم الحجز' && e.primaryStatus !== 'لم يحضر') {
        if (e.arrivedAt || e.primaryStatus === 'وصل المريض') {
          arrivedCount += 1;
          bucket.arrived += 1;
        }
      }
    }

    if (e.primaryStatus === 'وصل المريض') {
      if (IN_EXAM_STAGES.has(e.currentStage)) {
        inExamCount += 1;
      } else if (WAITING_QUEUE_STAGES.has(e.currentStage)) {
        currentlyWaitingCount += 1;
        bucket.waiting += 1;
      }
    } else if (e.primaryStatus === 'تم إنهاء الزيارة') {
      completedCount += 1;
      bucket.completed += 1;
    } else if (e.primaryStatus === 'لم يحضر') {
      noShowCount += 1;
      bucket.noShow += 1;
    } else if (e.primaryStatus === 'تم إلغاء الزيارة') {
      cancelledCount += 1;
      bucket.cancelled += 1;
    }

    if (isQueueEntryDelayed(e, delayThresholdMinutes, todayStr, nowDate)) {
      delayedCount += 1;
      bucket.delayed += 1;
    }

    const waitMin = computeEntryWaitingMinutes(e, journeyEvents, nowMs);
    if (waitMin !== null) {
      waitSamples.push(waitMin);
      bucket.waits.push(waitMin);
    }
    const visitMin = computeEntryVisitDurationMinutes(e);
    if (visitMin !== null) {
      visitSamples.push(visitMin);
      bucket.visits.push(visitMin);
    }
    const examMin = computeEntryExamDurationMinutes(e, journeyEvents);
    if (examMin !== null) {
      examSamples.push(examMin);
      bucket.exams.push(examMin);
    }
  }

  const avg = (list: number[]): number | null =>
    list.length === 0 ? null : Math.round((list.reduce((s, n) => s + n, 0) / list.length) * 10) / 10;

  const byDoctor: QueueDoctorStatsRow[] = Array.from(doctorBuckets.entries())
    .map(([doctorName, b]) => ({
      doctorName,
      totalAppointments: b.total,
      arrivedCount: b.arrived,
      completedCount: b.completed,
      noShowCount: b.noShow,
      cancelledCount: b.cancelled,
      currentlyWaitingCount: b.waiting,
      delayedCount: b.delayed,
      averageWaitingMinutes: avg(b.waits),
      averageVisitDurationMinutes: avg(b.visits),
      averageExamDurationMinutes: avg(b.exams),
    }))
    .sort((a, b) => b.totalAppointments - a.totalAppointments);

  return {
    totalAppointments: entries.length,
    arrivedCount,
    completedCount,
    noShowCount,
    cancelledCount,
    currentlyWaitingCount,
    inExamCount,
    delayedCount,
    averageWaitingMinutes: avg(waitSamples),
    waitingSampleCount: waitSamples.length,
    averageVisitDurationMinutes: avg(visitSamples),
    visitDurationSampleCount: visitSamples.length,
    averageExamDurationMinutes: avg(examSamples),
    examDurationSampleCount: examSamples.length,
    byDoctor,
    byStage: computeQueueStageBreakdown(entries, journeyEvents),
    peakHours: computeQueuePeakHours(entries),
  };
}

/**
 * Fetches privacy-safe data for the standalone public waiting display (/queue-display).
 * Calls the hardened SECURITY DEFINER RPC `get_public_queue_display` — NEVER reads
 * `patient_queue_entries` or `patients` directly.
 */
export async function fetchPublicQueueDisplay(options?: {
  limit?: number;
  offset?: number;
}): Promise<PublicQueueDisplayPayload> {
  const safeLimit = clampInt(options?.limit, 8, 1, 50);
  const safeOffset = Math.max(Math.floor(Number(options?.offset || 0)), 0);

  const rpcParams: Record<string, unknown> = {
    _limit: safeLimit,
    _offset: safeOffset,
  };
  if (isPreviewMockBridgeEnabled()) {
    const { snapshot } = await pullQueueDisplayBridgeSnapshot();
    if (snapshot) {
      if (snapshot.entries.length > 0) rpcParams._bridge_entries = snapshot.entries;
      if (snapshot.settings) rpcParams._bridge_settings = snapshot.settings;
    }
  }

  const { data, error } = await supabase.rpc('get_public_queue_display' as any, rpcParams);

  if (error) {
    throw new Error(error.message || 'تعذر تحميل بيانات شاشة الانتظار العامة');
  }

  const raw = (data || {}) as Record<string, any>;
  const rawSettings = (raw.settings || {}) as Record<string, any>;
  const rawStats = (raw.stats || {}) as Record<string, any>;
  const rawPagination = (raw.pagination || {}) as Record<string, any>;

  const sanitizeItem = (item: any): PublicQueueDisplayItem => ({
    queueNumber: Number(item?.queue_number ?? item?.queueNumber ?? 0),
    patientName:
      typeof (item?.patient_name ?? item?.patientName) === 'string' &&
      String(item?.patient_name ?? item?.patientName).trim()
        ? String(item?.patient_name ?? item?.patientName).trim()
        : undefined,
    calledAt: item?.called_at ? String(item.called_at) : undefined,
    callCount: item?.call_count !== undefined ? Number(item.call_count) : undefined,
    doctorName: item?.doctor_name ? String(item.doctor_name) : undefined,
    roomLabel: item?.room_label ? String(item.room_label) : undefined,
    publicStage: item?.public_stage ? String(item.public_stage) : undefined,
    isPriority: Boolean(item?.is_priority),
  });

  return {
    displayEnabled: raw.display_enabled !== false,
    queueDate: String(raw.queue_date || cairoTodayStr()),
    serverTime: String(raw.server_time || new Date().toISOString()),
    settings: {
      welcomeMessage:
        typeof rawSettings.welcome_message === 'string' && rawSettings.welcome_message.trim()
          ? rawSettings.welcome_message.trim()
          : DEFAULT_DISPLAY_WELCOME_MESSAGE,
      refreshSeconds: clampInt(rawSettings.refresh_seconds, 10, 5, 120),
      pageSize: clampInt(rawSettings.page_size, 8, 2, 20),
      pageIntervalSeconds: clampInt(rawSettings.page_interval_seconds, 8, 3, 60),
      showDoctor: rawSettings.show_doctor !== false,
      showRoom: rawSettings.show_room !== false,
      showStage: rawSettings.show_stage !== false,
      audioEnabled: rawSettings.audio_enabled !== false,
      voiceAnnouncement: rawSettings.voice_announcement !== false,
      fullscreenHint: rawSettings.fullscreen_hint !== false,
    },
    stats: {
      waitingCount: Number(rawStats.waiting_count || 0),
      inProgressCount: Number(rawStats.in_progress_count || 0),
      completedCount: Number(rawStats.completed_count || 0),
      totalActiveCount: Number(rawStats.total_active_count || 0),
    },
    pagination: {
      totalUpcoming: Number(rawPagination.total_upcoming || 0),
      limit: Number(rawPagination.limit || safeLimit),
      offset: Number(rawPagination.offset || safeOffset),
    },
    currentCalled: Array.isArray(raw.current_called)
      ? raw.current_called.map(sanitizeItem).filter((i) => i.queueNumber > 0)
      : [],
    upcoming: Array.isArray(raw.upcoming)
      ? raw.upcoming.map(sanitizeItem).filter((i) => i.queueNumber > 0)
      : [],
  };
}

export function buildQueuePrintReportHtml(
  entries: QueueEntryRecord[],
  summary: QueueStatisticsSummary,
  dateLabel: string,
): string {
  const rowsHtml = entries
    .map((e) => {
      const arrivedTime = e.arrivedAt ? new Date(e.arrivedAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '—';
      const completedTime = e.completedAt ? new Date(e.completedAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '—';
      const waitMin = computeEntryWaitingMinutes(e);
      return `
        <tr>
          <td>#${escapeHtml(e.queueNumber)}</td>
          <td>${escapeHtml(e.patientName)} ${e.patientCode ? `(${escapeHtml(e.patientCode)})` : ''}</td>
          <td dir="ltr">${escapeHtml(e.patientPhone)}</td>
          <td>${escapeHtml(e.doctorName)}</td>
          <td>${escapeHtml(e.appointmentDate)} ${escapeHtml(e.appointmentTime || '')}</td>
          <td>${escapeHtml(arrivedTime)}</td>
          <td>${escapeHtml(completedTime)}</td>
          <td>${escapeHtml(formatMinutesArabic(waitMin))}</td>
          <td>${escapeHtml(e.primaryStatus)}</td>
          <td>${escapeHtml(e.currentStage)}</td>
          <td>${escapeHtml(e.lastUpdatedByName || '—')}</td>
        </tr>
      `;
    })
    .join('');

  return `
    <div dir="rtl" style="font-family: system-ui, -apple-system, sans-serif; color: #172B3A;">
      <h2 style="margin-bottom: 4px; color: #087F8C;">تقرير إدارة انتظار المرضى</h2>
      <p style="margin-top: 0; color: #718394; font-size: 13px;">الفترة: ${escapeHtml(dateLabel)}</p>
      <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 14px 0; font-size: 12px;">
        <div style="border: 1px solid #DFEAF0; padding: 8px; border-radius: 8px;">إجمالي المواعيد: <strong>${summary.totalAppointments}</strong></div>
        <div style="border: 1px solid #DFEAF0; padding: 8px; border-radius: 8px;">وصل المريض: <strong>${summary.arrivedCount}</strong></div>
        <div style="border: 1px solid #DFEAF0; padding: 8px; border-radius: 8px;">تم إنهاء الزيارة: <strong>${summary.completedCount}</strong></div>
        <div style="border: 1px solid #DFEAF0; padding: 8px; border-radius: 8px;">لم يحضر / ملغى: <strong>${summary.noShowCount} / ${summary.cancelledCount}</strong></div>
      </div>
      <p style="font-size: 12px; color: #556677;">
        متوسط وقت الانتظار: <strong>${escapeHtml(formatMinutesArabic(summary.averageWaitingMinutes))}</strong>
        • متوسط مدة الزيارة: <strong>${escapeHtml(formatMinutesArabic(summary.averageVisitDurationMinutes))}</strong>
        • متوسط وقت الكشف: <strong>${escapeHtml(formatMinutesArabic(summary.averageExamDurationMinutes))}</strong>
        • المتأخرون عن الحد: <strong>${summary.delayedCount}</strong>
      </p>
      <table border="1" cellspacing="0" cellpadding="6" style="width: 100%; border-collapse: collapse; font-size: 11px; border-color: #DFEAF0;">
        <thead style="background: #F5FAFC;">
          <tr>
            <th>الدور</th>
            <th>المريض</th>
            <th>الهاتف</th>
            <th>الطبيب</th>
            <th>الموعد</th>
            <th>وقت الوصول</th>
            <th>وقت الإنهاء</th>
            <th>مدة الانتظار</th>
            <th>الحالة الأساسية</th>
            <th>المرحلة</th>
            <th>آخر تحديث بواسطة</th>
          </tr>
        </thead>
        <tbody>${rowsHtml || '<tr><td colspan="11" style="text-align:center;">لا توجد بيانات</td></tr>'}</tbody>
      </table>
    </div>
  `;
}

export {
  ACTIVE_CLINIC_STAGES,
  IN_EXAM_STAGES,
  PRIMARY_VISIT_STATUSES,
  QUEUE_JOURNEY_STAGES,
  TERMINAL_PRIMARY_STATUSES,
  WAITING_QUEUE_STAGES,
};
