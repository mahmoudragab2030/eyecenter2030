import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { supabase } from '@/integrations/supabase/client';
import { cairoTodayStr } from '@/barada/dateUtils';
import { savePatientRecord } from '@/barada/patientsService';
import { PublicQueueDisplay } from '@/barada/PublicQueueDisplay';
import { sanitizeEntryForBridge } from '@/barada/queueDisplayBridge';
import {
  buildArabicTurnAnnouncementText,
  buildTurnAnnouncementKey,
  callNextPatientInQueue,
  computeQueuePeriodComparison,
  computeQueueStatistics,
  createOrGetQueueEntryFromBookingOrPatient,
  fetchPublicQueueDisplay,
  loadQueueEntries,
  loadQueueJourneyEvents,
  loadQueueSettings,
  recallQueueEntry,
  saveQueueSettings,
  skipQueueEntry,
  sortQueueEntries,
  updateQueueClinicalPrep,
  updateQueueEntryPriority,
  updateQueueOperationalStage,
  updateQueuePrimaryStatus,
  updateQueueStageStatus,
} from '@/barada/patientQueueService';
import type { QueueEntryRecord } from '@/barada/patientQueueTypes';
import type { PermissionUser } from '@/barada/permissions';

const ADMIN_ACTOR = { userId: 'admin-user-1', name: 'د. أحمد برادة' };
const ADMIN_USER: PermissionUser = { role: 'admin', permissions: [] };
const VIEW_ONLY_USER: PermissionUser = { role: 'staff', permissions: ['queue_view'] };

describe('Enhanced Patient Queue & Standalone /queue-display', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await supabase.auth.signInWithPassword({
      email: 'admin@barada-clinic.local',
      password: 'admin',
    });
  });

  it('supports walk-in registration without prior booking and prevents duplicate active entries per patient/date', async () => {
    const today = cairoTodayStr();

    const walkIn = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        walkInName: 'أحمد زائر مباشر',
        walkInPhone: '01012345678',
        doctorName: 'د. طارق عيون',
        roomLabel: 'عيادة 2',
        initialStatus: 'وصل المريض',
      },
      ADMIN_ACTOR,
    );
    expect(walkIn.patientName).toBe('أحمد زائر مباشر');
    expect(walkIn.roomLabel).toBe('عيادة 2');
    expect(walkIn.primaryStatus).toBe('وصل المريض');

    const patient = await savePatientRecord(
      {
        fullName: 'فاطمة مريض مسجل',
        phone: '01155556666',
        age: 52,
        governorate: 'الأقصر',
        center: 'الأقصر',
        address: 'شارع المحطة',
      },
      ADMIN_ACTOR,
    );

    const first = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        patient: {
          id: patient.id,
          fullName: patient.fullName,
          phone: patient.phone,
          fileNumber: patient.fileNumber,
          fullAddress: patient.address || 'شارع المحطة',
          resolvedAge: 52,
        },
        doctorName: 'د. طارق عيون',
        initialStatus: 'وصل المريض',
      },
      ADMIN_ACTOR,
    );
    expect(first.patientCode).toBe(patient.fileNumber);

    await expect(
      createOrGetQueueEntryFromBookingOrPatient(
        ADMIN_USER,
        {
          queueDate: today,
          patient: {
            id: patient.id,
            fullName: patient.fullName,
            phone: patient.phone,
            fileNumber: patient.fileNumber,
            fullAddress: patient.address || 'شارع المحطة',
            resolvedAge: 52,
          },
          doctorName: 'د. طارق عيون',
          initialStatus: 'وصل المريض',
        },
        ADMIN_ACTOR,
      ),
    ).rejects.toThrow(/لا يمكن تكرار/);
  });

  it('handles callNext, double-call cooldown, recall, skip with mandatory reason, and priority change audit trail', async () => {
    const today = cairoTodayStr();

    const e1 = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        walkInName: 'المريض الأول',
        walkInPhone: '01000000001',
        doctorName: 'د. خالد',
        initialStatus: 'وصل المريض',
      },
      ADMIN_ACTOR,
    );
    const e2 = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        walkInName: 'المريض الثاني الطارئ',
        walkInPhone: '01000000002',
        doctorName: 'د. خالد',
        initialStatus: 'وصل المريض',
      },
      ADMIN_ACTOR,
    );

    // Priority change records audit event
    const e2Urgent = await updateQueueEntryPriority(
      ADMIN_USER,
      e2,
      'emergency',
      ADMIN_ACTOR,
      'إصابة عين طارئة',
    );
    expect(e2Urgent.priorityLevel).toBe('emergency');

    const sorted = sortQueueEntries([e1, e2Urgent], 'priority_then_arrival');
    expect(sorted[0].id).toBe(e2Urgent.id);

    // Unauthorized staff cannot call next or skip
    await expect(callNextPatientInQueue(VIEW_ONLY_USER, sorted, ADMIN_ACTOR)).rejects.toThrow(
      /صلاحية/,
    );
    await expect(skipQueueEntry(VIEW_ONLY_USER, e1, sorted, ADMIN_ACTOR, 'سبب')).rejects.toThrow(
      /صلاحية/,
    );

    // Call next calls emergency patient first
    const called = await callNextPatientInQueue(ADMIN_USER, sorted, ADMIN_ACTOR, 'د. خالد', 'priority_then_arrival', {
      roomLabel: 'عيادة 1',
      cooldownMs: 3000,
    });
    expect(called?.id).toBe(e2Urgent.id);
    expect(called?.callCount).toBe(1);
    expect(called?.roomLabel).toBe('عيادة 1');

    // Immediate recall triggers cooldown protection
    await expect(recallQueueEntry(ADMIN_USER, called!, ADMIN_ACTOR, { cooldownMs: 5000 })).rejects.toThrow(
      /الانتظار/,
    );

    // Recall works when cooldown elapsed (0 for unit test)
    const recalled = await recallQueueEntry(ADMIN_USER, called!, ADMIN_ACTOR, { cooldownMs: 0 });
    expect(recalled.callCount).toBe(2);

    // Skip requires mandatory reason
    await expect(skipQueueEntry(ADMIN_USER, e1, sorted, ADMIN_ACTOR, '   ')).rejects.toThrow(
      /سبب/,
    );
    const skipped = await skipQueueEntry(ADMIN_USER, e1, [e1, recalled], ADMIN_ACTOR, 'لم يستجب للنداء');
    expect(skipped.skipCount).toBe(1);
    expect(skipped.skipReason).toBe('لم يستجب للنداء');
    expect(skipped.stageStatus).toBe('skipped');
    expect(skipped.callOrder).toBeGreaterThan(recalled.callOrder);

    // Audit trail contains priority_change, called_next, recalled, skipped
    const eventsE2 = await loadQueueJourneyEvents({ queueEntryId: e2Urgent.id });
    expect(eventsE2.some((ev) => ev.eventType === 'priority_change' && ev.reason === 'إصابة عين طارئة')).toBe(true);
    expect(eventsE2.some((ev) => ev.eventType === 'called_next')).toBe(true);
    expect(eventsE2.some((ev) => ev.eventType === 'recalled')).toBe(true);

    const eventsE1 = await loadQueueJourneyEvents({ queueEntryId: e1.id });
    expect(eventsE1.some((ev) => ev.eventType === 'skipped' && ev.reason === 'لم يستجب للنداء')).toBe(true);
  });

  it('tracks stage status pause/skip reasons and internal staff-only dilation timer', async () => {
    const today = cairoTodayStr();
    const entry = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        walkInName: 'سعيد فحص شبكية',
        walkInPhone: '01299998888',
        doctorName: 'د. منى',
        initialStatus: 'وصل المريض',
      },
      ADMIN_ACTOR,
    );

    const inPrep = await updateQueueOperationalStage(
      ADMIN_USER,
      entry,
      'في انتظار الفحوصات',
      ADMIN_ACTOR,
    );
    expect(inPrep.currentStage).toBe('في انتظار الفحوصات');

    // Stage status paused requires reason
    await expect(updateQueueStageStatus(ADMIN_USER, inPrep, 'paused', ADMIN_ACTOR, '')).rejects.toThrow(
      /سبب/,
    );
    const paused = await updateQueueStageStatus(
      ADMIN_USER,
      inPrep,
      'paused',
      ADMIN_ACTOR,
      'انتظار مفعول قطرة التوسيع',
    );
    expect(paused.stageStatus).toBe('paused');
    expect(paused.stageStatusReason).toBe('انتظار مفعول قطرة التوسيع');

    const startedAt = new Date().toISOString();
    const prepped = await updateQueueClinicalPrep(
      ADMIN_USER,
      paused,
      {
        roomLabel: 'غرفة القياسات',
        dilationStartedAt: startedAt,
        dilationDurationMinutes: 25,
        clinicalPrepNote: 'قطرة تروبيكاميد عين يمنى ويسرى',
      },
      ADMIN_ACTOR,
    );
    expect(prepped.roomLabel).toBe('غرفة القياسات');
    expect(prepped.dilationDurationMinutes).toBe(25);
    expect(prepped.clinicalPrepNote).toBe('قطرة تروبيكاميد عين يمنى ويسرى');

    // Verify entering exam records examStartedAt
    const inExam = await updateQueueOperationalStage(ADMIN_USER, prepped, 'داخل الكشف', ADMIN_ACTOR);
    expect(inExam.examStartedAt).toBeTruthy();

    const completed = await updateQueuePrimaryStatus(ADMIN_USER, inExam, 'تم إنهاء الزيارة', ADMIN_ACTOR);
    expect(completed.completedAt).toBeTruthy();
  });

  it('enforces strict zero-PII privacy, independent aggregate totals, and accurate pagination on get_public_queue_display RPC', async () => {
    const today = cairoTodayStr();

    // Save custom display settings and room mapping
    await saveQueueSettings(
      ADMIN_USER,
      {
        displayEnabled: true,
        displayWelcomeMessage: 'مرحباً بكم في مركز برادة',
        displayPageSize: 4,
        displayRefreshSeconds: 12,
        displayShowDoctor: true,
        displayShowRoom: true,
        displayShowStage: true,
        doctorRooms: { 'د. سليم': 'عيادة 3' },
      },
      ADMIN_ACTOR,
    );
    const loadedCfg = await loadQueueSettings();
    expect(loadedCfg.displayWelcomeMessage).toBe('مرحباً بكم في مركز برادة');
    expect(loadedCfg.doctorRooms?.['د. سليم']).toBe('عيادة 3');

    // Capture baseline counts (mockClient keeps in-memory state across tests in the same file)
    const baseline = await fetchPublicQueueDisplay({ limit: 4, offset: 0 });
    const baseWaiting = baseline.stats.waitingCount;
    const baseUpcoming = baseline.pagination.totalUpcoming;
    const baseCalledCount = baseline.currentCalled.length;

    // Create 15 waiting entries with sensitive PII & clinical prep notes
    const created: QueueEntryRecord[] = [];
    for (let i = 1; i <= 15; i += 1) {
      const e = await createOrGetQueueEntryFromBookingOrPatient(
        ADMIN_USER,
        {
          queueDate: today,
          walkInName: `سري للغاية مريض ${i}`,
          walkInPhone: `010998877${String(i).padStart(2, '0')}`,
          doctorName: 'د. سليم',
          initialStatus: 'وصل المريض',
        },
        ADMIN_ACTOR,
      );
      await updateQueueClinicalPrep(
        ADMIN_USER,
        e,
        {
          dilationStartedAt: new Date().toISOString(),
          dilationDurationMinutes: 20,
          clinicalPrepNote: `معلومة طبية سرية ${i}`,
        },
        ADMIN_ACTOR,
      );
      created.push(e);
    }

    // Call first patient so current_called increases by 1 and remaining 14 are upcoming
    const calledSalim = await callNextPatientInQueue(ADMIN_USER, created, ADMIN_ACTOR, 'د. سليم', 'priority_then_arrival', {
      cooldownMs: 0,
    });
    expect(calledSalim?.doctorName).toBe('د. سليم');

    // Sign out to simulate anonymous TV screen
    await supabase.auth.signOut();

    // Fetch raw RPC payload to check exact JSON keys
    const { data: rawRpc, error } = await supabase.rpc('get_public_queue_display' as any, {
      _limit: 4,
      _offset: 0,
    });
    expect(error).toBeNull();
    const rawStr = JSON.stringify(rawRpc);
    expect(rawStr).not.toContain('010998877');
    expect(rawStr).not.toContain('معلومة طبية سرية');
    expect(rawStr).not.toContain('dilation');
    expect(rawStr).not.toContain('patient_phone');
    expect(rawStr).not.toContain('patient_code');
    expect(rawStr).not.toContain('booking_id');
    expect(rawStr).toContain('patient_name');

    const page1 = await fetchPublicQueueDisplay({ limit: 4, offset: 0 });
    expect(page1.displayEnabled).toBe(true);
    expect(page1.currentCalled.length).toBe(Math.min(6, baseCalledCount + 1));
    const salimItem = page1.currentCalled.find((item) => item.queueNumber === calledSalim?.queueNumber);
    expect(salimItem?.roomLabel).toBe('عيادة 3');
    expect(salimItem?.patientName).toBe(calledSalim?.patientName);
    expect(page1.upcoming).toHaveLength(4);
    expect(page1.upcoming.every((item) => Boolean(item.patientName))).toBe(true);
    expect(page1.pagination.totalUpcoming).toBe(baseUpcoming + 14);
    // Independent aggregate counts cover ALL waiting entries, NOT just page slice
    expect(page1.stats.waitingCount).toBe(baseWaiting + 15);

    const page2 = await fetchPublicQueueDisplay({ limit: 4, offset: 4 });
    expect(page2.upcoming).toHaveLength(4);
    expect(page2.upcoming[0].queueNumber).not.toBe(page1.upcoming[0].queueNumber);
    expect(page2.stats.waitingCount).toBe(baseWaiting + 15);
  });

  it('deduplicates announcement keys and guarantees Arabic TTS never contains PII', () => {
    const item = {
      queueNumber: 42,
      calledAt: '2026-12-29T10:00:00.000Z',
      callCount: 1,
      doctorName: 'د. سليم',
      roomLabel: 'عيادة 2',
    };
    const key1 = buildTurnAnnouncementKey(item);
    const key2 = buildTurnAnnouncementKey({ ...item });
    const keyRecall = buildTurnAnnouncementKey({ ...item, callCount: 2 });
    expect(key1).toBe(key2);
    expect(keyRecall).not.toBe(key1);

    const text = buildArabicTurnAnnouncementText(item, true);
    expect(text).toContain('42');
    expect(text).toContain('عيادة 2');
    expect(buildArabicTurnAnnouncementText(item, false)).toBe('الدور رقم 42، يرجى التوجه للاستقبال');

    const withName = buildArabicTurnAnnouncementText(
      { ...item, patientName: 'محمد أحمد علي' },
      true,
    );
    expect(withName).toBe('الدور رقم 42، محمد أحمد علي، يرجى التوجه إلى عيادة 2');
    expect(buildArabicTurnAnnouncementText({ ...item, patientName: 'محمد أحمد علي' }, false)).toBe(
      'الدور رقم 42، محمد أحمد علي، يرجى التوجه للاستقبال',
    );
  });

  it('computes expanded statistics including exam duration, stage breakdown, peak hours, and period comparison', async () => {
    const today = cairoTodayStr();
    const baseMs = Date.now() - 45 * 60 * 1000;
    const examStartMs = baseMs + 20 * 60 * 1000;
    const completeMs = examStartMs + 15 * 60 * 1000;

    const e = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        walkInName: 'حالة تقارير',
        walkInPhone: '01055443322',
        doctorName: 'د. رامي',
        initialStatus: 'وصل المريض',
      },
      ADMIN_ACTOR,
    );
    const loaded = (await loadQueueEntries({ queueDate: today })).find((x) => x.id === e.id)!;
    const entryWithTimestamps = {
      ...loaded,
      arrivedAt: new Date(baseMs).toISOString(),
      examStartedAt: new Date(examStartMs).toISOString(),
      completedAt: new Date(completeMs).toISOString(),
      primaryStatus: 'تم إنهاء الزيارة' as const,
      currentStage: 'تم إنهاء الزيارة' as const,
    };

    const currentStats = computeQueueStatistics(
      [entryWithTimestamps],
      [
        {
          id: 'ev-1',
          queueEntryId: entryWithTimestamps.id,
          eventType: 'stage_change',
          fromStage: 'في انتظار الطبيب',
          toStage: 'داخل الكشف',
          toPrimaryStatus: 'وصل المريض',
          actorStaffName: 'موظف',
          isCorrection: false,
          durationFromPreviousSeconds: 1200,
          occurredAt: new Date(examStartMs).toISOString(),
          createdAt: new Date(examStartMs).toISOString(),
        },
      ],
      30,
      today,
    );
    expect(currentStats.averageExamDurationMinutes).toBe(15);
    expect(currentStats.averageVisitDurationMinutes).toBe(35);
    expect(currentStats.byStage?.length).toBeGreaterThan(0);
    expect(currentStats.peakHours?.length).toBe(1);

    const prevStats = computeQueueStatistics([], [], 30, today);
    const comparison = computeQueuePeriodComparison(currentStats, prevStats, today, 'أمس');
    const totalMetric = comparison.metrics.find((m) => m.label === 'إجمالي المرضى');
    expect(totalMetric?.delta).toBe(1);
  });

  it('renders PublicQueueDisplay standalone without PII and shows offline banner retaining last snapshot', async () => {
    const today = cairoTodayStr();
    const e = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        walkInName: 'اسم يجب ألا يظهر',
        walkInPhone: '01511122233',
        doctorName: 'د. نادية',
        roomLabel: 'عيادة 5',
        initialStatus: 'وصل المريض',
      },
      ADMIN_ACTOR,
    );
    await callNextPatientInQueue(ADMIN_USER, [e], ADMIN_ACTOR, 'د. نادية', 'priority_then_arrival', {
      cooldownMs: 0,
    });

    await supabase.auth.signOut();

    render(<PublicQueueDisplay />);
    await waitFor(() => {
      expect(screen.getByTestId('current-called-number').textContent).toContain(`#${e.queueNumber}`);
    });
    expect(screen.getByTestId('current-called-name').textContent).toContain('اسم يجب ألا يظهر');
    expect(document.body.textContent).not.toContain('01511122233');
    expect(document.body.textContent).toContain('عيادة 5');

    // Simulate going offline — banner appears while last valid snapshot stays visible
    await act(async () => {
      Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
      window.dispatchEvent(new Event('offline'));
    });

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('انقطع الاتصال');
    });
    expect(screen.getByTestId('current-called-number').textContent).toContain(`#${e.queueNumber}`);

    Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
    vi.restoreAllMocks();
  });

  it('ships an additive, non-destructive SQL migration locking down anon access', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'drizzle/migrations/0054_patient_queue_display_and_enhancements.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const sqlWithoutComments = sql.replace(/--.*$/gm, '');
    expect(sqlWithoutComments).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sqlWithoutComments).not.toMatch(/\bTRUNCATE\b/i);
    expect(sqlWithoutComments).toMatch(/REVOKE\s+ALL\s+ON\s+TABLE[\s\S]*FROM\s+anon/i);
    expect(sqlWithoutComments).toMatch(/SECURITY\s+DEFINER/i);
    expect(sqlWithoutComments).toMatch(/SET\s+search_path\s*=\s*public/i);
    expect(sqlWithoutComments).toMatch(/get_public_queue_display/);
  });

  it('keeps in-exam/in-investigation patients visible and shows today booked patients after arrived ones without PII', async () => {
    const today = cairoTodayStr();

    const bookedEntry = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        walkInName: 'مريض محجوز سري',
        walkInPhone: '01077665544',
        doctorName: 'د. هاني',
        roomLabel: 'عيادة 4',
        initialStatus: 'تم الحجز',
      },
      ADMIN_ACTOR,
    );

    const arrivedEntry = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        walkInName: 'مريض واصل داخل الكشف',
        walkInPhone: '01077665533',
        doctorName: 'د. هاني',
        roomLabel: 'عيادة 4',
        initialStatus: 'وصل المريض',
      },
      ADMIN_ACTOR,
    );

    const waitingArrived = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        walkInName: 'مريض واصل بالانتظار',
        walkInPhone: '01077665522',
        doctorName: 'د. هاني',
        roomLabel: 'عيادة 4',
        initialStatus: 'وصل المريض',
      },
      ADMIN_ACTOR,
    );

    // Moving patient into داخل الكشف clears is_called to false — must still stay visible on /queue-display
    await updateQueueOperationalStage(ADMIN_USER, arrivedEntry, 'داخل الكشف', ADMIN_ACTOR);

    await supabase.auth.signOut();

    const snapshot = await fetchPublicQueueDisplay({ limit: 50, offset: 0 });
    const serialized = JSON.stringify(snapshot);
    expect(serialized).toContain('مريض محجوز سري');
    expect(serialized).toContain('مريض واصل داخل الكشف');
    expect(serialized).toContain('مريض واصل بالانتظار');
    expect(serialized).not.toContain('010776655');

    const examItem = snapshot.currentCalled.find((item) => item.queueNumber === arrivedEntry.queueNumber);
    expect(examItem).toBeDefined();
    expect(examItem?.patientName).toBe('مريض واصل داخل الكشف');
    expect(examItem?.publicStage).toBe('داخل الكشف');

    const arrivedIdx = snapshot.upcoming.findIndex((item) => item.queueNumber === waitingArrived.queueNumber);
    const bookedIdx = snapshot.upcoming.findIndex((item) => item.queueNumber === bookedEntry.queueNumber);
    expect(arrivedIdx).toBeGreaterThanOrEqual(0);
    expect(bookedIdx).toBeGreaterThan(arrivedIdx);
    expect(snapshot.upcoming[arrivedIdx].patientName).toBe('مريض واصل بالانتظار');
    expect(snapshot.upcoming[bookedIdx].patientName).toBe('مريض محجوز سري');
    expect(snapshot.upcoming[bookedIdx].publicStage).toBe('بانتظار الوصول');
  });

  it('syncs fresh patient_queue_entries written to localStorage across tabs in get_public_queue_display', async () => {
    const today = cairoTodayStr();
    const raw = window.localStorage.getItem('barada_mock_db_v1');
    const parsed = raw ? JSON.parse(raw) : {};
    const existing = Array.isArray(parsed.patient_queue_entries) ? parsed.patient_queue_entries : [];
    const crossTabQueueNumber = 9876;

    parsed.patient_queue_entries = [
      ...existing,
      {
        id: 'cross-tab-entry-9876',
        queue_date: today,
        queue_number: crossTabQueueNumber,
        call_order: crossTabQueueNumber,
        patient_name: 'اسم سري بين التبويبات',
        patient_phone: '01999998888',
        doctor_name: 'د. مزامنة',
        room_label: 'عيادة 9',
        primary_status: 'وصل المريض',
        current_stage: 'في انتظار الطبيب',
        priority_level: 'normal',
        is_called: false,
      },
    ];
    window.localStorage.setItem('barada_mock_db_v1', JSON.stringify(parsed));

    const snapshot = await fetchPublicQueueDisplay({ limit: 50, offset: 0 });
    const syncedItem = snapshot.upcoming.find((item) => item.queueNumber === crossTabQueueNumber);
    expect(syncedItem).toBeDefined();
    expect(syncedItem?.doctorName).toBe('د. مزامنة');
    expect(syncedItem?.patientName).toBe('اسم سري بين التبويبات');
    expect(JSON.stringify(snapshot)).not.toContain('01999998888');
  });

  it('ships additive migration 0055 keeping visibility fixes non-destructive and SECURITY DEFINER', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'drizzle/migrations/0055_fix_public_queue_display_visibility.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const sqlWithoutComments = sql.replace(/--.*$/gm, '');
    expect(sqlWithoutComments).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sqlWithoutComments).not.toMatch(/\bTRUNCATE\b/i);
    expect(sqlWithoutComments).toMatch(/SECURITY\s+DEFINER/i);
    expect(sqlWithoutComments).toMatch(/SET\s+search_path\s*=\s*public/i);
    expect(sqlWithoutComments).toContain('بانتظار الوصول');
    expect(sqlWithoutComments).toContain('داخل الكشف');
  });

  it('ships additive migration 0059 exposing patient_name and active queue entries on public display', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'drizzle/migrations/0059_public_queue_display_sync_and_names.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const sqlWithoutComments = sql.replace(/--.*$/gm, '');
    expect(sqlWithoutComments).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sqlWithoutComments).not.toMatch(/\bTRUNCATE\b/i);
    expect(sqlWithoutComments).toMatch(/SECURITY\s+DEFINER/i);
    expect(sqlWithoutComments).toMatch(/SET\s+search_path\s*=\s*public/i);
    expect(sqlWithoutComments).toContain("'patient_name'");
    expect(sqlWithoutComments).not.toContain("'patient_phone'");
  });

  it('updates PublicQueueDisplay immediately on BroadcastChannel and realtime events with patient name', async () => {
    const today = cairoTodayStr();
    render(<PublicQueueDisplay />);
    await waitFor(() => {
      expect(document.body.textContent).toContain('الأدوار القادمة');
    });

    const added = await createOrGetQueueEntryFromBookingOrPatient(
      ADMIN_USER,
      {
        queueDate: today,
        walkInName: 'مريض فوري مباشر',
        walkInPhone: '01044332211',
        doctorName: 'د. فوري',
        roomLabel: 'عيادة 7',
        initialStatus: 'وصل المريض',
      },
      ADMIN_ACTOR,
    );

    await waitFor(() => {
      expect(document.body.textContent).toContain('مريض فوري مباشر');
      expect(document.body.textContent).toContain(`#${added.queueNumber}`);
    });
    expect(document.body.textContent).not.toContain('01044332211');
  });

  it('strips sensitive fields in preview bridge and displays bridged entries even when tab localStorage is empty', async () => {
    const today = cairoTodayStr();
    const cleaned = sanitizeEntryForBridge({
      id: 'bridge-test-1',
      queue_date: today,
      queue_number: 77,
      call_order: 77,
      patient_name: 'محمود أحمد عبر الجسر',
      patient_phone: '01099991111',
      patient_code: 'PAT-999',
      booking_id: 'bk-secret-1',
      clinical_prep_note: 'قطرة توسيع',
      doctor_name: 'د. أحمد برادة',
      room_label: 'عيادة 1',
      primary_status: 'وصل المريض',
      current_stage: 'في انتظار الطبيب',
      priority_level: 'normal',
      is_called: false,
    });
    expect(cleaned).not.toBeNull();
    const cleanedJson = JSON.stringify(cleaned);
    expect(cleanedJson).toContain('محمود أحمد عبر الجسر');
    expect(cleanedJson).not.toContain('01099991111');
    expect(cleanedJson).not.toContain('PAT-999');
    expect(cleanedJson).not.toContain('bk-secret-1');
    expect(cleanedJson).not.toContain('قطرة توسيع');

    // Simulate top-level /queue-display tab with completely empty local DB
    const { data, error } = await supabase.rpc('get_public_queue_display' as any, {
      _limit: 8,
      _offset: 0,
      _bridge_entries: [cleaned],
      _bridge_settings: {
        display_enabled: true,
        display_show_doctor: true,
        display_show_room: true,
        display_show_stage: true,
        doctor_rooms: { 'د. أحمد برادة': 'عيادة 1' },
      },
    });
    expect(error).toBeNull();
    const payload = data as any;
    expect(payload.stats.waiting_count).toBe(1);
    expect(payload.upcoming).toHaveLength(1);
    expect(payload.upcoming[0].patient_name).toBe('محمود أحمد عبر الجسر');
    expect(payload.upcoming[0].queue_number).toBe(77);
  });
});
