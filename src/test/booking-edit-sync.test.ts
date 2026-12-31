import { beforeEach, describe, expect, it } from 'vitest';
import { createMockSupabaseClient } from '@/integrations/supabase/mockClient';
import { createDefaultWeeklySchedule } from '@/barada/clinicLocations';

describe('Booking Edit Sync & Time-Synced Availability', () => {
  const db = createMockSupabaseClient() as any;

  beforeEach(async () => {
    await db.auth.signInWithPassword({
      email: 'admin@barada-clinic.local',
      password: 'admin',
    });
  });

  it('updates patient data via reschedule_patient_booking with valid capability token and rejects missing/wrong token', async () => {
    const doctorId = crypto.randomUUID();
    const locA = crypto.randomUUID();
    const locB = crypto.randomUUID();
    const bookingId = crypto.randomUUID();
    const token = crypto.randomUUID();

    const locInsert = await db.from('clinic_locations').insert([
      {
        id: locA,
        name: 'الفرع الرئيسي',
        governorate: 'الأقصر',
        city: 'الأقصر',
        address: 'شارع التلفزيون',
        is_active: true,
        is_main: true,
        display_order: 1,
        weekly_schedule: createDefaultWeeklySchedule(),
      },
      {
        id: locB,
        name: 'الفرع المسائي',
        governorate: 'الأقصر',
        city: 'الأقصر',
        address: 'شارع خالد بن الوليد',
        is_active: true,
        is_main: false,
        display_order: 2,
        weekly_schedule: createDefaultWeeklySchedule(),
      },
    ]);
    expect(locInsert.error).toBeNull();

    await db.from('doctors').insert({
      id: doctorId,
      name: 'د. أحمد محمود',
      specialty: 'عيون',
      fee: 300,
      max_patients: 20,
      patients_per_hour: 4,
      available_dates: ['2027-01-02', '2027-01-03'],
    });

    const { error: insertErr } = await db.from('bookings').insert({
      id: bookingId,
      cancellation_token: token,
      patient_name: 'محمد أحمد علي حسن',
      phone: '01011112222',
      age: 30,
      governorate: 'الأقصر',
      center: 'الأقصر',
      address: 'الأقصر - الأقصر',
      booking_type: 'cash',
      doctor_id: doctorId,
      doctor_name: 'د. أحمد محمود',
      service: 'كشف عيون شامل',
      date: '2027-01-02',
      time: '05:00 م',
      location_id: locA,
      location_name: 'الفرع الرئيسي',
      payment_method: 'cash',
      payment_status: 'pending',
      status: 'confirmed',
    });
    expect(insertErr).toBeNull();

    // Wrong token must fail
    const wrongRes = await db.rpc('reschedule_patient_booking', {
      _booking_id: bookingId,
      _token: crypto.randomUUID(),
      _payload: { patient_name: 'اختراق غير مصرح به' },
    });
    expect(wrongRes.data).toBe(false);

    // Valid token updates patient demographics, phone, age, notes, date, time, and workplace
    const okRes = await db.rpc('reschedule_patient_booking', {
      _booking_id: bookingId,
      _token: token,
      _payload: {
        patient_name: 'محمد أحمد علي سالم',
        phone: '01099998888',
        age: 35,
        notes: 'تحديث بيانات المريض',
        date: '2027-01-03',
        time: '06:00 م',
        location_id: locB,
        location_name: 'الفرع المسائي',
      },
    });
    expect(okRes.error).toBeNull();
    expect(okRes.data).toBe(true);

    const { data: updated } = await db
      .from('bookings')
      .select('*')
      .eq('id', bookingId)
      .single();
    expect(updated.patient_name).toBe('محمد أحمد علي سالم');
    expect(updated.phone).toBe('01099998888');
    expect(updated.age).toBe(35);
    expect(updated.notes).toBe('تحديث بيانات المريض');
    expect(updated.date).toBe('2027-01-03');
    expect(updated.time).toBe('06:00 م');
    expect(updated.location_id).toBe(locB);
    expect(updated.payment_status).toBe('pending');
    expect(updated.payment_method).toBe('cash');
  });

  it('returns accurate taken slots and hourly counts for editing without losing other bookings', async () => {
    const doctorId = crypto.randomUUID();
    const locId = crypto.randomUUID();
    const locInsert = await db.from('clinic_locations').insert({
      id: locId,
      name: 'الفرع الرئيسي',
      governorate: 'الأقصر',
      city: 'الأقصر',
      address: 'شارع التلفزيون',
      is_active: true,
      is_main: true,
      display_order: 1,
      weekly_schedule: createDefaultWeeklySchedule(),
    });
    expect(locInsert.error).toBeNull();

    await db.from('doctors').insert({
      id: doctorId,
      name: 'د. سارة حسن',
      specialty: 'عيون',
      fee: 250,
      max_patients: 10,
      patients_per_hour: 2,
      available_dates: ['2027-01-04'],
    });
    const bookingsInsert = await db.from('bookings').insert([
      {
        id: crypto.randomUUID(),
        patient_name: 'المريض الأول أحمد علي',
        phone: '01010000001',
        booking_type: 'cash',
        doctor_id: doctorId,
        doctor_name: 'د. سارة حسن',
        service: 'كشف عيون شامل',
        date: '2027-01-04',
        time: '05:00 م',
        location_id: locId,
        status: 'confirmed',
      },
      {
        id: crypto.randomUUID(),
        patient_name: 'المريض الثاني خالد حسن',
        phone: '01010000002',
        booking_type: 'cash',
        doctor_id: doctorId,
        doctor_name: 'د. سارة حسن',
        service: 'كشف عيون شامل',
        date: '2027-01-04',
        time: '05:30 م',
        location_id: locId,
        status: 'confirmed',
      },
    ]);
    expect(bookingsInsert.error).toBeNull();

    const { data, error } = await db.rpc('get_booking_slot_availability', {
      _doctor_name: 'د. سارة حسن',
      _date: '2027-01-04',
      _location_id: locId,
    });
    expect(error).toBeNull();
    const taken = (data as Array<{ slot_time: string; hour_booked: number }>).map((r) => r.slot_time);
    expect(taken).toContain('05:00 م');
    expect(taken).toContain('05:30 م');
    expect((data as Array<{ hour_booked: number }>)[0].hour_booked).toBe(2);
  });
});
