// Pure types, analytics, tracking-stage helpers, alerts, reports, and safe exports
// for the enhanced Surgery Operations Register.
import DOMPurify from 'dompurify';
import type { PatientDemographicSummary } from './operationsPatientLink';
import { resolveOperationDisplayDemographics } from './operationsPatientLink';

export type LegacyOperationStatus = 'pending' | 'confirmed' | 'cancelled';

export type OperationTrackingStage =
  | 'registered'
  | 'awaiting_confirmation'
  | 'confirmed'
  | 'performed'
  | 'followup'
  | 'completed'
  | 'postponed'
  | 'cancelled';

export type OperationAuditAction =
  | 'created'
  | 'updated'
  | 'status_changed'
  | 'stage_changed'
  | 'postponed'
  | 'cancelled'
  | 'followup_updated'
  | 'reminder_sent'
  | 'deleted';

export interface OperationRecordLike {
  id: number;
  dbId?: string;
  patientId?: string;
  patientName: string;
  patientPhone: string;
  patientPhone2?: string;
  patientEmail?: string;
  patientAge?: number;
  doctorName: string;
  surgeryType: string;
  eyeSide?: 'right' | 'left' | 'both';
  date: string;
  cost: number;
  reminderSent: boolean;
  status: LegacyOperationStatus;
  notes?: string;
  contractingCompanyId?: number;
  branchId?: string;
  branchName?: string;
  trackingStage?: OperationTrackingStage;
  statusReason?: string;
  postponedFromDate?: string;
  performedAt?: string;
  completedAt?: string;
  followupDate?: string;
  followupNotes?: string;
  adminNotes?: string;
  createdByUserId?: string;
  createdByName?: string;
  updatedByUserId?: string;
  updatedByName?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface OperationAuditLogEntry {
  id: string;
  operationId?: string | null;
  patientId?: string | null;
  patientName?: string | null;
  surgeryType?: string | null;
  actorUserId?: string | null;
  actorName: string;
  action: OperationAuditAction;
  summary: string;
  reason?: string | null;
  previousValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  createdAt: string;
}

export const OPERATION_STATUS_LABELS: Record<LegacyOperationStatus, string> = {
  pending: 'مجدولة',
  confirmed: 'مؤكدة / ناجحة',
  cancelled: 'ملغاة',
};

export const OPERATION_TRACKING_STAGE_LABELS: Record<OperationTrackingStage, string> = {
  registered: 'تم تسجيل العملية',
  awaiting_confirmation: 'بانتظار التأكيد',
  confirmed: 'مؤكدة',
  performed: 'تم إجراء العملية',
  followup: 'متابعة ما بعد العملية',
  completed: 'مكتملة',
  postponed: 'مؤجلة',
  cancelled: 'ملغاة',
};

export const OPERATION_TRACKING_STAGE_ORDER: OperationTrackingStage[] = [
  'registered',
  'awaiting_confirmation',
  'confirmed',
  'performed',
  'followup',
  'completed',
  'postponed',
  'cancelled',
];

export const OPERATION_EYE_LABELS: Record<'right' | 'left' | 'both', string> = {
  right: 'العين اليمنى',
  left: 'العين اليسرى',
  both: 'العينين',
};

export const OPERATION_AUDIT_ACTION_LABELS: Record<OperationAuditAction, string> = {
  created: 'إضافة عملية',
  updated: 'تعديل بيانات',
  status_changed: 'تغيير الحالة',
  stage_changed: 'تغيير المرحلة',
  postponed: 'تأجيل العملية',
  cancelled: 'إلغاء العملية',
  followup_updated: 'تحديث المتابعة',
  reminder_sent: 'إرسال تذكير',
  deleted: 'حذف العملية',
};

export const OPERATION_FIELD_LABELS: Record<string, string> = {
  patient_name: 'اسم المريض',
  patient_phone: 'الهاتف',
  patient_phone2: 'الهاتف 2',
  patient_age: 'السن',
  doctor_name: 'الطبيب',
  surgery_type: 'نوع العملية',
  eye_side: 'العين',
  date: 'التاريخ',
  cost: 'التكلفة',
  status: 'الحالة',
  tracking_stage: 'مرحلة المتابعة',
  status_reason: 'السبب',
  postponed_from_date: 'التاريخ السابق قبل التأجيل',
  followup_date: 'موعد المتابعة',
  followup_notes: 'ملاحظات المتابعة',
  notes: 'ملاحظات طبية',
  admin_notes: 'ملاحظات إدارية',
  contracting_company_id: 'جهة التعاقد',
  reminder_sent: 'تم إرسال التذكير',
};

/**
 * Derives the display tracking stage without mutating legacy rows.
 * Existing records with no explicit tracking_stage map safely from their legacy status.
 */
export function resolveEffectiveTrackingStage(
  op: Pick<OperationRecordLike, 'status' | 'trackingStage'>,
): OperationTrackingStage {
  if (op.trackingStage && op.trackingStage in OPERATION_TRACKING_STAGE_LABELS) {
    return op.trackingStage;
  }
  if (op.status === 'confirmed') return 'confirmed';
  if (op.status === 'cancelled') return 'cancelled';
  return 'awaiting_confirmation';
}

/**
 * Maps a tracking stage to its compatible legacy status value ('pending' | 'confirmed' | 'cancelled').
 */
export function deriveLegacyStatusFromStage(stage: OperationTrackingStage): LegacyOperationStatus {
  if (stage === 'cancelled') return 'cancelled';
  if (stage === 'confirmed' || stage === 'performed' || stage === 'followup' || stage === 'completed') {
    return 'confirmed';
  }
  return 'pending';
}

export function getLocalTodayIso(referenceDate: Date = new Date()): string {
  const y = referenceDate.getFullYear();
  const m = String(referenceDate.getMonth() + 1).padStart(2, '0');
  const d = String(referenceDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + days);
  return getLocalTodayIso(dt);
}

export interface OperationStats {
  total: number;
  confirmed: number;
  pending: number;
  cancelled: number;
  completed: number;
  postponed: number;
  totalCost: number;
  confirmedCost: number;
  averageCost: number;
}

export function computeOperationStats(ops: OperationRecordLike[]): OperationStats {
  let confirmed = 0;
  let pending = 0;
  let cancelled = 0;
  let completed = 0;
  let postponed = 0;
  let totalCost = 0;
  let confirmedCost = 0;

  for (const op of ops) {
    const cost = Number(op.cost) || 0;
    const stage = resolveEffectiveTrackingStage(op);
    if (op.status === 'confirmed') {
      confirmed += 1;
      confirmedCost += cost;
    } else if (op.status === 'cancelled') {
      cancelled += 1;
    } else {
      pending += 1;
    }
    if (stage === 'completed' || stage === 'performed') {
      completed += 1;
    }
    if (stage === 'postponed') {
      postponed += 1;
    }
    if (op.status !== 'cancelled') {
      totalCost += cost;
    }
  }

  const activeCount = ops.length - cancelled;
  return {
    total: ops.length,
    confirmed,
    pending,
    cancelled,
    completed,
    postponed,
    totalCost,
    confirmedCost,
    averageCost: activeCount > 0 ? Math.round(totalCost / activeCount) : 0,
  };
}

export type OperationAlertKind =
  | 'upcoming_24h'
  | 'awaiting_confirmation'
  | 'postponed'
  | 'needs_status_update'
  | 'followup_due'
  | 'incomplete_data';

export interface OperationAlertBuckets {
  upcoming_24h: OperationRecordLike[];
  awaiting_confirmation: OperationRecordLike[];
  postponed: OperationRecordLike[];
  needs_status_update: OperationRecordLike[];
  followup_due: OperationRecordLike[];
  incomplete_data: OperationRecordLike[];
}

export function getOperationMissingFields(
  op: OperationRecordLike,
  linkedPatientsById: Record<string, PatientDemographicSummary>,
): string[] {
  const missing: string[] = [];
  const resolved = resolveOperationDisplayDemographics(op, linkedPatientsById);
  if (!op.eyeSide) missing.push('العين');
  if (resolved.patientAge === undefined || resolved.patientAge === null) missing.push('السن');
  if (!op.patientId) missing.push('ربط ملف المريض');
  if (!op.cost || op.cost <= 0) missing.push('التكلفة');
  return missing;
}

export function computeOperationAlerts(
  ops: OperationRecordLike[],
  linkedPatientsById: Record<string, PatientDemographicSummary>,
  todayIso: string = getLocalTodayIso(),
): OperationAlertBuckets {
  const tomorrowIso = addDaysIso(todayIso, 1);
  const buckets: OperationAlertBuckets = {
    upcoming_24h: [],
    awaiting_confirmation: [],
    postponed: [],
    needs_status_update: [],
    followup_due: [],
    incomplete_data: [],
  };

  for (const op of ops) {
    const stage = resolveEffectiveTrackingStage(op);
    if (op.status === 'cancelled' || stage === 'cancelled') continue;

    if (stage === 'postponed') {
      buckets.postponed.push(op);
    }

    if (
      stage !== 'completed' &&
      stage !== 'performed' &&
      stage !== 'followup' &&
      op.date >= todayIso &&
      op.date <= tomorrowIso
    ) {
      buckets.upcoming_24h.push(op);
    }

    if (op.status === 'pending' && stage !== 'postponed') {
      buckets.awaiting_confirmation.push(op);
    }

    if (
      op.date &&
      op.date < todayIso &&
      op.status === 'pending' &&
      stage !== 'postponed' &&
      stage !== 'completed'
    ) {
      buckets.needs_status_update.push(op);
    }

    if (
      stage === 'followup' ||
      (stage === 'performed' && (!op.followupDate || op.followupDate <= tomorrowIso)) ||
      (Boolean(op.followupDate) && op.followupDate! <= tomorrowIso && stage !== 'completed')
    ) {
      buckets.followup_due.push(op);
    }

    if (getOperationMissingFields(op, linkedPatientsById).length > 0) {
      buckets.incomplete_data.push(op);
    }
  }

  return buckets;
}

export interface OperationReportRow {
  key: string;
  label: string;
  count: number;
  confirmed: number;
  pending: number;
  cancelled: number;
  completed: number;
  totalCost: number;
}

export interface OperationReportsBundle {
  byDay: OperationReportRow[];
  byMonth: OperationReportRow[];
  byYear: OperationReportRow[];
  byDoctor: OperationReportRow[];
  bySurgeryType: OperationReportRow[];
  byContracting: OperationReportRow[];
  byStatus: OperationReportRow[];
  byEye: OperationReportRow[];
  financial: {
    totalActiveCost: number;
    confirmedCost: number;
    pendingCost: number;
    cancelledCost: number;
    privateCost: number;
    contractedCost: number;
    averageActiveCost: number;
    activeCount: number;
  };
}

function aggregateByKey(
  ops: OperationRecordLike[],
  getKeyAndLabel: (op: OperationRecordLike) => { key: string; label: string },
  sortMode: 'count' | 'key_desc' = 'count',
): OperationReportRow[] {
  const map = new Map<string, OperationReportRow>();
  for (const op of ops) {
    const { key, label } = getKeyAndLabel(op);
    let entry = map.get(key);
    if (!entry) {
      entry = {
        key,
        label,
        count: 0,
        confirmed: 0,
        pending: 0,
        cancelled: 0,
        completed: 0,
        totalCost: 0,
      };
      map.set(key, entry);
    }
    entry.count += 1;
    const cost = Number(op.cost) || 0;
    const stage = resolveEffectiveTrackingStage(op);
    if (op.status === 'confirmed') entry.confirmed += 1;
    else if (op.status === 'cancelled') entry.cancelled += 1;
    else entry.pending += 1;
    if (stage === 'completed' || stage === 'performed') entry.completed += 1;
    if (op.status !== 'cancelled') entry.totalCost += cost;
  }

  const list = Array.from(map.values());
  if (sortMode === 'key_desc') {
    return list.sort((a, b) => b.key.localeCompare(a.key));
  }
  return list.sort((a, b) => b.count - a.count || b.totalCost - a.totalCost);
}

export function computeOperationReports(
  ops: OperationRecordLike[],
  contractingList: { id: number; name: string }[],
): OperationReportsBundle {
  const companyMap = new Map(contractingList.map((c) => [c.id, c.name]));

  let confirmedCost = 0;
  let pendingCost = 0;
  let cancelledCost = 0;
  let privateCost = 0;
  let contractedCost = 0;
  let activeCount = 0;

  for (const op of ops) {
    const cost = Number(op.cost) || 0;
    if (op.status === 'cancelled') {
      cancelledCost += cost;
      continue;
    }
    activeCount += 1;
    if (op.status === 'confirmed') confirmedCost += cost;
    else pendingCost += cost;
    if (op.contractingCompanyId) contractedCost += cost;
    else privateCost += cost;
  }

  const totalActiveCost = confirmedCost + pendingCost;

  return {
    byDay: aggregateByKey(ops, (op) => ({ key: op.date || 'غير محدد', label: op.date || 'غير محدد' }), 'key_desc'),
    byMonth: aggregateByKey(
      ops,
      (op) => {
        const m = op.date && op.date.length >= 7 ? op.date.slice(0, 7) : 'غير محدد';
        return { key: m, label: m };
      },
      'key_desc',
    ),
    byYear: aggregateByKey(
      ops,
      (op) => {
        const y = op.date && op.date.length >= 4 ? op.date.slice(0, 4) : 'غير محدد';
        return { key: y, label: y };
      },
      'key_desc',
    ),
    byDoctor: aggregateByKey(ops, (op) => ({
      key: op.doctorName || 'غير محدد',
      label: op.doctorName || 'غير محدد',
    })),
    bySurgeryType: aggregateByKey(ops, (op) => ({
      key: op.surgeryType || 'غير محدد',
      label: op.surgeryType || 'غير محدد',
    })),
    byContracting: aggregateByKey(ops, (op) => {
      if (!op.contractingCompanyId) return { key: 'private', label: 'حساب خاص' };
      const name = companyMap.get(op.contractingCompanyId) || `تعاقد #${op.contractingCompanyId}`;
      return { key: String(op.contractingCompanyId), label: name };
    }),
    byStatus: aggregateByKey(ops, (op) => ({
      key: op.status,
      label: OPERATION_STATUS_LABELS[op.status] || op.status,
    })),
    byEye: aggregateByKey(ops, (op) => ({
      key: op.eyeSide || 'unspecified',
      label: op.eyeSide ? OPERATION_EYE_LABELS[op.eyeSide] : 'غير محددة',
    })),
    financial: {
      totalActiveCost,
      confirmedCost,
      pendingCost,
      cancelledCost,
      privateCost,
      contractedCost,
      averageActiveCost: activeCount > 0 ? Math.round(totalActiveCost / activeCount) : 0,
      activeCount,
    },
  };
}

/**
 * Neutralizes spreadsheet formula prefixes (=, +, -, @, tab, CR) inside exported cells
 * while keeping numeric cells intact.
 */
export function sanitizeSpreadsheetCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    return `'${text}`;
  }
  return text;
}

export function exportOperationsToExcel(
  filename: string,
  title: string,
  headers: string[],
  rows: (string | number | null | undefined)[][],
): void {
  const esc = (v: unknown) =>
    DOMPurify.sanitize(String(v ?? ''), { ALLOWED_TAGS: [], ALLOWED_ATTR: [] });
  const cleanTitle = esc(title);
  const thead = `<tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>`;
  const tbody = rows
    .map(
      (r) =>
        `<tr>${r
          .map((c) => `<td>${esc(sanitizeSpreadsheetCell(c))}</td>`)
          .join('')}</tr>`,
    )
    .join('');
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" lang="ar" dir="rtl"><head><meta charset="utf-8" /><title>${cleanTitle}</title></head><body><h3>${cleanTitle}</h3><table border="1"><thead>${thead}</thead><tbody>${tbody}</tbody></table></body></html>`;
  const blob = new Blob(['\uFEFF' + html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.xls`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function buildOperationReportTableHtml(
  headers: string[],
  rows: (string | number | null | undefined)[][],
  summaryLine?: string,
): string {
  const esc = (v: unknown) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const summaryHtml = summaryLine ? `<p style="margin:0 0 10px 0;font-weight:700;">${esc(summaryLine)}</p>` : '';
  return `${summaryHtml}<table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c ?? '-')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

export function formatOperationAuditValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (key === 'status' && typeof value === 'string') {
    return OPERATION_STATUS_LABELS[value as LegacyOperationStatus] || value;
  }
  if (key === 'tracking_stage' && typeof value === 'string') {
    return OPERATION_TRACKING_STAGE_LABELS[value as OperationTrackingStage] || value;
  }
  if (key === 'eye_side' && typeof value === 'string') {
    return OPERATION_EYE_LABELS[value as 'right' | 'left' | 'both'] || value;
  }
  if (key === 'reminder_sent') {
    return value ? 'نعم' : 'لا';
  }
  if (key === 'cost') {
    return `${Number(value) || 0} ج.م`;
  }
  return String(value);
}

export function diffOperationValues(
  previous: Record<string, unknown> | null | undefined,
  next: Record<string, unknown> | null | undefined,
): Array<{ field: string; label: string; before: string; after: string }> {
  const prevObj = previous || {};
  const nextObj = next || {};
  const keys = Array.from(new Set([...Object.keys(prevObj), ...Object.keys(nextObj)]));
  const diffs: Array<{ field: string; label: string; before: string; after: string }> = [];
  for (const key of keys) {
    if (key === 'updated_at' || key === 'created_at' || key === 'id' || key === 'updated_by_user_id' || key === 'created_by_user_id' || key === 'updated_by_name' || key === 'created_by_name') {
      continue;
    }
    const beforeRaw = prevObj[key];
    const afterRaw = nextObj[key];
    if (JSON.stringify(beforeRaw ?? null) === JSON.stringify(afterRaw ?? null)) continue;
    diffs.push({
      field: key,
      label: OPERATION_FIELD_LABELS[key] || key,
      before: formatOperationAuditValue(key, beforeRaw),
      after: formatOperationAuditValue(key, afterRaw),
    });
  }
  return diffs;
}
