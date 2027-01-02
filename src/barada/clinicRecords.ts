// Surgery operations and visitor messages (complaints / suggestions) live in the database so
// every staff device sees the same list and the daily backup includes them. Before this, both
// were kept only in the browser that created them.
import { supabase } from '@/integrations/supabase/client';
import type {
  OperationAuditAction,
  OperationAuditLogEntry,
  OperationTrackingStage,
} from './operationsRegisterHelpers';
import {
  OPERATION_STATUS_LABELS,
  OPERATION_TRACKING_STAGE_LABELS,
  deriveLegacyStatusFromStage,
} from './operationsRegisterHelpers';

const OPS_IMPORTED_KEY = 'barada_operations_imported_v1';
const COMPLAINTS_IMPORTED_KEY = 'barada_complaints_imported_v1';

/** Same numeric id the screens have always used for database rows. */
export const numericId = (uuid: string) => parseInt(String(uuid).slice(-8), 16) || Date.now();

export interface OperationAuditActor {
  userId?: string | null;
  name?: string | null;
}

const isMissingSchemaObjectError = (error: any): boolean => {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  return (
    code === '42703' ||
    code === '42P01' ||
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    /schema cache|does not exist|could not find the .* column/i.test(msg)
  );
};

export const mapOperationRow = (o: any) => ({
  id: numericId(o.id),
  dbId: o.id as string,
  patientId: o.patient_id ? String(o.patient_id) : undefined,
  patientName: o.patient_name,
  patientPhone: o.patient_phone,
  patientPhone2: o.patient_phone2 || undefined,
  patientEmail: o.patient_email || undefined,
  patientAge: o.patient_age ?? undefined,
  doctorName: o.doctor_name,
  surgeryType: o.surgery_type,
  date: o.date,
  cost: Number(o.cost) || 0,
  reminderSent: !!o.reminder_sent,
  status: (o.status || 'pending') as 'pending' | 'confirmed' | 'cancelled',
  notes: o.notes || undefined,
  eyeSide: (o.eye_side === 'right' || o.eye_side === 'left' || o.eye_side === 'both' ? o.eye_side : undefined) as 'right' | 'left' | 'both' | undefined,
  contractingCompanyId: o.contracting_company_id ?? undefined,
  branchId: o.branch_id ? String(o.branch_id) : undefined,
  branchName: o.branch_name ? String(o.branch_name) : undefined,
  trackingStage: (o.tracking_stage || undefined) as OperationTrackingStage | undefined,
  statusReason: o.status_reason || undefined,
  postponedFromDate: o.postponed_from_date || undefined,
  performedAt: o.performed_at || undefined,
  completedAt: o.completed_at || undefined,
  followupDate: o.followup_date || undefined,
  followupNotes: o.followup_notes || undefined,
  adminNotes: o.admin_notes || undefined,
  createdByUserId: o.created_by_user_id ? String(o.created_by_user_id) : undefined,
  createdByName: o.created_by_name || undefined,
  updatedByUserId: o.updated_by_user_id ? String(o.updated_by_user_id) : undefined,
  updatedByName: o.updated_by_name || undefined,
  createdAt: o.created_at || undefined,
  updatedAt: o.updated_at || undefined,
});

export const mapComplaintRow = (c: any) => ({
  id: numericId(c.id),
  dbId: c.id as string,
  name: c.name,
  phone: c.phone,
  type: (c.type === 'complaint' ? 'complaint' : 'suggestion') as 'suggestion' | 'complaint',
  message: c.message,
  date: c.date,
  createdAt: c.created_at || undefined,
  referenceNumber: c.reference_number || `CMP-${String(c.id || '').slice(-6).toUpperCase()}`,
  source: (c.source || 'contact_form') as 'contact_form' | 'evaluation' | 'staff',
  category: c.category || 'أخرى',
  priority: (c.priority || 'medium') as 'low' | 'medium' | 'high' | 'urgent',
  status: c.status || 'جديدة',
  patientId: c.patient_id || undefined,
  bookingId: c.booking_id || undefined,
  evaluationId: c.evaluation_id || undefined,
  assignedStaffId: c.assigned_staff_id || undefined,
  assignedStaffName: c.assigned_staff_name || undefined,
  resolutionNote: c.resolution_note || undefined,
  rejectionReason: c.rejection_reason || undefined,
  internalNotes: c.internal_notes || undefined,
  patientContacted: Boolean(c.patient_contacted),
  patientContactedAt: c.patient_contacted_at || undefined,
  patientResolutionSatisfaction:
    typeof c.patient_resolution_satisfaction === 'number'
      ? c.patient_resolution_satisfaction
      : c.patient_resolution_satisfaction
        ? Number(c.patient_resolution_satisfaction)
        : undefined,
  followupDate: c.followup_date || undefined,
  resolvedAt: c.resolved_at || undefined,
  officialReply: c.official_reply || undefined,
  repliedAt: c.replied_at || undefined,
  repliedByStaffId: c.replied_by_staff_id || undefined,
  repliedByName: c.replied_by_name || undefined,
  updatedAt: c.updated_at || undefined,
  branchId: c.branch_id ? String(c.branch_id) : undefined,
});

const baseOperationToRow = (op: any) => ({
  patient_id: op.patientId ? String(op.patientId) : null,
  patient_name: op.patientName,
  patient_phone: op.patientPhone,
  patient_phone2: op.patientPhone2 || null,
  patient_email: op.patientEmail || null,
  patient_age: op.patientAge !== undefined && op.patientAge !== null && op.patientAge !== '' ? Math.round(Number(op.patientAge)) : null,
  doctor_name: op.doctorName,
  surgery_type: op.surgeryType,
  date: op.date,
  cost: Math.round(Number(op.cost) || 0),
  notes: op.notes || null,
  eye_side: op.eyeSide || null,
  contracting_company_id: op.contractingCompanyId ?? null,
  ...(op.branchId ? { branch_id: String(op.branchId) } : {}),
  ...(op.branchName ? { branch_name: String(op.branchName) } : {}),
});

const extendedOperationToRow = (op: any) => {
  const extra: Record<string, unknown> = {};
  if (op.trackingStage !== undefined) extra.tracking_stage = op.trackingStage || null;
  if (op.statusReason !== undefined) extra.status_reason = op.statusReason || null;
  if (op.postponedFromDate !== undefined) extra.postponed_from_date = op.postponedFromDate || null;
  if (op.performedAt !== undefined) extra.performed_at = op.performedAt || null;
  if (op.completedAt !== undefined) extra.completed_at = op.completedAt || null;
  if (op.followupDate !== undefined) extra.followup_date = op.followupDate || null;
  if (op.followupNotes !== undefined) extra.followup_notes = op.followupNotes || null;
  if (op.adminNotes !== undefined) extra.admin_notes = op.adminNotes || null;
  return extra;
};

const operationToRow = (op: any) => ({
  ...baseOperationToRow(op),
  ...extendedOperationToRow(op),
});

const fail = (action: string, error: any) => {
  console.error(`Operation ${action} failed:`, error?.code || 'unknown_error');
  const denied = error?.code === '42501' || /row-level security|permission/i.test(error?.message || '');
  const invalidPatientRef = error?.code === '23503';
  alert(
    denied
      ? 'مش مسموح لحسابك بالإجراء ده. كلم مدير النظام.'
      : invalidPatientRef
        ? 'كود المريض المحدد غير مرتبط بملف مريض موجود في قاعدة البيانات.'
        : 'تعذر حفظ التغيير في قاعدة البيانات، حاول مرة أخرى.',
  );
  return null;
};

const sanitizeAuditActor = (actor?: OperationAuditActor) => ({
  userId: actor?.userId ? String(actor.userId) : null,
  name: String(actor?.name || 'موظف').trim().slice(0, 160) || 'موظف',
});

export async function recordOperationAudit(entry: {
  operationId?: string | null;
  patientId?: string | null;
  patientName?: string | null;
  surgeryType?: string | null;
  action: OperationAuditAction;
  summary: string;
  reason?: string | null;
  previousValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  actor?: OperationAuditActor;
}): Promise<boolean> {
  const safeActor = sanitizeAuditActor(entry.actor);
  try {
    const { error } = await supabase.from('operation_audit_logs' as any).insert({
      operation_id: entry.operationId || null,
      patient_id: entry.patientId || null,
      patient_name: entry.patientName || null,
      surgery_type: entry.surgeryType || null,
      ...(safeActor.userId ? { actor_user_id: safeActor.userId } : {}),
      actor_name: safeActor.name,
      action: entry.action,
      summary: entry.summary.slice(0, 500),
      reason: entry.reason ? entry.reason.trim().slice(0, 1000) : null,
      previous_values: entry.previousValues ?? null,
      new_values: entry.newValues ?? null,
    } as any);
    if (error) {
      if (!isMissingSchemaObjectError(error)) {
        console.error('Operation audit log insert failed:', error?.code || 'unknown_error');
      }
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function listOperationAuditLogs(options?: {
  operationId?: string;
  limit?: number;
}): Promise<{ entries: OperationAuditLogEntry[]; tableMissing?: boolean; denied?: boolean }> {
  const safeLimit = Math.min(Math.max(Math.round(options?.limit ?? 200), 1), 500);
  let query = supabase
    .from('operation_audit_logs' as any)
    .select('*')
    .order('created_at', { ascending: false })
    .limit(safeLimit);

  if (options?.operationId) {
    query = query.eq('operation_id', options.operationId);
  }

  const { data, error } = await query;
  if (error) {
    if (isMissingSchemaObjectError(error)) {
      return { entries: [], tableMissing: true };
    }
    const denied = error.code === '42501' || /row-level security|permission/i.test(error.message || '');
    return { entries: [], denied };
  }

  const rows = Array.isArray(data) ? (data as any[]) : [];
  return {
    entries: rows.map((r) => ({
      id: String(r.id),
      operationId: r.operation_id ? String(r.operation_id) : null,
      patientId: r.patient_id ? String(r.patient_id) : null,
      patientName: r.patient_name ? String(r.patient_name) : null,
      surgeryType: r.surgery_type ? String(r.surgery_type) : null,
      actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
      actorName: String(r.actor_name || 'SYSTEM'),
      action: (r.action || 'updated') as OperationAuditAction,
      summary: String(r.summary || ''),
      reason: r.reason ? String(r.reason) : null,
      previousValues: r.previous_values && typeof r.previous_values === 'object' ? (r.previous_values as Record<string, unknown>) : null,
      newValues: r.new_values && typeof r.new_values === 'object' ? (r.new_values as Record<string, unknown>) : null,
      createdAt: String(r.created_at || new Date().toISOString()),
    })),
  };
}

export async function createOperation(op: any, actor?: OperationAuditActor) {
  const safeActor = sanitizeAuditActor(actor);
  const fullPayload = {
    ...operationToRow(op),
    status: op.status || 'pending',
    reminder_sent: !!op.reminderSent,
    ...(op.trackingStage ? { tracking_stage: op.trackingStage } : { tracking_stage: 'registered' }),
    ...(safeActor.userId ? { created_by_user_id: safeActor.userId, updated_by_user_id: safeActor.userId } : {}),
    created_by_name: safeActor.name,
    updated_by_name: safeActor.name,
  };
  let { data, error } = await supabase.from('operations').insert(fullPayload as any).select().single();
  if (error && isMissingSchemaObjectError(error)) {
    const legacyPayload = { ...baseOperationToRow(op), status: op.status || 'pending', reminder_sent: !!op.reminderSent };
    const retry = await supabase.from('operations').insert(legacyPayload as any).select().single();
    data = retry.data;
    error = retry.error;
  }
  if (error || !data) return fail('insert', error);

  const mapped = mapOperationRow(data);
  void recordOperationAudit({
    operationId: mapped.dbId,
    patientId: mapped.patientId || null,
    patientName: mapped.patientName,
    surgeryType: mapped.surgeryType,
    action: 'created',
    summary: `تم تسجيل عملية "${mapped.surgeryType}" للمريض ${mapped.patientName} بتاريخ ${mapped.date}`,
    newValues: fullPayload,
    actor,
  });
  return mapped;
}

export async function updateOperation(dbId: string, op: any, actor?: OperationAuditActor, previousRow?: Record<string, unknown> | null) {
  const safeActor = sanitizeAuditActor(actor);
  const nowIso = new Date().toISOString();
  const fullPayload = {
    ...operationToRow(op),
    ...(safeActor.userId ? { updated_by_user_id: safeActor.userId } : {}),
    updated_by_name: safeActor.name,
    updated_at: nowIso,
  };

  let prevSnapshot = previousRow ?? null;
  if (!prevSnapshot) {
    try {
      const prevRes = await supabase.from('operations').select('*').eq('id', dbId).maybeSingle();
      if (!prevRes.error && prevRes.data) prevSnapshot = prevRes.data as Record<string, unknown>;
    } catch {
      // non-fatal
    }
  }

  let { error } = await supabase.from('operations').update(fullPayload as any).eq('id', dbId);
  if (error && isMissingSchemaObjectError(error)) {
    const retry = await supabase
      .from('operations')
      .update({ ...baseOperationToRow(op), updated_at: nowIso } as any)
      .eq('id', dbId);
    error = retry.error;
  }
  if (error) return fail('update', error);

  void recordOperationAudit({
    operationId: dbId,
    patientId: op.patientId ? String(op.patientId) : null,
    patientName: op.patientName,
    surgeryType: op.surgeryType,
    action: 'updated',
    summary: `تم تعديل بيانات عملية "${op.surgeryType}" للمريض ${op.patientName}`,
    previousValues: prevSnapshot,
    newValues: fullPayload,
    actor,
  });
  return true;
}

export async function setOperationFields(
  dbId: string,
  fields: { status?: string; reminder_sent?: boolean; tracking_stage?: string; status_reason?: string | null },
  actor?: OperationAuditActor,
) {
  const safeActor = sanitizeAuditActor(actor);
  const nowIso = new Date().toISOString();

  let prevSnapshot: Record<string, unknown> | null = null;
  try {
    const prevRes = await supabase.from('operations').select('*').eq('id', dbId).maybeSingle();
    if (!prevRes.error && prevRes.data) prevSnapshot = prevRes.data as Record<string, unknown>;
  } catch {
    // non-fatal
  }

  const updatePayload: Record<string, unknown> = {
    ...fields,
    updated_at: nowIso,
    ...(safeActor.userId ? { updated_by_user_id: safeActor.userId } : {}),
    updated_by_name: safeActor.name,
  };
  let { error } = await supabase.from('operations').update(updatePayload as any).eq('id', dbId);
  if (error && isMissingSchemaObjectError(error)) {
    const minimal: Record<string, unknown> = { updated_at: nowIso };
    if (fields.status !== undefined) minimal.status = fields.status;
    if (fields.reminder_sent !== undefined) minimal.reminder_sent = fields.reminder_sent;
    const retry = await supabase.from('operations').update(minimal as any).eq('id', dbId);
    error = retry.error;
  }
  if (error) return fail('update', error);

  const action: OperationAuditAction = fields.reminder_sent && !fields.status && !fields.tracking_stage
    ? 'reminder_sent'
    : fields.status === 'cancelled'
      ? 'cancelled'
      : fields.status
        ? 'status_changed'
        : 'stage_changed';
  const summary =
    action === 'reminder_sent'
      ? `تم إرسال تذكير للمريض ${String(prevSnapshot?.patient_name || '')}`.trim()
      : fields.status
        ? `تم تغيير حالة العملية إلى "${OPERATION_STATUS_LABELS[fields.status as 'pending' | 'confirmed' | 'cancelled'] || fields.status}"`
        : 'تم تحديث مرحلة العملية';

  void recordOperationAudit({
    operationId: dbId,
    patientId: prevSnapshot?.patient_id ? String(prevSnapshot.patient_id) : null,
    patientName: prevSnapshot?.patient_name ? String(prevSnapshot.patient_name) : null,
    surgeryType: prevSnapshot?.surgery_type ? String(prevSnapshot.surgery_type) : null,
    action,
    summary,
    reason: fields.status_reason || null,
    previousValues: prevSnapshot,
    newValues: updatePayload,
    actor,
  });
  return true;
}

export async function updateOperationTracking(
  dbId: string,
  input: {
    trackingStage: OperationTrackingStage;
    status?: 'pending' | 'confirmed' | 'cancelled';
    reason?: string;
    newDate?: string;
    followupDate?: string;
    followupNotes?: string;
    adminNotes?: string;
    previousOperation?: {
      patientId?: string;
      patientName?: string;
      surgeryType?: string;
      date?: string;
      status?: string;
      trackingStage?: string;
      followupDate?: string;
      followupNotes?: string;
      adminNotes?: string;
      statusReason?: string;
    };
  },
  actor?: OperationAuditActor,
) {
  const safeActor = sanitizeAuditActor(actor);
  const nowIso = new Date().toISOString();
  const nextStatus = input.status ?? deriveLegacyStatusFromStage(input.trackingStage);
  const prev = input.previousOperation;
  const isPostpone = input.trackingStage === 'postponed';
  const isCancel = input.trackingStage === 'cancelled' || nextStatus === 'cancelled';

  const fullPayload: Record<string, unknown> = {
    status: nextStatus,
    tracking_stage: input.trackingStage,
    updated_at: nowIso,
    ...(safeActor.userId ? { updated_by_user_id: safeActor.userId } : {}),
    updated_by_name: safeActor.name,
  };
  if (input.reason !== undefined) fullPayload.status_reason = input.reason.trim() || null;
  if (isPostpone && input.newDate) {
    fullPayload.postponed_from_date = prev?.date || null;
    fullPayload.date = input.newDate;
  }
  if (input.trackingStage === 'performed' && !prev?.trackingStage?.match(/performed|followup|completed/)) {
    fullPayload.performed_at = nowIso;
  }
  if (input.trackingStage === 'completed') {
    fullPayload.completed_at = nowIso;
  }
  if (input.followupDate !== undefined) fullPayload.followup_date = input.followupDate || null;
  if (input.followupNotes !== undefined) fullPayload.followup_notes = input.followupNotes.trim() || null;
  if (input.adminNotes !== undefined) fullPayload.admin_notes = input.adminNotes.trim() || null;

  let { data, error } = await supabase
    .from('operations')
    .update(fullPayload as any)
    .eq('id', dbId)
    .select()
    .single();

  if (error && isMissingSchemaObjectError(error)) {
    const legacyFallback: Record<string, unknown> = { status: nextStatus, updated_at: nowIso };
    if (isPostpone && input.newDate) legacyFallback.date = input.newDate;
    const retry = await supabase
      .from('operations')
      .update(legacyFallback as any)
      .eq('id', dbId)
      .select()
      .single();
    data = retry.data;
    error = retry.error;
  }
  if (error || !data) return fail('update', error);

  const mapped = mapOperationRow(data);
  const action: OperationAuditAction = isCancel
    ? 'cancelled'
    : isPostpone
      ? 'postponed'
      : input.followupDate !== undefined && input.followupDate !== (prev?.followupDate || '')
        ? 'followup_updated'
        : 'stage_changed';
  const stageLabel = OPERATION_TRACKING_STAGE_LABELS[input.trackingStage];
  const summary = isPostpone && input.newDate
    ? `تم تأجيل عملية ${mapped.patientName} إلى تاريخ ${input.newDate}`
    : isCancel
      ? `تم إلغاء عملية ${mapped.patientName}`
      : `تم تحديث مرحلة المتابعة لـ ${mapped.patientName} إلى "${stageLabel}"`;

  void recordOperationAudit({
    operationId: dbId,
    patientId: mapped.patientId || null,
    patientName: mapped.patientName,
    surgeryType: mapped.surgeryType,
    action,
    summary,
    reason: input.reason || null,
    previousValues: prev
      ? {
          status: prev.status,
          tracking_stage: prev.trackingStage || null,
          date: prev.date,
          status_reason: prev.statusReason || null,
          followup_date: prev.followupDate || null,
          followup_notes: prev.followupNotes || null,
          admin_notes: prev.adminNotes || null,
        }
      : null,
    newValues: fullPayload,
    actor,
  });
  return mapped;
}

export async function deleteOperation(
  dbId: string,
  actor?: OperationAuditActor,
  snapshot?: Record<string, unknown> | null,
) {
  let prevSnapshot = snapshot ?? null;
  if (!prevSnapshot) {
    try {
      const prevRes = await supabase.from('operations').select('*').eq('id', dbId).maybeSingle();
      if (!prevRes.error && prevRes.data) prevSnapshot = prevRes.data as Record<string, unknown>;
    } catch {
      // non-fatal
    }
  }
  const { error } = await supabase.from('operations').delete().eq('id', dbId);
  if (error) return fail('delete', error);

  await recordOperationAudit({
    operationId: dbId,
    patientId: prevSnapshot?.patient_id ? String(prevSnapshot.patient_id) : null,
    patientName: prevSnapshot?.patient_name ? String(prevSnapshot.patient_name) : null,
    surgeryType: prevSnapshot?.surgery_type ? String(prevSnapshot.surgery_type) : null,
    action: 'deleted',
    summary: `تم حذف سجل العملية "${String(prevSnapshot?.surgery_type || '')}" للمريض ${String(prevSnapshot?.patient_name || '')}`.trim(),
    previousValues: prevSnapshot,
    actor,
  });
  return true;
}

/** Visitor contact form: saved for the staff (visitors can write but never read messages). */
export async function submitComplaint(form: { name: string; phone: string; type: string; message: string; date?: string; branchId?: string }) {
  const { error } = await supabase.from('complaints').insert({
    name: form.name.trim().slice(0, 200),
    phone: form.phone.trim().slice(0, 30),
    type: form.type === 'complaint' ? 'complaint' : 'suggestion',
    message: form.message.trim().slice(0, 5000),
    ...(form.date ? { date: form.date } : {}),
    ...(form.branchId ? { branch_id: form.branchId } : {}),
  } as any);
  if (error) console.error('Complaint insert failed:', error);
  return !error;
}

export async function deleteComplaint(dbId: string) {
  const { error } = await supabase.from('complaints').delete().eq('id', dbId);
  if (error) {
    console.error('Complaint delete failed:', error);
    alert('تعذر حذف الرسالة، حاول مرة أخرى.');
    return false;
  }
  return true;
}

export async function markBookingReminderSent(dbId: string) {
  const { error } = await supabase.from('bookings').update({ reminder_sent: true } as any).eq('id', dbId);
  if (error) console.error('Booking reminder flag failed:', error);
}

const readLocal = (key: string): any[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/** Snapshot of what this device kept before the database was used (read once at start-up). */
export const readLocalOperations = () => readLocal('barada_operations');
export const readLocalComplaints = () => readLocal('barada_complaints');

/**
 * Copies records that only ever lived on this device into the database, once per device.
 * Rows that already came from the database (dbId, or an id matching a database row) are skipped.
 * Returns how many rows were copied.
 */
export async function importLocalRecords(localOps: any[], localComplaints: any[], dbOps: any[], dbComplaints: any[]) {
  let copied = 0;
  try {
    if (!localStorage.getItem(OPS_IMPORTED_KEY)) {
      const known = new Set(dbOps.map((r: any) => numericId(r.id)));
      const fresh = localOps.filter((o) => o && !o.dbId && !known.has(o.id) && o.patientName && o.doctorName && o.surgeryType && o.date);
      if (fresh.length) {
        const { error } = await supabase.from('operations').insert(
          fresh.map((o) => ({ ...operationToRow(o), status: o.status || 'pending', reminder_sent: !!o.reminderSent })) as any,
        );
        if (error) throw error;
        copied += fresh.length;
      }
      localStorage.setItem(OPS_IMPORTED_KEY, '1');
    }
    if (!localStorage.getItem(COMPLAINTS_IMPORTED_KEY)) {
      const known = new Set(dbComplaints.map((r: any) => numericId(r.id)));
      const fresh = localComplaints.filter((c) => c && !c.dbId && !known.has(c.id) && c.name && c.phone && c.message);
      for (const c of fresh) {
        if (await submitComplaint(c)) copied += 1;
      }
      localStorage.setItem(COMPLAINTS_IMPORTED_KEY, '1');
    }
  } catch (error) {
    console.error('Copying on-device records to the database failed (will retry next visit):', error);
  }
  return copied;
}
