import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { weekdayOf } from './dateUtils';
import {
  WEEKDAY_KEYS,
  WEEKDAY_LABELS_AR,
  generateSlotsForShifts,
  getLocationShiftsForDate,
  hhmmToMinutes,
  normalizeWeeklySchedule,
  parseFlexibleTimeToMinutes,
  type ClinicLocation,
  type LocationShift,
  type WeekdayKey,
  type WeeklySchedule,
} from './clinicLocations';
import {
  isClosedWorkingHoursText,
  parseWorkingHoursText,
} from './bookingValidation';

export const SCHEDULE_EXCEPTIONS_CHANGED_EVENT = 'barada-schedule-exceptions-changed';

export type ScheduleExceptionType =
  | 'holiday'
  | 'temporary_closure'
  | 'emergency_closure'
  | 'special_working_day'
  | 'extended_hours'
  | 'temporary_change';

export const EXCEPTION_TYPE_LABELS_AR: Record<ScheduleExceptionType, string> = {
  holiday: 'إجازة رسمية',
  temporary_closure: 'إغلاق مؤقت',
  emergency_closure: 'إغلاق طارئ',
  special_working_day: 'يوم عمل استثنائي',
  extended_hours: 'تمديد ساعات عمل',
  temporary_change: 'تغيير مؤقت',
};

export const CLOSED_EXCEPTION_TYPES: ReadonlyArray<ScheduleExceptionType> = [
  'holiday',
  'temporary_closure',
  'emergency_closure',
];

export interface ScheduleException {
  id: string;
  locationId?: string | null;
  exceptionDate: string; // YYYY-MM-DD
  exceptionType: ScheduleExceptionType;
  isClosed: boolean;
  shifts: LocationShift[];
  reason?: string;
  isActive: boolean;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ScheduleExceptionInput {
  locationId?: string | null;
  exceptionDate: string;
  exceptionType: ScheduleExceptionType;
  isClosed: boolean;
  shifts: LocationShift[];
  reason?: string;
  isActive?: boolean;
}

export interface ServiceAvailabilityConfig {
  isActive?: boolean;
  isPubliclyBookable?: boolean;
  isStaffBookable?: boolean;
  availableFrom?: string | null;
  availableUntil?: string | null;
  useCustomSchedule?: boolean;
  weeklySchedule?: WeeklySchedule | null;
  unavailableMessage?: string | null;
}

export interface ValidationOutcome {
  ok: boolean;
  message?: string;
  code?: string;
}

export interface EffectiveDayResolution {
  isClosed: boolean;
  shifts: LocationShift[];
  source: 'exception' | 'location' | 'settings' | 'none';
  exception?: ScheduleException | null;
  reason?: string;
}

export interface ServiceAvailabilityCheck {
  available: boolean;
  code?: string;
  reason?: string;
}

export interface AvailabilityIntersectionResult {
  slots: string[];
  isClosed: boolean;
  code?: string;
  reason?: string;
  effectiveShifts: LocationShift[];
  clinicResolution: EffectiveDayResolution;
}

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const minutesToHhmm = (minutes: number): string => {
  const clamped = Math.max(0, Math.min(24 * 60, minutes));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

/**
 * Validates a list of shifts strictly: HH:MM format, end > start,
 * no exact duplicates, and no overlapping intervals.
 */
export function validateShiftsNoOverlapNoDuplicate(
  shifts: LocationShift[],
  contextLabel = 'الفترة',
): ValidationOutcome {
  if (!Array.isArray(shifts) || shifts.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_SHIFTS',
      message: `يجب إضافة فترة عمل واحدة على الأقل (${contextLabel}).`,
    };
  }

  const normalized: Array<{ startMin: number; endMin: number; start: string; end: string }> = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < shifts.length; i++) {
    const s = shifts[i];
    const start = String(s?.start || '').trim();
    const end = String(s?.end || '').trim();

    if (!HHMM_REGEX.test(start) || !HHMM_REGEX.test(end)) {
      return {
        ok: false,
        code: 'INVALID_TIME_FORMAT',
        message: `صيغة الوقت غير صالحة في ${contextLabel} رقم ${i + 1} (يجب استخدام HH:MM).`,
      };
    }

    const startMin = hhmmToMinutes(start);
    const endMin = hhmmToMinutes(end);
    if (startMin < 0 || endMin < 0 || endMin <= startMin) {
      return {
        ok: false,
        code: 'INVALID_TIME_RANGE',
        message: `يجب أن يكون وقت النهاية بعد وقت البداية في ${contextLabel} رقم ${i + 1}.`,
      };
    }

    const key = `${start}-${end}`;
    if (seenKeys.has(key)) {
      return {
        ok: false,
        code: 'DUPLICATE_SHIFT',
        message: `توجد فترة عمل مكررة (${start} - ${end}) في ${contextLabel}.`,
      };
    }
    seenKeys.add(key);
    normalized.push({ startMin, endMin, start, end });
  }

  const sorted = [...normalized].sort((a, b) => a.startMin - b.startMin);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.startMin < prev.endMin) {
      return {
        ok: false,
        code: 'OVERLAPPING_SHIFTS',
        message: `تداخل في فترات العمل في ${contextLabel}: (${prev.start} - ${prev.end}) مع (${curr.start} - ${curr.end}).`,
      };
    }
  }

  return { ok: true };
}

/**
 * Validates a full weekly schedule strictly across all enabled days.
 */
export function validateStrictWeeklySchedule(
  schedule: WeeklySchedule,
  requireAtLeastOneOpenDay = true,
): ValidationOutcome {
  let openDaysCount = 0;

  for (const key of WEEKDAY_KEYS) {
    const day = schedule[key];
    if (!day || !day.enabled) continue;
    openDaysCount++;
    const check = validateShiftsNoOverlapNoDuplicate(
      day.shifts || [],
      `يوم ${WEEKDAY_LABELS_AR[key]}`,
    );
    if (!check.ok) return check;
  }

  if (requireAtLeastOneOpenDay && openDaysCount === 0) {
    return {
      ok: false,
      code: 'NO_OPEN_DAYS',
      message: 'يجب تفعيل يوم عمل واحد على الأقل في الجدول الأسبوعي.',
    };
  }

  return { ok: true };
}

export function validateScheduleException(input: ScheduleExceptionInput): ValidationOutcome {
  if (!DATE_REGEX.test((input.exceptionDate || '').trim())) {
    return {
      ok: false,
      code: 'INVALID_DATE',
      message: 'يرجى تحديد تاريخ صحيح للاستثناء (YYYY-MM-DD).',
    };
  }

  if (!(input.exceptionType in EXCEPTION_TYPE_LABELS_AR)) {
    return {
      ok: false,
      code: 'INVALID_EXCEPTION_TYPE',
      message: 'نوع الاستثناء غير صالح.',
    };
  }

  if (!input.isClosed) {
    const shiftsCheck = validateShiftsNoOverlapNoDuplicate(
      input.shifts || [],
      `الاستثناء بتاريخ ${input.exceptionDate}`,
    );
    if (!shiftsCheck.ok) return shiftsCheck;
  }

  return { ok: true };
}

export function validateServiceAvailability(config: ServiceAvailabilityConfig): ValidationOutcome {
  const from = (config.availableFrom || '').trim();
  const until = (config.availableUntil || '').trim();

  if (from && !DATE_REGEX.test(from)) {
    return { ok: false, code: 'INVALID_START_DATE', message: 'تاريخ بداية إتاحة الخدمة غير صالح.' };
  }
  if (until && !DATE_REGEX.test(until)) {
    return { ok: false, code: 'INVALID_END_DATE', message: 'تاريخ نهاية إتاحة الخدمة غير صالح.' };
  }
  if (from && until && until < from) {
    return {
      ok: false,
      code: 'INVALID_DATE_RANGE',
      message: 'تاريخ نهاية إتاحة الخدمة يجب أن يكون في نفس تاريخ البداية أو بعده.',
    };
  }

  if (config.useCustomSchedule) {
    if (!config.weeklySchedule) {
      return {
        ok: false,
        code: 'MISSING_CUSTOM_SCHEDULE',
        message: 'يرجى تحديد جدول مواعيد العمل المخصص للخدمة.',
      };
    }
    return validateStrictWeeklySchedule(config.weeklySchedule, true);
  }

  return { ok: true };
}

/**
 * Exact interval intersection of two shift lists (in 24h minute ranges).
 */
export function intersectShiftLists(
  shiftsA: LocationShift[],
  shiftsB: LocationShift[],
): LocationShift[] {
  if (!shiftsA.length || !shiftsB.length) return [];

  const intervalsA = shiftsA
    .map((s) => ({ start: hhmmToMinutes(s.start), end: hhmmToMinutes(s.end) }))
    .filter((i) => i.start >= 0 && i.end > i.start)
    .sort((a, b) => a.start - b.start);

  const intervalsB = shiftsB
    .map((s) => ({ start: hhmmToMinutes(s.start), end: hhmmToMinutes(s.end) }))
    .filter((i) => i.start >= 0 && i.end > i.start)
    .sort((a, b) => a.start - b.start);

  const result: Array<{ start: number; end: number }> = [];
  let i = 0;
  let j = 0;
  while (i < intervalsA.length && j < intervalsB.length) {
    const start = Math.max(intervalsA[i].start, intervalsB[j].start);
    const end = Math.min(intervalsA[i].end, intervalsB[j].end);
    if (end > start) {
      result.push({ start, end });
    }
    if (intervalsA[i].end < intervalsB[j].end) {
      i++;
    } else {
      j++;
    }
  }

  // Merge adjacent/overlapping result intervals defensively
  const merged: Array<{ start: number; end: number }> = [];
  for (const r of result) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) {
      last.end = Math.max(last.end, r.end);
    } else {
      merged.push({ ...r });
    }
  }

  return merged.map((r) => ({
    start: minutesToHhmm(r.start),
    end: minutesToHhmm(r.end),
  }));
}

/**
 * Finds the highest-priority active exception for a date (location-specific beats clinic-wide).
 */
export function findActiveExceptionForDate(
  exceptions: ScheduleException[] | undefined | null,
  dateStr: string,
  locationId?: string | null,
): ScheduleException | null {
  if (!exceptions || exceptions.length === 0 || !dateStr) return null;
  const matching = exceptions.filter(
    (e) =>
      e.isActive &&
      e.exceptionDate === dateStr &&
      (!e.locationId || !locationId || e.locationId === locationId),
  );
  if (matching.length === 0) return null;
  matching.sort((a, b) => {
    const aExact = locationId && a.locationId === locationId ? 0 : 1;
    const bExact = locationId && b.locationId === locationId ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
  return matching[0];
}

/**
 * Resolves the clinic's effective operating shifts for a specific date.
 * Hierarchy: active exceptional date override -> clinic_locations weekly schedule -> app_settings workingHours.
 * Never mutates the regular weekly schedule.
 */
export function resolveClinicShiftsForDate(
  location: ClinicLocation | null | undefined,
  workingHours: { weekdays: string; friday: string } | undefined | null,
  exceptions: ScheduleException[] | undefined | null,
  dateStr: string,
): EffectiveDayResolution {
  const exception = findActiveExceptionForDate(exceptions, dateStr, location?.id || null);
  if (exception) {
    const typeLabel = EXCEPTION_TYPE_LABELS_AR[exception.exceptionType] || 'استثناء';
    if (exception.isClosed) {
      return {
        isClosed: true,
        shifts: [],
        source: 'exception',
        exception,
        reason: exception.reason?.trim() || `${typeLabel}: المركز مغلق في هذا اليوم.`,
      };
    }
    const validShifts = (exception.shifts || []).filter((s) => {
      const st = hhmmToMinutes(s.start);
      const en = hhmmToMinutes(s.end);
      return st >= 0 && en > st;
    });
    return {
      isClosed: validShifts.length === 0,
      shifts: validShifts,
      source: 'exception',
      exception,
      reason:
        validShifts.length === 0
          ? exception.reason?.trim() || `${typeLabel}: لا توجد فترات عمل محددة لهذا اليوم.`
          : exception.reason?.trim() || typeLabel,
    };
  }

  if (location) {
    const locShifts = getLocationShiftsForDate(location, dateStr);
    return {
      isClosed: locShifts.length === 0,
      shifts: locShifts,
      source: 'location',
      exception: null,
      reason: locShifts.length === 0 ? 'المركز مغلق في هذا اليوم حسب جدول العمل الأسبوعي.' : undefined,
    };
  }

  if (workingHours) {
    const friday = weekdayOf(dateStr) === 5;
    const hoursText = friday ? workingHours.friday : workingHours.weekdays;
    if (isClosedWorkingHoursText(hoursText)) {
      return {
        isClosed: true,
        shifts: [],
        source: 'settings',
        exception: null,
        reason: 'المركز مغلق في هذا اليوم حسب مواعيد العمل المحددة في الإعدادات.',
      };
    }
    const parsed = parseWorkingHoursText(hoursText);
    if (parsed && parsed.end > parsed.start) {
      return {
        isClosed: false,
        shifts: [{ start: minutesToHhmm(parsed.start), end: minutesToHhmm(parsed.end) }],
        source: 'settings',
        exception: null,
      };
    }
  }

  return {
    isClosed: false,
    shifts: [{ start: '09:00', end: '21:00' }],
    source: 'none',
    exception: null,
  };
}

/**
 * Checks whether a service is bookable on a given date and channel (ignoring hourly slots).
 * Safe default: when fields are undefined (legacy rows), service is treated as fully available.
 */
export function isServiceBookableOnDate(
  service: ServiceAvailabilityConfig | null | undefined,
  dateStr: string | undefined,
  channel: 'public' | 'staff',
): ServiceAvailabilityCheck {
  if (!service) return { available: true };

  const fallbackMsg = (service.unavailableMessage || '').trim();

  if (service.isActive === false) {
    return {
      available: false,
      code: 'SERVICE_DISABLED',
      reason: fallbackMsg || 'هذه الخدمة متوقفة مؤقتاً ولا تستقبل حجوزات جديدة حالياً.',
    };
  }

  if (channel === 'public' && service.isPubliclyBookable === false) {
    return {
      available: false,
      code: 'SERVICE_NOT_PUBLIC',
      reason: fallbackMsg || 'هذه الخدمة غير متاحة للحجز الإلكتروني حالياً، يرجى التواصل مع المركز.',
    };
  }

  if (channel === 'staff' && service.isStaffBookable === false) {
    return {
      available: false,
      code: 'SERVICE_NOT_STAFF_BOOKABLE',
      reason: fallbackMsg || 'هذه الخدمة غير متاحة للحجز عبر الموظفين حالياً.',
    };
  }

  if (dateStr) {
    if (service.availableFrom && dateStr < service.availableFrom) {
      return {
        available: false,
        code: 'SERVICE_OUT_OF_DATE_RANGE',
        reason: fallbackMsg || `تبدأ إتاحة هذه الخدمة اعتباراً من ${service.availableFrom}.`,
      };
    }
    if (service.availableUntil && dateStr > service.availableUntil) {
      return {
        available: false,
        code: 'SERVICE_OUT_OF_DATE_RANGE',
        reason: fallbackMsg || `انتهت فترة إتاحة هذه الخدمة في ${service.availableUntil}.`,
      };
    }

    if (service.useCustomSchedule && service.weeklySchedule) {
      const dow = String(weekdayOf(dateStr)) as WeekdayKey;
      const normalized = normalizeWeeklySchedule(service.weeklySchedule);
      const dayCfg = normalized[dow];
      if (!dayCfg || !dayCfg.enabled || !dayCfg.shifts || dayCfg.shifts.length === 0) {
        return {
          available: false,
          code: 'SERVICE_CLOSED_DAY',
          reason: `هذه الخدمة غير متاحة يوم ${WEEKDAY_LABELS_AR[dow] || ''} حسب جدول مواعيدها.`,
        };
      }
    }
  }

  return { available: true };
}

export function getServiceShiftsForDate(
  service: ServiceAvailabilityConfig | null | undefined,
  dateStr: string,
): LocationShift[] | null {
  if (!service || !service.useCustomSchedule || !service.weeklySchedule) {
    return null; // Inherit clinic schedule
  }
  const dow = String(weekdayOf(dateStr)) as WeekdayKey;
  const normalized = normalizeWeeklySchedule(service.weeklySchedule);
  const dayCfg = normalized[dow];
  if (!dayCfg || !dayCfg.enabled || !dayCfg.shifts?.length) return [];
  return dayCfg.shifts.filter((s) => {
    const st = hhmmToMinutes(s.start);
    const en = hhmmToMinutes(s.end);
    return st >= 0 && en > st;
  });
}

/**
 * Full availability intersection engine:
 * Clinic/Exception Operating Hours ∩ Service Custom Schedule (when enabled).
 */
export function resolveEffectiveShifts(params: {
  location?: ClinicLocation | null;
  workingHours?: { weekdays: string; friday: string } | null;
  exceptions?: ScheduleException[] | null;
  service?: ServiceAvailabilityConfig | null;
  date: string;
  channel: 'public' | 'staff';
}): AvailabilityIntersectionResult {
  const { location, workingHours, exceptions, service, date, channel } = params;

  const clinicResolution = resolveClinicShiftsForDate(location, workingHours, exceptions, date);
  if (clinicResolution.isClosed || clinicResolution.shifts.length === 0) {
    return {
      slots: [],
      isClosed: true,
      code:
        clinicResolution.source === 'exception'
          ? 'CLINIC_EXCEPTION_CLOSED'
          : 'LOCATION_CLOSED_DAY',
      reason: clinicResolution.reason || 'المركز مغلق في هذا اليوم.',
      effectiveShifts: [],
      clinicResolution,
    };
  }

  const svcCheck = isServiceBookableOnDate(service, date, channel);
  if (!svcCheck.available) {
    return {
      slots: [],
      isClosed: true,
      code: svcCheck.code,
      reason: svcCheck.reason,
      effectiveShifts: [],
      clinicResolution,
    };
  }

  const serviceShifts = getServiceShiftsForDate(service, date);
  let effectiveShifts = clinicResolution.shifts;

  if (serviceShifts !== null) {
    effectiveShifts = intersectShiftLists(clinicResolution.shifts, serviceShifts);
    if (effectiveShifts.length === 0) {
      return {
        slots: [],
        isClosed: true,
        code: 'NO_OVERLAPPING_SCHEDULE',
        reason: 'لا يوجد تداخل بين ساعات عمل المركز ومواعيد إتاحة هذه الخدمة في اليوم المختار.',
        effectiveShifts: [],
        clinicResolution,
      };
    }
  }

  const slots = generateSlotsForShifts(effectiveShifts, 15);
  return {
    slots,
    isClosed: slots.length === 0,
    code: slots.length === 0 ? 'OUTSIDE_WORKING_HOURS' : undefined,
    reason: slots.length === 0 ? 'لا توجد فترات حجز متاحة في هذا اليوم.' : undefined,
    effectiveShifts,
    clinicResolution,
  };
}

export function isSlotWithinShifts(slot: string, shifts: LocationShift[]): boolean {
  const slotMin = parseFlexibleTimeToMinutes(slot);
  if (slotMin < 0) return false;
  return shifts.some((s) => {
    const start = hhmmToMinutes(s.start);
    const end = hhmmToMinutes(s.end);
    return start >= 0 && end > start && slotMin >= start && slotMin < end;
  });
}

// ---------------------------------------------------------------------------
// Row mappers & Supabase CRUD for public.clinic_schedule_exceptions
// ---------------------------------------------------------------------------
export function rowToScheduleException(row: any): ScheduleException {
  const rawShifts = Array.isArray(row?.shifts) ? row.shifts : [];
  const shifts: LocationShift[] = rawShifts
    .map((s: any) => ({ start: String(s?.start || '').trim(), end: String(s?.end || '').trim() }))
    .filter((s: LocationShift) => s.start && s.end);

  return {
    id: String(row.id),
    locationId: row.location_id ? String(row.location_id) : null,
    exceptionDate: String(row.exception_date),
    exceptionType: (row.exception_type || 'temporary_closure') as ScheduleExceptionType,
    isClosed: row.is_closed !== false,
    shifts,
    reason: row.reason ? String(row.reason) : '',
    isActive: row.is_active !== false,
    createdBy: row.created_by ? String(row.created_by) : null,
    updatedBy: row.updated_by ? String(row.updated_by) : null,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

export function scheduleExceptionToRow(
  input: ScheduleExceptionInput,
  actorUserId?: string | null,
) {
  return {
    location_id: input.locationId || null,
    exception_date: input.exceptionDate.trim(),
    exception_type: input.exceptionType,
    is_closed: Boolean(input.isClosed),
    shifts: (input.isClosed ? [] : input.shifts) as unknown as Json,
    reason: input.reason?.trim() || null,
    is_active: input.isActive !== false,
    updated_by: actorUserId || null,
    updated_at: new Date().toISOString(),
  };
}

const emitExceptionsChanged = () => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SCHEDULE_EXCEPTIONS_CHANGED_EVENT));
  }
};

export async function listScheduleExceptions(): Promise<ScheduleException[]> {
  const { data, error } = await (supabase as any)
    .from('clinic_schedule_exceptions')
    .select('*')
    .order('exception_date', { ascending: true });
  if (error || !Array.isArray(data)) return [];
  return data.map(rowToScheduleException);
}

export async function createScheduleException(
  input: ScheduleExceptionInput,
  actorUserId?: string | null,
): Promise<ScheduleException> {
  const validation = validateScheduleException(input);
  if (!validation.ok) {
    throw new Error(validation.message || 'بيانات الاستثناء غير صالحة');
  }
  const row = {
    ...scheduleExceptionToRow(input, actorUserId),
    created_by: actorUserId || null,
  };
  const { data, error } = await (supabase as any)
    .from('clinic_schedule_exceptions')
    .insert(row)
    .select('*')
    .single();
  if (error) {
    throw new Error(error.message || 'تعذر حفظ الاستثناء في قاعدة البيانات');
  }
  emitExceptionsChanged();
  return rowToScheduleException(data);
}

export async function updateScheduleException(
  id: string,
  input: ScheduleExceptionInput,
  actorUserId?: string | null,
): Promise<ScheduleException> {
  const validation = validateScheduleException(input);
  if (!validation.ok) {
    throw new Error(validation.message || 'بيانات الاستثناء غير صالحة');
  }
  const row = scheduleExceptionToRow(input, actorUserId);
  const { data, error } = await (supabase as any)
    .from('clinic_schedule_exceptions')
    .update(row)
    .eq('id', id)
    .select('*')
    .single();
  if (error) {
    throw new Error(error.message || 'تعذر تحديث الاستثناء');
  }
  emitExceptionsChanged();
  return rowToScheduleException(data);
}

export async function toggleScheduleExceptionActive(
  id: string,
  isActive: boolean,
  actorUserId?: string | null,
): Promise<ScheduleException> {
  const { data, error } = await (supabase as any)
    .from('clinic_schedule_exceptions')
    .update({
      is_active: isActive,
      updated_by: actorUserId || null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select('*')
    .single();
  if (error) {
    throw new Error(error.message || 'تعذر تحديث حالة الاستثناء');
  }
  emitExceptionsChanged();
  return rowToScheduleException(data);
}

export async function deleteScheduleException(id: string): Promise<void> {
  const { error } = await (supabase as any)
    .from('clinic_schedule_exceptions')
    .delete()
    .eq('id', id);
  if (error) {
    throw new Error(error.message || 'تعذر حذف الاستثناء');
  }
  emitExceptionsChanged();
}

export function serviceAvailabilityToDbPatch(config: ServiceAvailabilityConfig) {
  return {
    is_active: config.isActive !== false,
    is_publicly_bookable: config.isPubliclyBookable !== false,
    is_staff_bookable: config.isStaffBookable !== false,
    available_from: config.availableFrom?.trim() || null,
    available_until: config.availableUntil?.trim() || null,
    use_custom_schedule: Boolean(config.useCustomSchedule),
    weekly_schedule: (config.useCustomSchedule && config.weeklySchedule
      ? config.weeklySchedule
      : {}) as unknown as Json,
    unavailable_message: config.unavailableMessage?.trim() || null,
  };
}
