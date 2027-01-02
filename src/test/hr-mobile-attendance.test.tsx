import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { supabase } from '@/integrations/supabase/client';
import {
  DEFAULT_HR_MOBILE_SETTINGS,
  calculateHaversineDistanceMeters,
  cairoServerDateAndHhmm,
  expandDateRangeInclusive,
  isShortGoogleMapsUrl,
  isValidGoogleMapsUrl,
  normalizeGoogleMapsUrl,
  parseWorkplaceCoordsInput,
  validateGpsForAttendance,
} from '@/barada/hrMobileLogic';
import {
  approveEmployeeDevice,
  linkUserAccountToEmployee,
  loadHrMobileAdminBundle,
  loadHrMobileSettings,
  loadMySelfServiceBundle,
  purgeExpiredLocationLogs,
  registerEmployeeDeviceAndPasskey,
  reviewAttendanceRequest,
  revokeEmployeeDevice,
  saveHrMobileSettings,
  submitAttendanceRequest,
  submitMobileAttendancePunch,
} from '@/barada/hrMobileService';
import { DEFAULT_HR_SETTINGS, saveHrEmployee } from '@/barada/hrService';

const ADMIN_ACTOR = { userId: 'hr-admin-1', name: 'د. أحمد برادة' };
const WORKPLACE_LAT = 30.0444;
const WORKPLACE_LON = 31.2357;

describe('HR Mobile Biometric Attendance & Employee Self-Service Portal', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await supabase.auth.signInWithPassword({
      email: 'admin-hr@barada-clinic.local',
      password: 'admin',
    });
  });

  it('keeps mobile attendance safely disabled by default with 100m geofence', async () => {
    const settings = await loadHrMobileSettings();
    expect(DEFAULT_HR_MOBILE_SETTINGS.enabled).toBe(false);
    expect(settings.enabled).toBe(false);
    expect(settings.allowedRadiusMeters).toBe(100);
    expect(settings.enforceSingleDevice).toBe(true);
    expect(settings.requireWebauthn).toBe(true);
    expect(settings.requireGps).toBe(true);
  });

  it('validates Haversine GPS geofence, coordinates, accuracy, and unconfigured workplace strictly', () => {
    expect(
      validateGpsForAttendance({
        latitude: WORKPLACE_LAT,
        longitude: WORKPLACE_LON,
        accuracyMeters: 10,
        workplaceLatitude: null,
        workplaceLongitude: null,
        allowedRadiusMeters: 100,
        maxGpsAccuracyMeters: 80,
        requireGps: true,
      }),
    ).toMatchObject({ valid: false, code: 'WORKPLACE_LOCATION_NOT_CONFIGURED' });

    expect(
      validateGpsForAttendance({
        latitude: null,
        longitude: null,
        workplaceLatitude: WORKPLACE_LAT,
        workplaceLongitude: WORKPLACE_LON,
        allowedRadiusMeters: 100,
        maxGpsAccuracyMeters: 80,
        requireGps: true,
      }),
    ).toMatchObject({ valid: false, code: 'GPS_MISSING' });

    expect(
      validateGpsForAttendance({
        latitude: WORKPLACE_LAT,
        longitude: WORKPLACE_LON,
        accuracyMeters: 150,
        workplaceLatitude: WORKPLACE_LAT,
        workplaceLongitude: WORKPLACE_LON,
        allowedRadiusMeters: 100,
        maxGpsAccuracyMeters: 80,
        requireGps: true,
      }),
    ).toMatchObject({ valid: false, code: 'GPS_LOW_ACCURACY' });

    const outsideLat = WORKPLACE_LAT + 0.002;
    expect(calculateHaversineDistanceMeters(outsideLat, WORKPLACE_LON, WORKPLACE_LAT, WORKPLACE_LON)).toBeGreaterThan(150);
    expect(
      validateGpsForAttendance({
        latitude: outsideLat,
        longitude: WORKPLACE_LON,
        accuracyMeters: 15,
        workplaceLatitude: WORKPLACE_LAT,
        workplaceLongitude: WORKPLACE_LON,
        allowedRadiusMeters: 100,
        maxGpsAccuracyMeters: 80,
        requireGps: true,
      }),
    ).toMatchObject({ valid: false, code: 'OUTSIDE_GEOFENCE' });

    const insideRes = validateGpsForAttendance({
      latitude: WORKPLACE_LAT + 0.0002,
      longitude: WORKPLACE_LON,
      accuracyMeters: 12,
      workplaceLatitude: WORKPLACE_LAT,
      workplaceLongitude: WORKPLACE_LON,
      allowedRadiusMeters: 100,
      maxGpsAccuracyMeters: 80,
      requireGps: true,
    });
    expect(insideRes.valid).toBe(true);
    expect(insideRes.distanceMeters).toBeLessThan(100);
  });

  it('computes authoritative Cairo server date and HH:mm and safe inclusive date ranges', () => {
    const fixed = new Date('2026-06-15T10:30:00.000Z');
    const clock = cairoServerDateAndHhmm(fixed);
    expect(clock.attendanceDate).toBe('2026-06-15');
    expect(clock.serverTimestamp).toBe('2026-06-15T10:30:00.000Z');
    expect(clock.serverHhmm).toMatch(/^\d{2}:\d{2}$/);
    expect(expandDateRangeInclusive('2026-06-10', '2026-06-12')).toEqual(['2026-06-10', '2026-06-11', '2026-06-12']);
    expect(expandDateRangeInclusive('2026-06-15', '2026-06-10')).toEqual([]);
  });

  it('enforces device approval, single-device replacement, revocation, duplicate prevention, and event/location logs', async () => {
    const emp = await saveHrEmployee(
      {
        employeeCode: 'EMP-M01',
        fullName: 'محمود خالد سعيد',
        mobileNumber: '01055554444',
        gender: 'ذكر',
        jobTitle: 'فني بصريات',
        department: 'الفحوصات',
        linkedUserId: 'emp-user-1',
        employmentStartDate: '2026-01-01',
        contractType: 'عقد غير محدد المدة',
        employmentStatus: 'active',
        isActive: true,
        basicSalary: 6000,
        fixedAllowances: 500,
        variableAllowances: 0,
        paymentMethod: 'cash',
      },
      [],
      ADMIN_ACTOR,
      true,
    );

    const settings = await saveHrMobileSettings(
      {
        enabled: true,
        requireWebauthn: false,
        requireGps: true,
        enforceSingleDevice: true,
        workplaceLatitude: WORKPLACE_LAT,
        workplaceLongitude: WORKPLACE_LON,
        allowedRadiusMeters: 100,
        maxGpsAccuracyMeters: 80,
      },
      ADMIN_ACTOR,
    );

    const reg1 = await registerEmployeeDeviceAndPasskey({
      employee: emp,
      userId: 'emp-user-1',
      deviceKey: 'dev-first-phone-001',
      customDeviceName: 'هاتف أول',
      attemptWebAuthn: false,
    });
    expect(reg1.device.status).toBe('pending');
    const approved1 = await approveEmployeeDevice({
      device: reg1.device,
      enforceSingleDevice: true,
      actor: ADMIN_ACTOR,
      employeeName: emp.fullName,
    });
    expect(approved1.status).toBe('approved');

    const reg2 = await registerEmployeeDeviceAndPasskey({
      employee: emp,
      userId: 'emp-user-1',
      deviceKey: 'dev-second-phone-002',
      customDeviceName: 'هاتف بديل',
      attemptWebAuthn: false,
    });
    const approved2 = await approveEmployeeDevice({
      device: reg2.device,
      enforceSingleDevice: true,
      actor: ADMIN_ACTOR,
      employeeName: emp.fullName,
    });
    expect(approved2.status).toBe('approved');

    let bundle = await loadHrMobileAdminBundle();
    expect(bundle.devices.find((d) => d.id === approved1.id)?.status).toBe('revoked');

    const badOut = await submitMobileAttendancePunch({
      employee: emp,
      userId: 'emp-user-1',
      payload: { eventType: 'check_out', deviceKey: 'dev-second-phone-002', latitude: WORKPLACE_LAT, longitude: WORKPLACE_LON, accuracyMeters: 10 },
      settings,
      hrSettings: DEFAULT_HR_SETTINGS,
      devices: bundle.devices,
      authenticators: [],
      recentEvents: [],
      existingAttendanceRecords: [],
    });
    expect(badOut.accepted).toBe(false);
    expect(badOut.rejectionCode).toBe('CHECK_OUT_WITHOUT_CHECK_IN');

    const badRevoked = await submitMobileAttendancePunch({
      employee: emp,
      userId: 'emp-user-1',
      payload: { eventType: 'check_in', deviceKey: 'dev-first-phone-001', latitude: WORKPLACE_LAT, longitude: WORKPLACE_LON, accuracyMeters: 10 },
      settings,
      hrSettings: DEFAULT_HR_SETTINGS,
      devices: bundle.devices,
      authenticators: [],
      recentEvents: [],
      existingAttendanceRecords: [],
    });
    expect(badRevoked.accepted).toBe(false);
    expect(badRevoked.rejectionCode).toBe('DEVICE_REVOKED');

    const okIn = await submitMobileAttendancePunch({
      employee: emp,
      userId: 'emp-user-1',
      payload: { eventType: 'check_in', deviceKey: 'dev-second-phone-002', latitude: WORKPLACE_LAT, longitude: WORKPLACE_LON, accuracyMeters: 12 },
      settings,
      hrSettings: DEFAULT_HR_SETTINGS,
      devices: bundle.devices,
      authenticators: [],
      recentEvents: [],
      existingAttendanceRecords: [],
    });
    expect(okIn.accepted).toBe(true);
    expect(okIn.attendanceRecord?.actualArrivalTime).toBe(okIn.serverHhmm);

    bundle = await loadHrMobileAdminBundle();
    const dupIn = await submitMobileAttendancePunch({
      employee: emp,
      userId: 'emp-user-1',
      payload: { eventType: 'check_in', deviceKey: 'dev-second-phone-002', latitude: WORKPLACE_LAT, longitude: WORKPLACE_LON, accuracyMeters: 12 },
      settings,
      hrSettings: DEFAULT_HR_SETTINGS,
      devices: bundle.devices,
      authenticators: [],
      recentEvents: bundle.events,
      existingAttendanceRecords: okIn.attendanceRecord ? [okIn.attendanceRecord] : [],
    });
    expect(dupIn.accepted).toBe(false);

    const okOut = await submitMobileAttendancePunch({
      employee: emp,
      userId: 'emp-user-1',
      payload: { eventType: 'check_out', deviceKey: 'dev-second-phone-002', latitude: WORKPLACE_LAT, longitude: WORKPLACE_LON, accuracyMeters: 12 },
      settings,
      hrSettings: DEFAULT_HR_SETTINGS,
      devices: bundle.devices,
      authenticators: [],
      recentEvents: [],
      existingAttendanceRecords: okIn.attendanceRecord ? [okIn.attendanceRecord] : [],
    });
    expect(okOut.accepted).toBe(true);
    expect(okOut.attendanceRecord?.actualDepartureTime).toBe(okOut.serverHhmm);

    await expect(revokeEmployeeDevice({ device: approved2, reason: '   ', actor: ADMIN_ACTOR })).rejects.toThrow(/سبب/);

    const spoofed = await submitMobileAttendancePunch({
      employee: emp,
      userId: 'other-user-999',
      payload: { eventType: 'check_in', deviceKey: 'dev-second-phone-002', latitude: WORKPLACE_LAT, longitude: WORKPLACE_LON, accuracyMeters: 10 },
      settings,
      hrSettings: DEFAULT_HR_SETTINGS,
      devices: bundle.devices,
      authenticators: [],
      recentEvents: [],
      existingAttendanceRecords: [],
    });
    expect(spoofed.accepted).toBe(false);
    expect(spoofed.rejectionCode).toBe('OWNERSHIP_MISMATCH');

    bundle = await loadHrMobileAdminBundle();
    expect(bundle.events.some((e) => e.eventStatus === 'accepted')).toBe(true);
    expect(bundle.events.some((e) => e.eventStatus === 'rejected')).toBe(true);
    expect(bundle.locationLogs.length).toBeGreaterThan(0);
    expect(await purgeExpiredLocationLogs(ADMIN_ACTOR)).toBe(0);
  });

  it('integrates leave and advance requests approval with existing hr_attendance_records and hr_advances', async () => {
    const emp = await saveHrEmployee(
      {
        employeeCode: 'EMP-M02',
        fullName: 'سارة محمد علي',
        mobileNumber: '01233334444',
        gender: 'أنثى',
        jobTitle: 'منسقة عيادة',
        department: 'الاستقبال',
        linkedUserId: 'emp-user-2',
        employmentStartDate: '2026-01-01',
        contractType: 'عقد غير محدد المدة',
        employmentStatus: 'active',
        isActive: true,
        basicSalary: 5000,
        fixedAllowances: 0,
        variableAllowances: 0,
        paymentMethod: 'cash',
      },
      [],
      ADMIN_ACTOR,
      true,
    );

    const settings = await loadHrMobileSettings();
    const leaveReq = await submitAttendanceRequest({
      employee: emp,
      userId: 'emp-user-2',
      requestType: 'leave',
      leaveType: 'إجازة سنوية',
      startDate: '2026-08-10',
      endDate: '2026-08-11',
      reason: 'ظروف عائلية',
      settings,
    });
    const approvedLeave = await reviewAttendanceRequest({
      request: leaveReq,
      decision: 'approved',
      actor: ADMIN_ACTOR,
      employee: emp,
      hrSettings: DEFAULT_HR_SETTINGS,
      existingAttendanceRecords: [],
      existingAdvances: [],
    });
    expect(approvedLeave.status).toBe('approved');
    expect(approvedLeave.linkedAttendanceId).toBeTruthy();

    const { data: attRows } = await supabase.from('hr_attendance_records' as any).select('*').eq('employee_id', emp.id);
    expect(Array.isArray(attRows) ? attRows.length : 0).toBe(2);

    const advReq = await submitAttendanceRequest({
      employee: emp,
      userId: 'emp-user-2',
      requestType: 'advance',
      requestedAmount: 1000,
      repaymentMethod: 'full_next_payroll',
      reason: 'ظرف طارئ',
      settings,
    });
    const approvedAdv = await reviewAttendanceRequest({
      request: advReq,
      decision: 'approved',
      actor: ADMIN_ACTOR,
      employee: emp,
      hrSettings: DEFAULT_HR_SETTINGS,
      existingAttendanceRecords: [],
      existingAdvances: [],
    });
    expect(approvedAdv.status).toBe('approved');
    expect(approvedAdv.linkedAdvanceId).toBeTruthy();

    const selfBundle = await loadMySelfServiceBundle('emp-user-2', DEFAULT_HR_SETTINGS, []);
    expect(selfBundle.employee?.id).toBe(emp.id);
    expect(selfBundle.advances.some((a) => a.id === approvedAdv.linkedAdvanceId)).toBe(true);
  });

  it('verifies SQL migration 0060 is strictly additive and stores no biometric templates', () => {
    const sqlPath = path.resolve(process.cwd(), 'drizzle/migrations/0060_hr_mobile_biometric_attendance.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.hr_mobile_attendance_settings');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.hr_employee_devices');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.hr_employee_authenticators');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.hr_webauthn_challenges');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.hr_mobile_attendance_events');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.hr_attendance_location_logs');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.hr_attendance_requests');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).not.toMatch(/DROP\s+TABLE/i);
    expect(sql).not.toMatch(/TRUNCATE\s+TABLE/i);
    expect(sql).not.toMatch(/biometric_template|fingerprint_image|face_template/i);
  });

  it('extracts valid coordinates from direct input, Arabic digits, and Google Maps URLs', () => {
    expect(parseWorkplaceCoordsInput('30.0444, 31.2357')).toEqual({
      latitude: 30.0444,
      longitude: 31.2357,
    });
    expect(parseWorkplaceCoordsInput('٣٠٫٠٤٤٤، ٣١٫٢٣٥٧')).toEqual({
      latitude: 30.0444,
      longitude: 31.2357,
    });
    expect(
      parseWorkplaceCoordsInput('https://www.google.com/maps/@30.04442,31.23571,17z'),
    ).toEqual({
      latitude: 30.04442,
      longitude: 31.23571,
    });
    expect(
      parseWorkplaceCoordsInput('https://maps.google.com/?q=30.0444,31.2357'),
    ).toEqual({
      latitude: 30.0444,
      longitude: 31.2357,
    });
    expect(
      parseWorkplaceCoordsInput('https://www.google.com/maps/place/clinic/data=!3d30.05!4d31.24'),
    ).toEqual({
      latitude: 30.05,
      longitude: 31.24,
    });
    expect(
      parseWorkplaceCoordsInput('https://www.google.com/maps/search/?api=1&query=30.0444%2C31.2357'),
    ).toEqual({
      latitude: 30.0444,
      longitude: 31.2357,
    });
    expect(
      parseWorkplaceCoordsInput('https://www.google.com/maps/dir/?api=1&destination=30.0444,+31.2357'),
    ).toEqual({
      latitude: 30.0444,
      longitude: 31.2357,
    });
    expect(parseWorkplaceCoordsInput('geo:30.0444,31.2357')).toEqual({
      latitude: 30.0444,
      longitude: 31.2357,
    });
    expect(parseWorkplaceCoordsInput(`30°02'39.8"N 31°14'08.5"E`)).toEqual({
      latitude: 30.044389,
      longitude: 31.235694,
    });
    expect(isShortGoogleMapsUrl('https://maps.app.goo.gl/abc123')).toBe(true);
    expect(isShortGoogleMapsUrl('https://goo.gl/maps/xyz789')).toBe(true);
    expect(isShortGoogleMapsUrl('https://www.google.com/maps/@30.0444,31.2357,17z')).toBe(false);
    expect(parseWorkplaceCoordsInput('95.0, 31.2')).toBeNull();
    expect(parseWorkplaceCoordsInput('invalid text')).toBeNull();
  });

  it('links user account to an employee record and immediately unlocks self-service portal', async () => {
    const emp1 = await saveHrEmployee(
      {
        employeeCode: 'EMP-L01',
        fullName: 'محمد حسن السيد',
        mobileNumber: '01099001122',
        gender: 'ذكر',
        jobTitle: 'موظف استقبال',
        department: 'الاستقبال',
        employmentStartDate: '2025-01-01',
        contractType: 'عقد غير محدد المدة',
        employmentStatus: 'active',
        isActive: true,
        basicSalary: 5000,
        fixedAllowances: 0,
        variableAllowances: 0,
        paymentMethod: 'cash',
      },
      [],
      ADMIN_ACTOR,
      true,
    );
    const emp2 = await saveHrEmployee(
      {
        employeeCode: 'EMP-L02',
        fullName: 'خالد علي محمود',
        mobileNumber: '01099001133',
        gender: 'ذكر',
        jobTitle: 'مشرف عيادة',
        department: 'الإدارة',
        employmentStartDate: '2025-01-01',
        contractType: 'عقد غير محدد المدة',
        employmentStatus: 'active',
        isActive: true,
        basicSalary: 7000,
        fixedAllowances: 0,
        variableAllowances: 0,
        paymentMethod: 'cash',
      },
      [],
      ADMIN_ACTOR,
      true,
    );

    const before = await loadMySelfServiceBundle('admin-link-uid', DEFAULT_HR_SETTINGS, []);
    expect(before.employee).toBeNull();

    await linkUserAccountToEmployee({
      employeeId: emp1.id,
      userId: 'admin-link-uid',
      actor: ADMIN_ACTOR,
    });
    const after1 = await loadMySelfServiceBundle('admin-link-uid', DEFAULT_HR_SETTINGS, []);
    expect(after1.employee?.id).toBe(emp1.id);

    await linkUserAccountToEmployee({
      employeeId: emp2.id,
      userId: 'admin-link-uid',
      actor: ADMIN_ACTOR,
    });
    const after2 = await loadMySelfServiceBundle('admin-link-uid', DEFAULT_HR_SETTINGS, []);
    expect(after2.employee?.id).toBe(emp2.id);
  });

  it('auto-shows patient payment, hides staff payment methods, and auto-routes staff bookings to Payments', () => {
    const portalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/barada/HrMobileEmployeePortal.tsx'), 'utf8');
    const adminSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/barada/HrMobileAdminPanel.tsx'), 'utf8');
    const staffModalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/barada/StaffBookingModal.tsx'), 'utf8');
    const paymentsTabSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/barada/PaymentsTab.tsx'), 'utf8');
    const indexSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/barada/index.tsx'), 'utf8');

    expect(portalSrc).toContain('canLinkEmployees && currentUserUuid');
    expect(portalSrc).toContain('linkUserAccountToEmployee');
    expect(adminSrc).toContain('parseWorkplaceCoordsInput');
    expect(adminSrc).toContain('enableHighAccuracy: false');

    expect(staffModalSrc).not.toContain('وسيلة الدفع المتوقعة');
    expect(staffModalSrc).not.toContain('setPaymentMethod');

    expect(paymentsTabSrc).toContain("useState('')");
    expect(paymentsTabSrc).toContain('billingPendingRows');
    expect(paymentsTabSrc).toContain('barada-realtime-refresh');
    expect(paymentsTabSrc).toContain('openCollectModal(payment.booking_id!)');

    expect(indexSrc).toContain('isCashBookingFormComplete');
    expect(indexSrc).toContain('handleInlinePaymentSelect');
    expect(indexSrc).toContain('await syncBookingsToPatientBilling().catch(() => undefined)');
    expect(indexSrc).toContain('allowSameDay={Boolean(currentUser && editingBooking)}');
  });

  it('normalizes valid Google Maps links (including short links) and rejects unsafe or non-Google URLs', () => {
    expect(normalizeGoogleMapsUrl('https://maps.app.goo.gl/abc123')).toBe('https://maps.app.goo.gl/abc123');
    expect(normalizeGoogleMapsUrl('https://goo.gl/maps/xyz789')).toBe('https://goo.gl/maps/xyz789');
    expect(normalizeGoogleMapsUrl('maps.app.goo.gl/abc123')).toBe('https://maps.app.goo.gl/abc123');
    expect(normalizeGoogleMapsUrl('https://www.google.com/maps/place/Barada+Clinic')).toBe(
      'https://www.google.com/maps/place/Barada+Clinic',
    );
    expect(normalizeGoogleMapsUrl('https://maps.google.com.eg/?q=clinic')).toBe(
      'https://maps.google.com.eg/?q=clinic',
    );

    expect(isValidGoogleMapsUrl('https://maps.app.goo.gl/abc123')).toBe(true);
    expect(isValidGoogleMapsUrl('https://evil.example/maps')).toBe(false);
    expect(isValidGoogleMapsUrl('javascript:alert(1)')).toBe(false);
    expect(isValidGoogleMapsUrl('not a url')).toBe(false);

    expect(normalizeGoogleMapsUrl('https://evil.example/maps')).toBeNull();
    expect(normalizeGoogleMapsUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeGoogleMapsUrl('not a url')).toBeNull();
    expect(normalizeGoogleMapsUrl('https://maps.google.evil.com/maps')).toBeNull();
    expect(normalizeGoogleMapsUrl('https://google.com.evil.com/maps')).toBeNull();
    expect(normalizeGoogleMapsUrl('https://evil.example/?next=maps.google.com')).toBeNull();
    expect(normalizeGoogleMapsUrl('https://maps.app.goo.gl@evil.example/abc')).toBeNull();

    // Real-world Google Maps share strings, bidi marks, glued text, short links, and embed snippets
    expect(normalizeGoogleMapsUrl('\u200ehttps://maps.app.goo.gl/abc123\u200f')).toBe(
      'https://maps.app.goo.gl/abc123',
    );
    expect(normalizeGoogleMapsUrl('مركز برادة للعيون\nhttps://maps.app.goo.gl/abc123')).toBe(
      'https://maps.app.goo.gl/abc123',
    );
    expect(normalizeGoogleMapsUrl('مركز برادة للعيونhttps://maps.app.goo.gl/abc123')).toBe(
      'https://maps.app.goo.gl/abc123',
    );
    expect(normalizeGoogleMapsUrl('مركز برادة للعيون maps.app.goo.gl/abc123،')).toBe(
      'https://maps.app.goo.gl/abc123',
    );
    expect(normalizeGoogleMapsUrl('https://g.page/r/Cf1234567890/review')).toBe(
      'https://g.page/r/Cf1234567890/review',
    );
    expect(normalizeGoogleMapsUrl('https://share.google/abcXYZ123')).toBe(
      'https://share.google/abcXYZ123',
    );
    expect(
      normalizeGoogleMapsUrl('https://www.google.com/url?q=https://maps.google.com/?q=30.0444,31.2357'),
    ).toBe('https://maps.google.com/?q=30.0444,31.2357');
    expect(
      normalizeGoogleMapsUrl(
        '<iframe src="https://www.google.com/maps/embed?pb=!1m18!2d31.2357!3d30.0444" width="600"></iframe>',
      ),
    ).toBe('https://www.google.com/maps/embed?pb=!1m18!2d31.2357!3d30.0444');
    expect(
      parseWorkplaceCoordsInput(
        '<iframe src="https://www.google.com/maps/embed?pb=!1m18!2d31.2357!3d30.0444" width="600"></iframe>',
      ),
    ).toEqual({ latitude: 30.0444, longitude: 31.2357 });
    expect(parseWorkplaceCoordsInput('\u200e30.0444, 31.2357\u200f')).toEqual({
      latitude: 30.0444,
      longitude: 31.2357,
    });
    expect(parseWorkplaceCoordsInput('30.0444° N, 31.2357° E')).toEqual({
      latitude: 30.0444,
      longitude: 31.2357,
    });
    expect(parseWorkplaceCoordsInput('الموقع: (30.0444, 31.2357)')).toEqual({
      latitude: 30.0444,
      longitude: 31.2357,
    });
    expect(parseWorkplaceCoordsInput('lat: 30.0444, lng: 31.2357')).toEqual({
      latitude: 30.0444,
      longitude: 31.2357,
    });

    // Additional official Google share/location links
    expect(normalizeGoogleMapsUrl('https://goo.gl/AbC123xyz')).toBe('https://goo.gl/AbC123xyz');
    expect(normalizeGoogleMapsUrl('https://g.co/kgs/AbC123xyz')).toBe('https://g.co/kgs/AbC123xyz');
    expect(normalizeGoogleMapsUrl('https://g.co/maps/AbC123xyz')).toBe('https://g.co/maps/AbC123xyz');
    expect(normalizeGoogleMapsUrl('g.co/kgs/AbC123xyz')).toBe('https://g.co/kgs/AbC123xyz');
    expect(normalizeGoogleMapsUrl('https://business.google.com/v/barada')).toBe(
      'https://business.google.com/v/barada',
    );
    expect(normalizeGoogleMapsUrl('https://earth.google.com/web/search/Cairo')).toBe(
      'https://earth.google.com/web/search/Cairo',
    );
    expect(normalizeGoogleMapsUrl('https://www.google.com/local/place/fid/0x1458:0x123')).toBe(
      'https://www.google.com/local/place/fid/0x1458:0x123',
    );
    expect(normalizeGoogleMapsUrl('https://www.google.com/search?q=clinic&kgmid=/g/123')).toBe(
      'https://www.google.com/search?q=clinic&kgmid=/g/123',
    );
    expect(normalizeGoogleMapsUrl('https://www.google.com/search?q=clinic&ludocid=12345')).toBe(
      'https://www.google.com/search?q=clinic&ludocid=12345',
    );
    expect(normalizeGoogleMapsUrl('https://www.google.com/search?q=clinic&tbm=lcl')).toBe(
      'https://www.google.com/search?q=clinic&tbm=lcl',
    );
    expect(normalizeGoogleMapsUrl('https://www.google.com/search?q=clinic#lrd=0x1458:0x123,1')).toBe(
      'https://www.google.com/search?q=clinic#lrd=0x1458:0x123,1',
    );
    expect(normalizeGoogleMapsUrl('https\uFF1A//maps.app.goo.gl/AbC123xyz')).toBe(
      'https://maps.app.goo.gl/AbC123xyz',
    );
    expect(normalizeGoogleMapsUrl('«https://maps.app.goo.gl/AbC123xyz»')).toBe(
      'https://maps.app.goo.gl/AbC123xyz',
    );
    expect(normalizeGoogleMapsUrl('https://www.google.com/search?q=weather')).toBeNull();
    expect(normalizeGoogleMapsUrl('https://g.co/other/abc')).toBeNull();
    expect(normalizeGoogleMapsUrl('https://goo.gl/')).toBeNull();
  });

  it('saves and reloads mobile attendance settings enabled with a Google Maps link only (no coordinates)', async () => {
    const saved = await saveHrMobileSettings(
      {
        enabled: true,
        requireGps: true,
        workplaceMapsUrl: 'https://maps.app.goo.gl/abc123',
        workplaceLatitude: null,
        workplaceLongitude: null,
      },
      ADMIN_ACTOR,
    );
    expect(saved.enabled).toBe(true);
    expect(saved.workplaceMapsUrl).toBe('https://maps.app.goo.gl/abc123');
    expect(saved.workplaceLatitude).toBeNull();
    expect(saved.workplaceLongitude).toBeNull();

    const reloaded = await loadHrMobileSettings();
    expect(reloaded.enabled).toBe(true);
    expect(reloaded.requireGps).toBe(true);
    expect(reloaded.workplaceMapsUrl).toBe('https://maps.app.goo.gl/abc123');
    expect(reloaded.workplaceLatitude).toBeNull();
    expect(reloaded.workplaceLongitude).toBeNull();

    // Also verify rejecting non-Google URLs when no coordinates are set
    await expect(
      saveHrMobileSettings(
        {
          enabled: true,
          requireGps: true,
          workplaceMapsUrl: 'https://evil.example/maps',
          workplaceLatitude: null,
          workplaceLongitude: null,
        },
        ADMIN_ACTOR,
      ),
    ).rejects.toThrow();
  });

  it('validates employee GPS against accuracy rules when only a Google Maps link is configured', () => {
    const ok = validateGpsForAttendance({
      latitude: WORKPLACE_LAT,
      longitude: WORKPLACE_LON,
      accuracyMeters: 20,
      workplaceLatitude: null,
      workplaceLongitude: null,
      workplaceMapsUrl: 'https://maps.app.goo.gl/abc123',
      allowedRadiusMeters: 100,
      maxGpsAccuracyMeters: 80,
      requireGps: true,
    });
    expect(ok).toMatchObject({ valid: true, distanceMeters: null });

    const missingGps = validateGpsForAttendance({
      latitude: null,
      longitude: null,
      workplaceLatitude: null,
      workplaceLongitude: null,
      workplaceMapsUrl: 'https://maps.app.goo.gl/abc123',
      allowedRadiusMeters: 100,
      maxGpsAccuracyMeters: 80,
      requireGps: true,
    });
    expect(missingGps).toMatchObject({ valid: false, code: 'GPS_MISSING' });

    const lowAcc = validateGpsForAttendance({
      latitude: WORKPLACE_LAT,
      longitude: WORKPLACE_LON,
      accuracyMeters: 150,
      workplaceLatitude: null,
      workplaceLongitude: null,
      workplaceMapsUrl: 'https://maps.app.goo.gl/abc123',
      allowedRadiusMeters: 100,
      maxGpsAccuracyMeters: 80,
      requireGps: true,
    });
    expect(lowAcc).toMatchObject({ valid: false, code: 'GPS_LOW_ACCURACY' });
  });

  it('verifies SQL migration 0061 is strictly additive for workplace_maps_url', () => {
    const sqlPath = path.resolve(process.cwd(), 'drizzle/migrations/0061_hr_mobile_workplace_maps_url.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS workplace_maps_url text');
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
  });
});
