import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMockSupabaseClient } from '@/integrations/supabase/mockClient';

const mockHolder = vi.hoisted(() => ({
  client: null as any,
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: new Proxy(
    {},
    {
      get(_target, prop) {
        return mockHolder.client[prop];
      },
    },
  ),
}));

import {
  createOperation,
  deleteOperation,
  listOperationAuditLogs,
  mapOperationRow,
  setOperationFields,
  updateOperation,
  updateOperationTracking,
} from '@/barada/clinicRecords';
import {
  buildOperationReportTableHtml,
  computeOperationAlerts,
  computeOperationReports,
  computeOperationStats,
  deriveLegacyStatusFromStage,
  diffOperationValues,
  resolveEffectiveTrackingStage,
  sanitizeSpreadsheetCell,
  type OperationRecordLike,
} from '@/barada/operationsRegisterHelpers';
import {
  canAccessSection,
  canLookupOperationPatientDemographics,
  hasOperationPermission,
} from '@/barada/permissions';

const makeOp = (overrides: Partial<OperationRecordLike> = {}): OperationRecordLike => ({
  id: 1,
  dbId: 'op-1',
  patientName: 'أحمد محمود',
  patientPhone: '01012345678',
  doctorName: 'د. أحمد برادة',
  surgeryType: 'مياه بيضاء',
  eyeSide: 'right',
  date: '2026-12-20',
  cost: 12000,
  reminderSent: false,
  status: 'pending',
  ...overrides,
});

describe('Surgery Operations Register — Pure Helpers & Security', () => {
  it('resolves effective tracking stage without altering legacy status rows', () => {
    expect(resolveEffectiveTrackingStage({ status: 'pending' })).toBe('awaiting_confirmation');
    expect(resolveEffectiveTrackingStage({ status: 'confirmed' })).toBe('confirmed');
    expect(resolveEffectiveTrackingStage({ status: 'cancelled' })).toBe('cancelled');
    expect(resolveEffectiveTrackingStage({ status: 'confirmed', trackingStage: 'completed' })).toBe('completed');
    expect(resolveEffectiveTrackingStage({ status: 'pending', trackingStage: 'postponed' })).toBe('postponed');

    expect(deriveLegacyStatusFromStage('registered')).toBe('pending');
    expect(deriveLegacyStatusFromStage('awaiting_confirmation')).toBe('pending');
    expect(deriveLegacyStatusFromStage('postponed')).toBe('pending');
    expect(deriveLegacyStatusFromStage('confirmed')).toBe('confirmed');
    expect(deriveLegacyStatusFromStage('performed')).toBe('confirmed');
    expect(deriveLegacyStatusFromStage('followup')).toBe('confirmed');
    expect(deriveLegacyStatusFromStage('completed')).toBe('confirmed');
    expect(deriveLegacyStatusFromStage('cancelled')).toBe('cancelled');
  });

  it('computes KPI stats accurately excluding cancelled operations from total active cost', () => {
    const ops: OperationRecordLike[] = [
      makeOp({ id: 1, status: 'pending', cost: 5000 }),
      makeOp({ id: 2, status: 'confirmed', cost: 10000 }),
      makeOp({ id: 3, status: 'confirmed', trackingStage: 'performed', cost: 8000 }),
      makeOp({ id: 4, status: 'confirmed', trackingStage: 'completed', cost: 7000 }),
      makeOp({ id: 5, status: 'cancelled', cost: 99000 }),
    ];
    const stats = computeOperationStats(ops);
    expect(stats.total).toBe(5);
    expect(stats.pending).toBe(1);
    expect(stats.confirmed).toBe(3);
    expect(stats.cancelled).toBe(1);
    expect(stats.completed).toBe(2);
    expect(stats.totalCost).toBe(30000);
  });

  it('computes all 6 smart alert buckets accurately', () => {
    const ops: OperationRecordLike[] = [
      makeOp({ id: 1, date: '2026-12-21', status: 'confirmed' }), // upcoming_24h
      makeOp({ id: 2, date: '2026-12-25', status: 'pending', trackingStage: 'awaiting_confirmation' }), // awaiting_confirmation
      makeOp({ id: 3, date: '2026-12-28', status: 'pending', trackingStage: 'postponed' }), // postponed
      makeOp({ id: 4, date: '2026-12-10', status: 'pending' }), // needs_status_update
      makeOp({ id: 5, date: '2026-12-12', status: 'confirmed', trackingStage: 'performed', followupDate: '2026-12-19' }), // followup_due
      makeOp({ id: 6, date: '2026-12-26', status: 'confirmed', eyeSide: undefined, cost: 0, patientPhone: '' }), // incomplete_data
    ];

    const alerts = computeOperationAlerts(ops, {}, '2026-12-20');
    expect(alerts.upcoming_24h.map((o) => o.id)).toContain(1);
    expect(alerts.awaiting_confirmation.map((o) => o.id)).toContain(2);
    expect(alerts.postponed.map((o) => o.id)).toContain(3);
    expect(alerts.needs_status_update.map((o) => o.id)).toContain(4);
    expect(alerts.followup_due.map((o) => o.id)).toContain(5);
    expect(alerts.incomplete_data.map((o) => o.id)).toContain(6);
  });

  it('computes daily, monthly, yearly, doctor, surgery, contracting, status, eye, and financial reports', () => {
    const ops: OperationRecordLike[] = [
      makeOp({ id: 1, date: '2026-11-10', doctorName: 'د. سارة', surgeryType: 'ليزك', eyeSide: 'both', cost: 10000, status: 'confirmed', contractingCompanyId: 1 }),
      makeOp({ id: 2, date: '2026-11-10', doctorName: 'د. سارة', surgeryType: 'مياه بيضاء', eyeSide: 'right', cost: 14000, status: 'pending', contractingCompanyId: undefined }),
      makeOp({ id: 3, date: '2026-12-01', doctorName: 'د. علي', surgeryType: 'مياه بيضاء', eyeSide: 'left', cost: 20000, status: 'cancelled', contractingCompanyId: 1 }),
    ];
    const report = computeOperationReports(ops, [{ id: 1, name: 'شركة النور' }]);
    expect(report.byDay).toHaveLength(2);
    expect(report.byMonth).toHaveLength(2);
    expect(report.byYear).toHaveLength(1);
    expect(report.byDoctor.find((r) => r.label === 'د. سارة')?.count).toBe(2);
    expect(report.bySurgeryType.find((r) => r.label === 'مياه بيضاء')?.count).toBe(2);
    expect(report.byContracting.find((r) => r.label === 'شركة النور')?.count).toBe(2);
    expect(report.byContracting.find((r) => r.label === 'حساب خاص')?.count).toBe(1);
    expect(report.byStatus.find((r) => r.key === 'cancelled')?.count).toBe(1);
    expect(report.byEye.find((r) => r.key === 'both')?.count).toBe(1);
    expect(report.financial.totalActiveCost).toBe(24000);
    expect(report.financial.confirmedCost).toBe(10000);
    expect(report.financial.contractedCost).toBe(10000);
    expect(report.financial.privateCost).toBe(14000);
    expect(report.financial.averageActiveCost).toBe(12000);
  });

  it('neutralizes spreadsheet formula injection and escapes report HTML', () => {
    expect(sanitizeSpreadsheetCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(sanitizeSpreadsheetCell('+12345')).toBe("'+12345");
    expect(sanitizeSpreadsheetCell('-100')).toBe("'-100");
    expect(sanitizeSpreadsheetCell('@cmd')).toBe("'@cmd");
    expect(sanitizeSpreadsheetCell('أحمد علي')).toBe('أحمد علي');

    const html = buildOperationReportTableHtml(
      ['المريض', 'ملاحظة'],
      [['<script>alert(1)</script>', '<b>hi</b>']],
      'ملخص <img src=x onerror=alert(1)>',
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
  });

  it('diffs operation audit values meaningfully', () => {
    const diffs = diffOperationValues(
      { cost: 10000, status: 'pending', date: '2026-12-20' },
      { cost: 12000, status: 'confirmed', date: '2026-12-20' },
    );
    expect(diffs.map((d) => d.field)).toEqual(['cost', 'status']);
  });
});

describe('Surgery Operations Register — Backward-Compatible Permissions', () => {
  it('grants admin full access including delete and audit', () => {
    const admin = { role: 'admin' as const, permissions: [] };
    expect(canAccessSection(admin, 'operations')).toBe(true);
    expect(hasOperationPermission(admin, 'operations_delete')).toBe(true);
    expect(hasOperationPermission(admin, 'operations_view_audit')).toBe(true);
    expect(hasOperationPermission(admin, 'operations_view_costs')).toBe(true);
  });

  it('preserves legacy manage_operations access without silently granting delete or audit', () => {
    const legacyStaff = { role: 'staff' as const, permissions: ['manage_operations'] };
    expect(canAccessSection(legacyStaff, 'operations')).toBe(true);
    expect(hasOperationPermission(legacyStaff, 'operations_view')).toBe(true);
    expect(hasOperationPermission(legacyStaff, 'operations_create')).toBe(true);
    expect(hasOperationPermission(legacyStaff, 'operations_edit')).toBe(true);
    expect(hasOperationPermission(legacyStaff, 'operations_change_status')).toBe(true);
    expect(hasOperationPermission(legacyStaff, 'operations_view_costs')).toBe(true);
    expect(hasOperationPermission(legacyStaff, 'operations_view_reports')).toBe(true);
    expect(hasOperationPermission(legacyStaff, 'operations_export_reports')).toBe(true);
    expect(hasOperationPermission(legacyStaff, 'operations_delete')).toBe(false);
    expect(hasOperationPermission(legacyStaff, 'operations_view_audit')).toBe(false);
    expect(canLookupOperationPatientDemographics(legacyStaff)).toBe(true);
  });

  it('honors legacy view_audit_log and granular-only staff permissions', () => {
    const auditStaff = { role: 'staff' as const, permissions: ['operations_view', 'view_audit_log'] };
    expect(canAccessSection(auditStaff, 'operations')).toBe(true);
    expect(hasOperationPermission(auditStaff, 'operations_view_audit')).toBe(true);
    expect(hasOperationPermission(auditStaff, 'operations_create')).toBe(false);
    expect(hasOperationPermission(auditStaff, 'operations_view_costs')).toBe(false);
    expect(canLookupOperationPatientDemographics(auditStaff)).toBe(true);

    const noPermStaff = { role: 'staff' as const, permissions: ['manage_doctors'] };
    expect(canAccessSection(noPermStaff, 'operations')).toBe(false);
    expect(hasOperationPermission(noPermStaff, 'operations_view')).toBe(false);
  });
});

describe('Surgery Operations Register — Database CRUD & Audit Log Flow', () => {
  beforeEach(() => {
    mockHolder.client = createMockSupabaseClient();
    vi.spyOn(window, 'alert').mockImplementation(() => {});
  });

  it('records immutable audit logs across create, update, status, postpone, cancel, followup, and delete', async () => {
    const actor = { userId: 'staff-uuid-1', name: 'د. محمد' };

    const created = await createOperation(
      {
        patientName: 'سارة علي',
        patientPhone: '01099998888',
        doctorName: 'د. أحمد برادة',
        surgeryType: 'ليزك',
        eyeSide: 'both',
        date: '2026-12-20',
        cost: 15000,
        status: 'pending',
        reminderSent: false,
        adminNotes: 'تنسيق مبدئي',
      },
      actor,
    );
    expect(created).toBeTruthy();
    if (!created) throw new Error('expected operation to be created');
    const opId = created.dbId as string;

    const updated = await updateOperation(
      opId,
      {
        patientName: 'سارة علي',
        patientPhone: '01099998888',
        doctorName: 'د. أحمد برادة',
        surgeryType: 'ليزك',
        eyeSide: 'both',
        date: '2026-12-20',
        cost: 16500,
        notes: 'فحص مكتمل',
        adminNotes: 'تم اعتماد التكلفة',
      },
      actor,
    );
    expect(updated).toBe(true);

    const statusOk = await setOperationFields(opId, { status: 'confirmed' }, actor);
    expect(statusOk).toBe(true);

    const postponed = await updateOperationTracking(
      opId,
      {
        trackingStage: 'postponed',
        status: 'pending',
        newDate: '2026-12-29',
        reason: 'طلب المريض التأجيل',
        previousOperation: {
          patientName: 'سارة علي',
          surgeryType: 'ليزك',
          date: '2026-12-20',
          status: 'confirmed',
          trackingStage: 'registered',
        },
      },
      actor,
    );
    expect(postponed?.postponedFromDate).toBe('2026-12-20');
    expect(postponed?.date).toBe('2026-12-29');

    const followup = await updateOperationTracking(
      opId,
      {
        trackingStage: 'followup',
        status: 'confirmed',
        followupDate: '2027-01-05',
        followupNotes: 'متابعة أسبوع بعد العملية',
        previousOperation: {
          patientName: 'سارة علي',
          surgeryType: 'ليزك',
          date: '2026-12-29',
          status: 'pending',
          trackingStage: 'postponed',
        },
      },
      actor,
    );
    expect(followup?.followupDate).toBe('2027-01-05');

    const cancelled = await updateOperationTracking(
      opId,
      {
        trackingStage: 'cancelled',
        status: 'cancelled',
        reason: 'إلغاء بناءً على قرار الطبيب',
        previousOperation: {
          patientName: 'سارة علي',
          surgeryType: 'ليزك',
          date: '2026-12-29',
          status: 'confirmed',
          trackingStage: 'followup',
        },
      },
      actor,
    );
    expect(cancelled?.status).toBe('cancelled');
    expect(cancelled?.statusReason).toBe('إلغاء بناءً على قرار الطبيب');

    const deleted = await deleteOperation(opId, actor);
    expect(deleted).toBe(true);

    // Wait one microtask flush for non-blocking audit inserts
    await new Promise((r) => setTimeout(r, 20));
    const logs = await listOperationAuditLogs({ operationId: opId });
    const actions = logs.entries.map((e) => e.action);
    expect(actions).toContain('created');
    expect(actions).toContain('updated');
    expect(actions).toContain('status_changed');
    expect(actions).toContain('postponed');
    expect(actions).toContain('followup_updated');
    expect(actions).toContain('cancelled');
    expect(actions).toContain('deleted');
    expect(logs.entries.find((e) => e.action === 'postponed')?.reason).toBe('طلب المريض التأجيل');
    expect(logs.entries.find((e) => e.action === 'cancelled')?.reason).toBe('إلغاء بناءً على قرار الطبيب');
  });

  it('maps extended optional columns cleanly in mapOperationRow while keeping legacy rows safe', () => {
    const legacy = mapOperationRow({
      id: '11111111-1111-4111-8111-111111111111',
      patient_name: 'مريض قديم',
      patient_phone: '01011112222',
      doctor_name: 'د. أحمد',
      surgery_type: 'مياه بيضاء',
      date: '2026-12-01',
      cost: 5000,
      status: 'confirmed',
    });
    expect(legacy.trackingStage).toBeUndefined();
    expect(legacy.status).toBe('confirmed');
    expect(legacy.followupDate).toBeUndefined();
  });
});

describe('Migration 0062 & Backup Compatibility Static Audit', () => {
  it('defines additive-only schema changes, immutable audit trigger, RLS, and stays backup-compatible', () => {
    const sqlPath = path.resolve(process.cwd(), 'drizzle/migrations/0062_operations_register_enhancements.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).not.toMatch(/DROP\s+TABLE/i);
    expect(sql).not.toMatch(/TRUNCATE/i);
    expect(sql).toContain('ALTER TABLE public.operations');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.operation_audit_logs');
    expect(sql).toContain('has_operation_permission');
    expect(sql).toContain('trg_protect_operation_audit_immutability');
    expect(sql).toContain('REVOKE UPDATE, DELETE ON public.operation_audit_logs');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
  });
});
