import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  intersectShiftLists,
  isServiceBookableOnDate,
  resolveClinicShiftsForDate,
  resolveEffectiveShifts,
  validateScheduleException,
  validateServiceAvailability,
  validateShiftsNoOverlapNoDuplicate,
  validateStrictWeeklySchedule,
  type ScheduleException,
} from '../barada/scheduleAvailability';
import {
  createDefaultWeeklySchedule,
  type ClinicLocation,
  type WeeklySchedule,
} from '../barada/clinicLocations';
import { validateBookingRules } from '../barada/bookingValidation';

const makeClinicLocation = (override?: Partial<WeeklySchedule>): ClinicLocation => {
  const schedule = createDefaultWeeklySchedule();
  // Saturday (6) through Thursday (4): 09:00-13:00 & 17:00-21:00; Friday (5): closed
  for (const key of ['6', '0', '1', '2', '3', '4'] as const) {
    schedule[key] = {
      enabled: true,
      shifts: [
        { start: '09:00', end: '13:00' },
        { start: '17:00', end: '21:00' },
      ],
    };
  }
  schedule['5'] = { enabled: false, shifts: [] };
  if (override) {
    Object.assign(schedule, override);
  }
  return {
    id: 'loc-main-1',
    name: 'المركز الرئيسي',
    governorate: 'القاهرة',
    city: 'مدينة نصر',
    address: 'شارع النصر',
    isActive: true,
    isMain: true,
    displayOrder: 1,
    weeklySchedule: schedule,
  };
};

// 2026-12-26 is Saturday (6), 2026-12-25 is Friday (5), 2026-12-27 is Sunday (0)
const SAT = '2026-12-26';
const SUN = '2026-12-27';
const FRI = '2026-12-25';

const baseDoctor = {
  id: 1,
  name: 'د. أحمد محمد',
  fee: 300,
  maxPatients: 20,
  patientsPerHour: 4,
  availableDates: [FRI, SAT, SUN],
  followUpExamCount: 2,
  followUpSurgeryCount: 2,
};

const baseBookingInput = {
  patientName: 'محمد أحمد علي حسن',
  phone: '01012345678',
  age: 35,
  governorate: 'القاهرة',
  center: 'مدينة نصر',
  doctor: baseDoctor,
  service: 'كشف عيون شامل',
  date: SAT,
  time: '09:00 ص',
  bookingType: 'cash' as const,
  bookings: [],
  workingHours: { weekdays: '09:00 ص - 09:00 م', friday: 'مغلق' },
  todayStr: '2026-12-20',
  allowSameDay: false,
};

describe('Service Availability & Working Hours Management', () => {
  describe('A. Shift & Weekly Schedule Validation', () => {
    it('accepts valid non-overlapping multi-shift days', () => {
      const res = validateShiftsNoOverlapNoDuplicate([
        { start: '09:00', end: '13:00' },
        { start: '17:00', end: '21:00' },
      ]);
      expect(res.ok).toBe(true);
    });

    it('rejects end time before or equal to start time', () => {
      expect(validateShiftsNoOverlapNoDuplicate([{ start: '14:00', end: '12:00' }]).ok).toBe(false);
      expect(validateShiftsNoOverlapNoDuplicate([{ start: '12:00', end: '12:00' }]).ok).toBe(false);
    });

    it('rejects overlapping shifts', () => {
      const res = validateShiftsNoOverlapNoDuplicate([
        { start: '09:00', end: '14:00' },
        { start: '13:00', end: '18:00' },
      ]);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('OVERLAPPING_SHIFTS');
    });

    it('rejects duplicate shifts', () => {
      const res = validateShiftsNoOverlapNoDuplicate([
        { start: '09:00', end: '13:00' },
        { start: '09:00', end: '13:00' },
      ]);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('DUPLICATE_SHIFT');
    });

    it('requires at least one enabled working day in weekly schedule', () => {
      const empty = createDefaultWeeklySchedule();
      for (const k of ['0', '1', '2', '3', '4', '5', '6'] as const) {
        empty[k] = { enabled: false, shifts: [] };
      }
      const res = validateStrictWeeklySchedule(empty, true);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('NO_OPEN_DAYS');
    });
  });

  describe('B. Exceptional Working Hours & Temporary Closures', () => {
    it('closes clinic on an active holiday/closure without altering regular schedule', () => {
      const loc = makeClinicLocation();
      const exc: ScheduleException = {
        id: 'exc-1',
        locationId: loc.id,
        exceptionDate: SAT,
        exceptionType: 'temporary_closure',
        isClosed: true,
        shifts: [],
        reason: 'صيانة أجهزة طبية',
        isActive: true,
      };
      const resolution = resolveClinicShiftsForDate(loc, null, [exc], SAT);
      expect(resolution.isClosed).toBe(true);
      expect(resolution.source).toBe('exception');
      expect(resolution.reason).toBe('صيانة أجهزة طبية');

      // Regular schedule remains completely untouched for next day / when exception is inactive
      const nextDay = resolveClinicShiftsForDate(loc, null, [exc], SUN);
      expect(nextDay.isClosed).toBe(false);
      expect(nextDay.source).toBe('location');
      expect(loc.weeklySchedule['6'].enabled).toBe(true);
    });

    it('allows opening a normally closed day (Friday) via special working day exception', () => {
      const loc = makeClinicLocation();
      const specialFri: ScheduleException = {
        id: 'exc-fri',
        locationId: loc.id,
        exceptionDate: FRI,
        exceptionType: 'special_working_day',
        isClosed: false,
        shifts: [{ start: '14:00', end: '18:00' }],
        reason: 'يوم عمل استثنائي',
        isActive: true,
      };
      const res = resolveClinicShiftsForDate(loc, null, [specialFri], FRI);
      expect(res.isClosed).toBe(false);
      expect(res.source).toBe('exception');
      expect(res.shifts).toEqual([{ start: '14:00', end: '18:00' }]);
    });

    it('validates exceptional date shift inputs', () => {
      expect(
        validateScheduleException({
          exceptionDate: SAT,
          exceptionType: 'extended_hours',
          isClosed: false,
          shifts: [
            { start: '09:00', end: '15:00' },
            { start: '14:00', end: '20:00' },
          ],
        }).ok,
      ).toBe(false);
    });
  });

  describe('C. Service Availability & Custom Schedule Inheritance', () => {
    it('inherits clinic schedule cleanly when custom schedule is unset (backward compatible)', () => {
      const loc = makeClinicLocation();
      const res = resolveEffectiveShifts({
        location: loc,
        service: { isActive: true, useCustomSchedule: false },
        date: SAT,
        channel: 'public',
      });
      expect(res.isClosed).toBe(false);
      expect(res.effectiveShifts).toEqual([
        { start: '09:00', end: '13:00' },
        { start: '17:00', end: '21:00' },
      ]);
    });

    it('blocks disabled and non-public services for website while allowing staff-only service for staff', () => {
      expect(isServiceBookableOnDate({ isActive: false }, SAT, 'public').available).toBe(false);
      expect(isServiceBookableOnDate({ isActive: false }, SAT, 'staff').available).toBe(false);

      expect(
        isServiceBookableOnDate(
          { isActive: true, isPubliclyBookable: false, isStaffBookable: true },
          SAT,
          'public',
        ).available,
      ).toBe(false);
      expect(
        isServiceBookableOnDate(
          { isActive: true, isPubliclyBookable: false, isStaffBookable: true },
          SAT,
          'staff',
        ).available,
      ).toBe(true);
    });

    it('enforces optional availableFrom/availableUntil date bounds', () => {
      const svc = {
        isActive: true,
        availableFrom: '2026-12-27',
        availableUntil: '2026-12-31',
      };
      expect(isServiceBookableOnDate(svc, '2026-12-26', 'public').available).toBe(false);
      expect(isServiceBookableOnDate(svc, '2026-12-27', 'public').available).toBe(true);
      expect(isServiceBookableOnDate(svc, '2027-01-01', 'public').available).toBe(false);
      expect(
        validateServiceAvailability({
          availableFrom: '2026-12-31',
          availableUntil: '2026-12-20',
        }).ok,
      ).toBe(false);
    });

    it('intersects clinic operating shifts with service custom schedule accurately', () => {
      const intersection = intersectShiftLists(
        [
          { start: '09:00', end: '13:00' },
          { start: '17:00', end: '21:00' },
        ],
        [{ start: '11:00', end: '19:00' }],
      );
      expect(intersection).toEqual([
        { start: '11:00', end: '13:00' },
        { start: '17:00', end: '19:00' },
      ]);

      const loc = makeClinicLocation();
      const customSchedule = createDefaultWeeklySchedule();
      customSchedule['6'] = { enabled: true, shifts: [{ start: '11:00', end: '19:00' }] };
      const res = resolveEffectiveShifts({
        location: loc,
        service: { isActive: true, useCustomSchedule: true, weeklySchedule: customSchedule },
        date: SAT,
        channel: 'public',
      });
      expect(res.isClosed).toBe(false);
      expect(res.effectiveShifts).toEqual([
        { start: '11:00', end: '13:00' },
        { start: '17:00', end: '19:00' },
      ]);
      expect(res.slots).toContain('11:00 ص');
      expect(res.slots).not.toContain('09:00 ص');
      expect(res.slots).not.toContain('02:00 م');
    });
  });

  describe('D. Booking Validation Integration', () => {
    it('rejects booking on an exceptional closure date', () => {
      const loc = makeClinicLocation();
      const res = validateBookingRules({
        ...baseBookingInput,
        location: loc,
        scheduleExceptions: [
          {
            locationId: loc.id,
            exceptionDate: SAT,
            isClosed: true,
            shifts: [],
            reason: 'إغلاق طارئ',
            isActive: true,
          },
        ],
      });
      expect(res.ok).toBe(false);
      expect(res.code).toBe('CLINIC_EXCEPTION_CLOSED');
    });

    it('rejects public booking of staff-only or out-of-hours custom service', () => {
      const loc = makeClinicLocation();
      const staffOnlyRes = validateBookingRules({
        ...baseBookingInput,
        location: loc,
        bookingChannel: 'public',
        serviceConfig: {
          title: 'كشف عيون شامل',
          price: 350,
          isActive: true,
          isPubliclyBookable: false,
          isStaffBookable: true,
        },
      });
      expect(staffOnlyRes.ok).toBe(false);
      expect(staffOnlyRes.code).toBe('SERVICE_NOT_PUBLIC');

      const staffAllowedRes = validateBookingRules({
        ...baseBookingInput,
        location: loc,
        bookingChannel: 'staff',
        serviceConfig: {
          title: 'كشف عيون شامل',
          price: 350,
          isActive: true,
          isPubliclyBookable: false,
          isStaffBookable: true,
        },
      });
      expect(staffAllowedRes.ok).toBe(true);
    });
  });

  describe('E. Additive Migration 0058 Safety & Security Checks', () => {
    it('contains zero destructive statements, enables RLS, and installs booking trigger', () => {
      const sql = readFileSync(
        resolve(process.cwd(), 'drizzle/migrations/0058_service_availability_and_schedule_exceptions.sql'),
        'utf-8',
      );
      expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
      expect(sql).not.toMatch(/\bTRUNCATE\b/i);
      expect(sql).toMatch(/ALTER TABLE public\.clinic_schedule_exceptions ENABLE ROW LEVEL SECURITY/i);
      expect(sql).toMatch(/has_manage_settings_permission/i);
      expect(sql).toMatch(/trg_validate_booking_service_and_exceptions/i);
      expect(sql).toMatch(/services_available_date_range_check/i);
    });
  });
});
