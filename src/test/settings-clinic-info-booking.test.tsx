import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  isClosedWorkingHoursText,
  validateBookingRules,
  workingHoursToWeeklySchedule,
} from '@/barada/bookingValidation';
import { createDefaultWeeklySchedule, type ClinicLocation } from '@/barada/clinicLocations';
import { LocationsSettingsPanel } from '@/barada/LocationsSettingsPanel';
import { StaffBookingModal } from '@/barada/StaffBookingModal';

describe('Settings Clinic Address & Working Hours Linked to Booking', () => {
  it('recognizes closed working hours text accurately', () => {
    expect(isClosedWorkingHoursText('مغلق')).toBe(true);
    expect(isClosedWorkingHoursText('إجازة')).toBe(true);
    expect(isClosedWorkingHoursText('Closed')).toBe(true);
    expect(isClosedWorkingHoursText('9:00 صباحاً - 9:00 مساءً')).toBe(false);
    expect(isClosedWorkingHoursText('')).toBe(false);
  });

  it('converts settings workingHours into a valid WeeklySchedule and marks closed days', () => {
    const { schedule, updated } = workingHoursToWeeklySchedule(
      { weekdays: '10:00 صباحاً - 10:00 مساءً', friday: 'مغلق' },
      createDefaultWeeklySchedule(),
    );
    expect(updated).toBe(true);
    for (const k of ['6', '0', '1', '2', '3', '4'] as const) {
      expect(schedule[k].enabled).toBe(true);
      expect(schedule[k].shifts).toEqual([{ start: '10:00', end: '22:00' }]);
    }
    expect(schedule['5'].enabled).toBe(false);
    expect(schedule['5'].shifts).toEqual([]);
  });

  it('keeps existing schedule intact when workingHours text cannot be parsed', () => {
    const existing = createDefaultWeeklySchedule();
    const { schedule, updated } = workingHoursToWeeklySchedule(
      { weekdays: 'حسب الموعد', friday: 'اتصل بنا' },
      existing,
    );
    expect(updated).toBe(false);
    expect(schedule).toEqual(existing);
  });

  it('blocks booking validation on a closed Friday when no clinic_locations record exists', () => {
    const res = validateBookingRules({
      patientName: 'أحمد محمد علي محمود',
      phone: '01012345678',
      age: 35,
      governorate: 'الأقصر',
      center: 'الأقصر',
      doctor: {
        id: 1,
        name: 'د. أحمد برادة',
        fee: 300,
        maxPatients: 20,
        patientsPerHour: 4,
        availableDates: ['2027-01-01'], // Friday
      },
      service: 'كشف عيون شامل',
      date: '2027-01-01',
      time: '05:00 م',
      bookingType: 'cash',
      bookings: [],
      workingHours: { weekdays: '9:00 صباحاً - 9:00 مساءً', friday: 'مغلق' },
      todayStr: '2026-12-29',
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('LOCATION_CLOSED_DAY');
  });

  it('displays clinic address and working hours from Settings inside StaffBookingModal', () => {
    render(
      <StaffBookingModal
        isOpen={true}
        onClose={vi.fn()}
        doctors={[{ id: 1, name: 'د. أحمد', fee: 300, maxPatients: 20, patientsPerHour: 4, availableDates: ['2027-01-02'] }]}
        services={[{ title: 'كشف عيون شامل', price: 200 }]}
        bookings={[]}
        contractingList={[]}
        staffMembers={[]}
        locations={[]}
        workingHours={{ weekdays: '10:00 صباحاً - 8:00 مساءً', friday: 'مغلق' }}
        clinicAddress="الأقصر، شارع خالد بن الوليد - الدور الثالث"
        currentUser={{ role: 'admin', permissions: [] } as any}
        actor={{ userId: 'u1', name: 'المدير' }}
        inputClass="input"
        onSubmitBooking={vi.fn()}
      />,
    );

    expect(screen.getByText('الأقصر، شارع خالد بن الوليد - الدور الثالث')).toBeTruthy();
    expect(screen.getByText(/السبت - الخميس: 10:00 صباحاً - 8:00 مساءً/)).toBeTruthy();
    expect(screen.getByText(/الجمعة: مغلق/)).toBeTruthy();
  });

  it('allows opening a fresh form to add a new center address and working hours when one exists', () => {
    const existingLocation: ClinicLocation = {
      id: 'loc-1',
      name: 'المركز الرئيسي',
      branchCode: 'MAIN',
      isMain: true,
      displayOrder: 1,
      governorate: 'الأقصر',
      city: 'الأقصر',
      address: 'شارع التلفزيون',
      phone: '01000000000',
      whatsappNumber: '',
      email: '',
      mapLocationUrl: '',
      branchSettings: {},
      isActive: true,
      weeklySchedule: createDefaultWeeklySchedule(),
      notes: '',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    render(
      <LocationsSettingsPanel
        locations={[existingLocation]}
        currentUser={{ role: 'admin', permissions: [] } as any}
        actor={{ userId: 'u1', name: 'المدير' }}
        inputClass="input"
        cardClass="card"
        onLocationsChanged={vi.fn()}
        onLocationSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /إضافة مكان عمل ومواعيد جديدة/ }));
    expect(screen.getByText('إضافة عنوان ومواعيد مركز جديدة')).toBeTruthy();
  });

  it('shows the live ClinicLocation address and schedule rows inside StaffBookingModal', () => {
    const liveLocation: ClinicLocation = {
      id: 'loc-live',
      name: 'مركز برادة',
      branchCode: 'MAIN',
      isMain: true,
      displayOrder: 1,
      governorate: 'الأقصر',
      city: 'الأقصر',
      address: 'شارع كورنيش النيل - برج النور',
      phone: '01000000000',
      whatsappNumber: '',
      email: '',
      mapLocationUrl: '',
      branchSettings: {},
      isActive: true,
      weeklySchedule: {
        '6': { enabled: true, shifts: [{ start: '11:00', end: '19:00' }] },
        '0': { enabled: true, shifts: [{ start: '11:00', end: '19:00' }] },
        '1': { enabled: true, shifts: [{ start: '11:00', end: '19:00' }] },
        '2': { enabled: true, shifts: [{ start: '11:00', end: '19:00' }] },
        '3': { enabled: true, shifts: [{ start: '11:00', end: '19:00' }] },
        '4': { enabled: true, shifts: [{ start: '11:00', end: '19:00' }] },
        '5': { enabled: false, shifts: [] },
      },
      notes: '',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    render(
      <StaffBookingModal
        isOpen={true}
        onClose={vi.fn()}
        doctors={[{ id: 1, name: 'د. أحمد', fee: 300, maxPatients: 20, patientsPerHour: 4, availableDates: ['2027-01-02'] }]}
        services={[{ title: 'كشف عيون شامل', price: 200 }]}
        bookings={[]}
        contractingList={[]}
        staffMembers={[]}
        locations={[liveLocation]}
        workingHours={{ weekdays: 'ساعات قديمة', friday: 'ساعات قديمة' }}
        clinicAddress="عنوان قديم"
        currentUser={{ role: 'admin', permissions: [] } as any}
        actor={{ userId: 'u1', name: 'المدير' }}
        inputClass="input"
        onSubmitBooking={vi.fn()}
      />,
    );

    expect(screen.getByText(/شارع كورنيش النيل - برج النور/)).toBeTruthy();
    expect(screen.getByText(/الإجازة: الجمعة/)).toBeTruthy();
    expect(screen.queryByText(/ساعات قديمة/)).toBeNull();
  });

  it('lets staff switch between multiple workplaces inside StaffBookingModal and updates address & hours', () => {
    const locA: ClinicLocation = {
      id: 'loc-a',
      name: 'العيادة الرئيسية',
      branchCode: 'MAIN',
      isMain: true,
      displayOrder: 1,
      governorate: 'الأقصر',
      city: 'الأقصر',
      address: 'شارع التلفزيون',
      phone: '01000000001',
      whatsappNumber: '',
      email: '',
      mapLocationUrl: '',
      branchSettings: {},
      isActive: true,
      weeklySchedule: {
        '6': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] },
        '0': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] },
        '1': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] },
        '2': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] },
        '3': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] },
        '4': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] },
        '5': { enabled: false, shifts: [] },
      },
      notes: '',
    };
    const locB: ClinicLocation = {
      ...locA,
      id: 'loc-b',
      name: 'عيادة المساء',
      branchCode: 'EVE',
      isMain: false,
      displayOrder: 2,
      address: 'شارع خالد بن الوليد',
      weeklySchedule: {
        '6': { enabled: true, shifts: [{ start: '18:00', end: '22:00' }] },
        '0': { enabled: true, shifts: [{ start: '18:00', end: '22:00' }] },
        '1': { enabled: true, shifts: [{ start: '18:00', end: '22:00' }] },
        '2': { enabled: true, shifts: [{ start: '18:00', end: '22:00' }] },
        '3': { enabled: true, shifts: [{ start: '18:00', end: '22:00' }] },
        '4': { enabled: true, shifts: [{ start: '18:00', end: '22:00' }] },
        '5': { enabled: true, shifts: [{ start: '18:00', end: '22:00' }] },
      },
    };

    render(
      <StaffBookingModal
        isOpen={true}
        onClose={vi.fn()}
        doctors={[{ id: 1, name: 'د. أحمد', fee: 300, maxPatients: 20, patientsPerHour: 4, availableDates: ['2027-01-02'] }]}
        services={[{ title: 'كشف عيون شامل', price: 200 }]}
        bookings={[]}
        contractingList={[]}
        staffMembers={[]}
        locations={[locA, locB]}
        workingHours={{ weekdays: '09:00 صباحاً - 03:00 مساءً', friday: 'مغلق' }}
        clinicAddress="شارع التلفزيون"
        currentUser={{ role: 'admin', permissions: [] } as any}
        actor={{ userId: 'u1', name: 'المدير' }}
        inputClass="input"
        onSubmitBooking={vi.fn()}
      />,
    );

    const locSelect = screen.getByDisplayValue(/العيادة الرئيسية/);
    expect(screen.getAllByText(/شارع التلفزيون/).length).toBeGreaterThan(0);

    fireEvent.change(locSelect, { target: { value: 'loc-b' } });
    expect(screen.getAllByText(/شارع خالد بن الوليد/).length).toBeGreaterThan(0);
    expect(screen.getByText(/السبت - الجمعة/)).toBeTruthy();
  });

  it('strictly filters offered exam dates by the selected workplace working days and reconciles on switch', () => {
    const locSatTue: ClinicLocation = {
      id: 'loc-sat-tue',
      name: 'فرع السبت للثلاثاء',
      branchCode: 'A',
      isMain: true,
      displayOrder: 1,
      governorate: 'الأقصر',
      city: 'الأقصر',
      address: 'شارع التلفزيون',
      phone: '01000000001',
      whatsappNumber: '',
      email: '',
      mapLocationUrl: '',
      branchSettings: {},
      isActive: true,
      weeklySchedule: {
        '6': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] }, // Saturday
        '0': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] }, // Sunday
        '1': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] }, // Monday
        '2': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] }, // Tuesday
        '3': { enabled: false, shifts: [] }, // Wednesday closed
        '4': { enabled: false, shifts: [] }, // Thursday closed
        '5': { enabled: false, shifts: [] }, // Friday closed
      },
      notes: '',
    };
    const locWedThu: ClinicLocation = {
      ...locSatTue,
      id: 'loc-wed-thu',
      name: 'فرع الأربعاء والخميس',
      branchCode: 'B',
      isMain: false,
      displayOrder: 2,
      address: 'شارع خالد بن الوليد',
      weeklySchedule: {
        '6': { enabled: false, shifts: [] },
        '0': { enabled: false, shifts: [] },
        '1': { enabled: false, shifts: [] },
        '2': { enabled: false, shifts: [] },
        '3': { enabled: true, shifts: [{ start: '14:00', end: '20:00' }] }, // Wednesday
        '4': { enabled: true, shifts: [{ start: '14:00', end: '20:00' }] }, // Thursday
        '5': { enabled: false, shifts: [] },
      },
    };
    // 2027-01-02 = Saturday, 2027-01-05 = Tuesday, 2027-01-06 = Wednesday, 2027-01-07 = Thursday
    const doctorDates = ['2027-01-02', '2027-01-05', '2027-01-06', '2027-01-07'];

    render(
      <StaffBookingModal
        isOpen={true}
        onClose={vi.fn()}
        doctors={[{ id: 1, name: 'د. أحمد', fee: 300, maxPatients: 20, patientsPerHour: 4, availableDates: doctorDates }]}
        services={[{ title: 'كشف عيون شامل', price: 200 }]}
        bookings={[]}
        contractingList={[]}
        staffMembers={[]}
        locations={[locSatTue, locWedThu]}
        workingHours={{ weekdays: '09:00 صباحاً - 03:00 مساءً', friday: 'مغلق' }}
        clinicAddress="شارع التلفزيون"
        currentUser={{ role: 'admin', permissions: [] } as any}
        actor={{ userId: 'u1', name: 'المدير' }}
        inputClass="input"
        onSubmitBooking={vi.fn()}
      />,
    );

    // Initially Workplace A (Sat-Tue): only Sat & Tue shown, Wed & Thu hidden
    expect(screen.getByRole('option', { name: /2027-01-02/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /2027-01-05/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /2027-01-06/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /2027-01-07/ })).toBeNull();

    const dateSelect = screen.getByDisplayValue(/2027-01-02/) as HTMLSelectElement;
    expect(dateSelect.value).toBe('2027-01-02');

    // Switch to Workplace B (Wed-Thu): only Wed & Thu shown, date reconciles automatically to 2027-01-06
    const locSelect = screen.getByDisplayValue(/فرع السبت للثلاثاء/);
    fireEvent.change(locSelect, { target: { value: 'loc-wed-thu' } });

    expect(screen.queryByRole('option', { name: /2027-01-02/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /2027-01-05/ })).toBeNull();
    expect(screen.getByRole('option', { name: /2027-01-06/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /2027-01-07/ })).toBeTruthy();
    expect((screen.getByDisplayValue(/2027-01-06/) as HTMLSelectElement).value).toBe('2027-01-06');
  });

  it('clears the selected date and disables date selection when a workplace has zero overlapping open days', () => {
    const locSatOnly: ClinicLocation = {
      id: 'loc-sat',
      name: 'فرع السبت',
      branchCode: 'SAT',
      isMain: true,
      displayOrder: 1,
      governorate: 'الأقصر',
      city: 'الأقصر',
      address: 'شارع التلفزيون',
      phone: '01000000001',
      whatsappNumber: '',
      email: '',
      mapLocationUrl: '',
      branchSettings: {},
      isActive: true,
      weeklySchedule: {
        '6': { enabled: true, shifts: [{ start: '09:00', end: '15:00' }] },
        '0': { enabled: false, shifts: [] },
        '1': { enabled: false, shifts: [] },
        '2': { enabled: false, shifts: [] },
        '3': { enabled: false, shifts: [] },
        '4': { enabled: false, shifts: [] },
        '5': { enabled: false, shifts: [] },
      },
      notes: '',
    };
    const locFriOnly: ClinicLocation = {
      ...locSatOnly,
      id: 'loc-fri',
      name: 'فرع الجمعة',
      branchCode: 'FRI',
      isMain: false,
      displayOrder: 2,
      weeklySchedule: {
        '6': { enabled: false, shifts: [] },
        '0': { enabled: false, shifts: [] },
        '1': { enabled: false, shifts: [] },
        '2': { enabled: false, shifts: [] },
        '3': { enabled: false, shifts: [] },
        '4': { enabled: false, shifts: [] },
        '5': { enabled: true, shifts: [{ start: '14:00', end: '20:00' }] },
      },
    };

    render(
      <StaffBookingModal
        isOpen={true}
        onClose={vi.fn()}
        doctors={[{ id: 1, name: 'د. أحمد', fee: 300, maxPatients: 20, patientsPerHour: 4, availableDates: ['2027-01-02'] }]} // Saturday only
        services={[{ title: 'كشف عيون شامل', price: 200 }]}
        bookings={[]}
        contractingList={[]}
        staffMembers={[]}
        locations={[locSatOnly, locFriOnly]}
        workingHours={{ weekdays: '09:00 صباحاً - 03:00 مساءً', friday: 'مغلق' }}
        clinicAddress="شارع التلفزيون"
        currentUser={{ role: 'admin', permissions: [] } as any}
        actor={{ userId: 'u1', name: 'المدير' }}
        inputClass="input"
        onSubmitBooking={vi.fn()}
      />,
    );

    expect(screen.getByRole('option', { name: /2027-01-02/ })).toBeTruthy();

    fireEvent.change(screen.getByDisplayValue(/فرع السبت/), { target: { value: 'loc-fri' } });

    expect(screen.queryByRole('option', { name: /2027-01-02/ })).toBeNull();
    const emptyNotice = screen.getByRole('option', { name: /لا توجد أيام عمل متاحة للطبيب في هذا المكان/ });
    expect(emptyNotice).toBeTruthy();
    expect((emptyNotice.closest('select') as HTMLSelectElement).disabled).toBe(true);
  });

  it('hides a closed exception date only for the affected workplace', () => {
    const locA: ClinicLocation = {
      id: 'loc-a',
      name: 'الفرع الأول',
      branchCode: 'A',
      isMain: true,
      displayOrder: 1,
      governorate: 'الأقصر',
      city: 'الأقصر',
      address: 'شارع التلفزيون',
      phone: '01000000001',
      whatsappNumber: '',
      email: '',
      mapLocationUrl: '',
      branchSettings: {},
      isActive: true,
      weeklySchedule: createDefaultWeeklySchedule(),
      notes: '',
    };
    const locB: ClinicLocation = {
      ...locA,
      id: 'loc-b',
      name: 'الفرع الثاني',
      branchCode: 'B',
      isMain: false,
      displayOrder: 2,
      address: 'شارع المدينة المنورة',
    };

    render(
      <StaffBookingModal
        isOpen={true}
        onClose={vi.fn()}
        doctors={[{ id: 1, name: 'د. أحمد', fee: 300, maxPatients: 20, patientsPerHour: 4, availableDates: ['2027-01-02', '2027-01-03'] }]}
        services={[{ title: 'كشف عيون شامل', price: 200 }]}
        bookings={[]}
        contractingList={[]}
        staffMembers={[]}
        locations={[locA, locB]}
        scheduleExceptions={[
          {
            id: 'exc-1',
            locationId: 'loc-a',
            exceptionDate: '2027-01-02',
            exceptionType: 'temporary_closure',
            isClosed: true,
            shifts: [],
            reason: 'إجازة صيانة الفرع الأول',
            isActive: true,
          },
        ]}
        workingHours={{ weekdays: '09:00 صباحاً - 09:00 مساءً', friday: 'مغلق' }}
        clinicAddress="شارع التلفزيون"
        currentUser={{ role: 'admin', permissions: [] } as any}
        actor={{ userId: 'u1', name: 'المدير' }}
        inputClass="input"
        onSubmitBooking={vi.fn()}
      />,
    );

    // Workplace A has 2027-01-02 closed by exception -> hidden, 2027-01-03 shown
    expect(screen.queryByRole('option', { name: /2027-01-02/ })).toBeNull();
    expect(screen.getByRole('option', { name: /2027-01-03/ })).toBeTruthy();

    // Switching to Workplace B -> 2027-01-02 is open again!
    fireEvent.change(screen.getByDisplayValue(/الفرع الأول/), { target: { value: 'loc-b' } });
    expect(screen.getByRole('option', { name: /2027-01-02/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /2027-01-03/ })).toBeTruthy();
  });

  it('hides today from offered dates once all working hours for today have ended in Cairo time', () => {
    vi.useFakeTimers();
    try {
      // 2026-12-30 16:30 UTC = 18:30 Cairo (UTC+2) -> shift 09:00-17:00 has already ended
      vi.setSystemTime(new Date('2026-12-30T16:30:00Z'));

      const locEnded: ClinicLocation = {
        id: 'loc-ended',
        name: 'فرع الصباح',
        branchCode: 'AM',
        isMain: true,
        displayOrder: 1,
        governorate: 'الأقصر',
        city: 'الأقصر',
        address: 'شارع التلفزيون',
        phone: '01000000001',
        whatsappNumber: '',
        email: '',
        mapLocationUrl: '',
        branchSettings: {},
        isActive: true,
        weeklySchedule: {
          '6': { enabled: true, shifts: [{ start: '09:00', end: '17:00' }] },
          '0': { enabled: true, shifts: [{ start: '09:00', end: '17:00' }] },
          '1': { enabled: true, shifts: [{ start: '09:00', end: '17:00' }] },
          '2': { enabled: true, shifts: [{ start: '09:00', end: '17:00' }] },
          '3': { enabled: true, shifts: [{ start: '09:00', end: '17:00' }] },
          '4': { enabled: true, shifts: [{ start: '09:00', end: '17:00' }] },
          '5': { enabled: false, shifts: [] },
        },
        notes: '',
      };

      render(
        <StaffBookingModal
          isOpen={true}
          onClose={vi.fn()}
          doctors={[
            {
              id: 1,
              name: 'د. أحمد',
              fee: 300,
              maxPatients: 20,
              patientsPerHour: 4,
              availableDates: ['2026-12-29', '2026-12-30', '2026-12-31'],
            },
          ]}
          services={[{ title: 'كشف عيون شامل', price: 200 }]}
          bookings={[]}
          contractingList={[]}
          staffMembers={[]}
          locations={[locEnded]}
          workingHours={{ weekdays: '09:00 صباحاً - 05:00 مساءً', friday: 'مغلق' }}
          clinicAddress="شارع التلفزيون"
          currentUser={{ role: 'admin', permissions: [] } as any}
          actor={{ userId: 'u1', name: 'المدير' }}
          inputClass="input"
          onSubmitBooking={vi.fn()}
        />,
      );

      // Yesterday and ended today must NOT be displayed; tomorrow MUST be shown and selected
      expect(screen.queryByRole('option', { name: /2026-12-29/ })).toBeNull();
      expect(screen.queryByRole('option', { name: /2026-12-30/ })).toBeNull();
      expect(screen.getByRole('option', { name: /2026-12-31/ })).toBeTruthy();
      expect((screen.getByDisplayValue(/2026-12-31/) as HTMLSelectElement).value).toBe('2026-12-31');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps today visible when working hours are still open and hides elapsed slots', () => {
    vi.useFakeTimers();
    try {
      // 2026-12-30 13:20 UTC = 15:20 Cairo (UTC+2) -> current hour start is 15:00 (03:00 م)
      vi.setSystemTime(new Date('2026-12-30T13:20:00Z'));

      const locOpen: ClinicLocation = {
        id: 'loc-open',
        name: 'فرع اليوم',
        branchCode: 'DAY',
        isMain: true,
        displayOrder: 1,
        governorate: 'الأقصر',
        city: 'الأقصر',
        address: 'شارع التلفزيون',
        phone: '01000000001',
        whatsappNumber: '',
        email: '',
        mapLocationUrl: '',
        branchSettings: {},
        isActive: true,
        weeklySchedule: {
          '6': { enabled: true, shifts: [{ start: '13:00', end: '17:00' }] },
          '0': { enabled: true, shifts: [{ start: '13:00', end: '17:00' }] },
          '1': { enabled: true, shifts: [{ start: '13:00', end: '17:00' }] },
          '2': { enabled: true, shifts: [{ start: '13:00', end: '17:00' }] },
          '3': { enabled: true, shifts: [{ start: '13:00', end: '17:00' }] },
          '4': { enabled: true, shifts: [{ start: '13:00', end: '17:00' }] },
          '5': { enabled: false, shifts: [] },
        },
        notes: '',
      };

      render(
        <StaffBookingModal
          isOpen={true}
          onClose={vi.fn()}
          doctors={[
            {
              id: 1,
              name: 'د. أحمد',
              fee: 300,
              maxPatients: 20,
              patientsPerHour: 4,
              availableDates: ['2026-12-30', '2026-12-31'],
            },
          ]}
          services={[{ title: 'كشف عيون شامل', price: 200 }]}
          bookings={[]}
          contractingList={[]}
          staffMembers={[]}
          locations={[locOpen]}
          workingHours={{ weekdays: '01:00 مساءً - 05:00 مساءً', friday: 'مغلق' }}
          clinicAddress="شارع التلفزيون"
          currentUser={{ role: 'admin', permissions: [] } as any}
          actor={{ userId: 'u1', name: 'المدير' }}
          inputClass="input"
          onSubmitBooking={vi.fn()}
        />,
      );

      expect(screen.getByRole('option', { name: /2026-12-30/ })).toBeTruthy();
      expect(screen.queryByRole('option', { name: '01:00 م' })).toBeNull();
      expect(screen.queryByRole('option', { name: '02:30 م' })).toBeNull();
      expect(screen.getByRole('option', { name: '03:00 م' })).toBeTruthy();
      expect(screen.getByRole('option', { name: '04:30 م' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
