// Additive UI subcomponents for the Surgery Operations Register.
// Strictly follows the existing clinic design tokens (#172B3A, #087F8C, #F5FAFC, #DFEAF0, RTL Arabic).
import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  Printer,
  ShieldCheck,
  Stethoscope,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import type { PatientDemographicSummary } from './operationsPatientLink';
import { resolveOperationDisplayDemographics } from './operationsPatientLink';
import type {
  LegacyOperationStatus,
  OperationAlertBuckets,
  OperationAlertKind,
  OperationAuditAction,
  OperationAuditLogEntry,
  OperationRecordLike,
  OperationReportRow,
  OperationStats,
  OperationTrackingStage,
} from './operationsRegisterHelpers';
import {
  OPERATION_AUDIT_ACTION_LABELS,
  OPERATION_EYE_LABELS,
  OPERATION_STATUS_LABELS,
  OPERATION_TRACKING_STAGE_LABELS,
  OPERATION_TRACKING_STAGE_ORDER,
  buildOperationReportTableHtml,
  computeOperationReports,
  deriveLegacyStatusFromStage,
  diffOperationValues,
  exportOperationsToExcel,
  getOperationMissingFields,
  resolveEffectiveTrackingStage,
} from './operationsRegisterHelpers';
import type { OperationAuditActor } from './clinicRecords';
import { listOperationAuditLogs, updateOperationTracking } from './clinicRecords';

const formatCurrency = (val: number) => `${Math.round(val || 0).toLocaleString('ar-EG')} ج.م`;

const formatDateTimeAr = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ar-EG', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const TRACKING_STAGE_BADGE_CLASS: Record<OperationTrackingStage, string> = {
  registered: 'bg-slate-50 text-slate-700 border border-slate-200',
  awaiting_confirmation: 'bg-amber-50 text-amber-700 border border-amber-200/80',
  confirmed: 'bg-emerald-50 text-emerald-700 border border-emerald-200/80',
  performed: 'bg-sky-50 text-sky-700 border border-sky-200/80',
  followup: 'bg-indigo-50 text-indigo-700 border border-indigo-200/80',
  completed: 'bg-teal-50 text-teal-800 border border-teal-200/80',
  postponed: 'bg-orange-50 text-orange-700 border border-orange-200/80',
  cancelled: 'bg-red-50 text-red-700 border border-red-200/80',
};

// ---------------------------------------------------------------------------
// 1. KPI Summary Strip
// ---------------------------------------------------------------------------
export const OperationsKpiCards: React.FC<{
  stats: OperationStats;
  canViewCosts: boolean;
}> = ({ stats, canViewCosts }) => {
  const cards = [
    {
      label: 'إجمالي العمليات',
      value: stats.total.toLocaleString('ar-EG'),
      icon: Activity,
      accent: 'text-[#087F8C] bg-[#087F8C]/10 border-[#087F8C]/20',
    },
    {
      label: 'مؤكدة / ناجحة',
      value: stats.confirmed.toLocaleString('ar-EG'),
      icon: CheckCircle2,
      accent: 'text-emerald-700 bg-emerald-50 border-emerald-200/80',
    },
    {
      label: 'مجدولة / بالانتظار',
      value: stats.pending.toLocaleString('ar-EG'),
      icon: Clock,
      accent: 'text-amber-700 bg-amber-50 border-amber-200/80',
    },
    {
      label: 'ملغاة',
      value: stats.cancelled.toLocaleString('ar-EG'),
      icon: XCircle,
      accent: 'text-red-700 bg-red-50 border-red-200/80',
    },
    {
      label: 'مُجراة / مكتملة',
      value: stats.completed.toLocaleString('ar-EG'),
      icon: ClipboardList,
      accent: 'text-[#1769AA] bg-[#1769AA]/10 border-[#1769AA]/20',
    },
    ...(canViewCosts
      ? [
          {
            label: 'إجمالي التكاليف (النشطة)',
            value: formatCurrency(stats.totalCost),
            icon: BarChart3,
            accent: 'text-[#172B3A] bg-[#F5FAFC] border-[#DFEAF0]',
          },
        ]
      : []),
  ];

  return (
    <div
      className={`grid grid-cols-2 sm:grid-cols-3 ${
        canViewCosts ? 'xl:grid-cols-6' : 'xl:grid-cols-5'
      } gap-3`}
    >
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <div
            key={card.label}
            className="bg-white rounded-2xl border border-[#DFEAF0] p-4 shadow-xs flex items-center justify-between gap-2"
          >
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-[#718394] truncate">{card.label}</div>
              <div className="text-lg font-black text-[#172B3A] fv-num mt-1 truncate">
                {card.value}
              </div>
            </div>
            <div
              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${card.accent}`}
            >
              <Icon size={18} />
            </div>
          </div>
        );
      })}
    </div>
  );
};

// ---------------------------------------------------------------------------
// 2. Smart Alerts & Follow-up Strip
// ---------------------------------------------------------------------------
const ALERT_META: Array<{
  kind: OperationAlertKind;
  label: string;
  chipClass: string;
  activeClass: string;
}> = [
  {
    kind: 'upcoming_24h',
    label: 'خلال 24 ساعة',
    chipClass: 'bg-sky-50 text-sky-800 border-sky-200',
    activeClass: 'ring-2 ring-sky-500 bg-sky-100',
  },
  {
    kind: 'awaiting_confirmation',
    label: 'بانتظار التأكيد',
    chipClass: 'bg-amber-50 text-amber-800 border-amber-200',
    activeClass: 'ring-2 ring-amber-500 bg-amber-100',
  },
  {
    kind: 'postponed',
    label: 'عمليات مؤجلة',
    chipClass: 'bg-orange-50 text-orange-800 border-orange-200',
    activeClass: 'ring-2 ring-orange-500 bg-orange-100',
  },
  {
    kind: 'needs_status_update',
    label: 'تحتاج تحديث حالة',
    chipClass: 'bg-red-50 text-red-800 border-red-200',
    activeClass: 'ring-2 ring-red-500 bg-red-100',
  },
  {
    kind: 'followup_due',
    label: 'تحتاج متابعة بعد العملية',
    chipClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    activeClass: 'ring-2 ring-indigo-500 bg-indigo-100',
  },
  {
    kind: 'incomplete_data',
    label: 'بيانات ناقصة',
    chipClass: 'bg-slate-50 text-slate-700 border-slate-200',
    activeClass: 'ring-2 ring-slate-500 bg-slate-200',
  },
];

export const OperationsAlertsPanel: React.FC<{
  alerts: OperationAlertBuckets;
  activeAlertKind: OperationAlertKind | '';
  onToggleAlertKind: (kind: OperationAlertKind | '') => void;
}> = ({ alerts, activeAlertKind, onToggleAlertKind }) => {
  const totalAlerts =
    alerts.upcoming_24h.length +
    alerts.awaiting_confirmation.length +
    alerts.postponed.length +
    alerts.needs_status_update.length +
    alerts.followup_due.length +
    alerts.incomplete_data.length;

  if (totalAlerts === 0 && !activeAlertKind) return null;

  return (
    <div className="bg-white rounded-2xl border border-[#DFEAF0] p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 text-sm font-black text-[#172B3A]">
          <AlertTriangle size={17} className="text-amber-600" />
          <span>تنبيهات ومتابعات سجل العمليات</span>
        </div>
        {activeAlertKind && (
          <button
            type="button"
            onClick={() => onToggleAlertKind('')}
            className="text-xs font-bold text-[#087F8C] hover:underline flex items-center gap-1 cursor-pointer"
          >
            <X size={13} /> إظهار كل العمليات
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {ALERT_META.map((meta) => {
          const count = alerts[meta.kind].length;
          if (count === 0 && activeAlertKind !== meta.kind) return null;
          const isActive = activeAlertKind === meta.kind;
          return (
            <button
              key={meta.kind}
              type="button"
              onClick={() => onToggleAlertKind(isActive ? '' : meta.kind)}
              className={`px-3 py-1.5 rounded-xl border text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                meta.chipClass
              } ${isActive ? meta.activeClass : 'hover:opacity-90'}`}
            >
              <span>{meta.label}</span>
              <span className="px-1.5 py-0.5 rounded-md bg-white/80 font-black fv-num">
                {count}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 3. Detailed Operation Record Modal
// ---------------------------------------------------------------------------
export const OperationDetailsModal: React.FC<{
  operation: OperationRecordLike;
  linkedPatientsById: Record<string, PatientDemographicSummary>;
  contractingList: { id: number; name: string }[];
  canViewCosts: boolean;
  canViewEmr: boolean;
  canViewAudit: boolean;
  canChangeStatus: boolean;
  onClose: () => void;
  onOpenEmr: () => void;
  onOpenTracking: () => void;
  onOpenAudit: () => void;
}> = ({
  operation,
  linkedPatientsById,
  contractingList,
  canViewCosts,
  canViewEmr,
  canViewAudit,
  canChangeStatus,
  onClose,
  onOpenEmr,
  onOpenTracking,
  onOpenAudit,
}) => {
  const resolved = resolveOperationDisplayDemographics(operation, linkedPatientsById);
  const companyName = operation.contractingCompanyId
    ? contractingList.find((c) => c.id === operation.contractingCompanyId)?.name || 'تعاقد'
    : 'حساب خاص';
  const stage = resolveEffectiveTrackingStage(operation);
  const missingFields = getOperationMissingFields(operation, linkedPatientsById);

  return (
    <div className="fixed inset-0 z-[105] flex items-center justify-center p-4 bg-[#0B1F35]/65 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl shadow-2xl max-w-3xl w-full max-h-[90vh] overflow-y-auto border border-[#DFEAF0] p-6 sm:p-8 text-right">
        <div className="flex items-start justify-between gap-4 border-b border-[#DFEAF0] pb-4 mb-5">
          <div>
            <h3 className="text-xl font-black text-[#172B3A] flex items-center gap-2">
              <FileText size={21} className="text-[#087F8C]" />
              تفاصيل سجل العملية الجراحية
            </h3>
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <span
                className={`px-2.5 py-1 rounded-md text-[11px] font-black ${
                  operation.status === 'confirmed'
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                    : operation.status === 'cancelled'
                      ? 'bg-red-50 text-red-700 border border-red-200/80'
                      : 'bg-amber-50 text-amber-700 border border-amber-200/80'
                }`}
              >
                {OPERATION_STATUS_LABELS[operation.status]}
              </span>
              <span className={`px-2.5 py-1 rounded-md text-[11px] font-black ${TRACKING_STAGE_BADGE_CLASS[stage]}`}>
                {OPERATION_TRACKING_STAGE_LABELS[stage]}
              </span>
              {resolved.patientCode && (
                <span className="px-2 py-0.5 bg-[#087F8C]/10 text-[#087F8C] rounded-md text-[11px] font-black fv-mono">
                  MRN: {resolved.patientCode}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-[#718394] hover:bg-[#F5FAFC] hover:text-[#172B3A] cursor-pointer"
            title="إغلاق"
          >
            <X size={20} />
          </button>
        </div>

        {missingFields.length > 0 && (
          <div className="mb-5 rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 text-xs font-bold text-amber-800 flex items-center gap-2">
            <AlertTriangle size={15} className="shrink-0" />
            <span>بيانات غير مكتملة: {missingFields.join('، ')}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs mb-5">
          <DetailCell label="اسم المريض" value={resolved.patientName} />
          <DetailCell label="رقم الهاتف الأساسي" value={resolved.patientPhone || '—'} mono />
          <DetailCell label="رقم الهاتف الثانوي" value={resolved.patientPhone2 || '—'} mono />
          <DetailCell
            label="السن"
            value={
              resolved.patientAge !== undefined && resolved.patientAge !== null
                ? `${resolved.patientAge} سنة`
                : 'غير مسجل'
            }
          />
          <DetailCell label="العنوان" value={resolved.patientAddress || 'غير مسجل'} />
          <DetailCell label="حالة ربط الملف" value={resolved.isLinked ? 'مرتبط بملف مريض' : 'سجل غير مرتبط'} />
          <DetailCell label="الطبيب الجراح" value={operation.doctorName} />
          <DetailCell label="نوع العملية" value={operation.surgeryType} />
          <DetailCell
            label="العين المستهدفة"
            value={operation.eyeSide ? OPERATION_EYE_LABELS[operation.eyeSide] : 'غير محددة'}
          />
          <DetailCell label="تاريخ العملية" value={operation.date} mono />
          {operation.postponedFromDate && (
            <DetailCell label="مؤجلة من تاريخ" value={operation.postponedFromDate} mono />
          )}
          <DetailCell label="جهة التعاقد" value={companyName} />
          {canViewCosts && (
            <DetailCell label="تكلفة العملية" value={formatCurrency(operation.cost)} mono />
          )}
          <DetailCell
            label="موعد متابعة ما بعد العملية"
            value={operation.followupDate || 'غير محدد'}
            mono
          />
          <DetailCell label="إرسال التذكير" value={operation.reminderSent ? 'تم الإرسال' : 'لم يُرسل'} />
        </div>

        {(operation.statusReason || operation.notes || operation.adminNotes || operation.followupNotes) && (
          <div className="space-y-3 mb-5">
            {operation.statusReason && (
              <div className="rounded-xl bg-orange-50/70 border border-orange-200 p-3 text-xs">
                <div className="font-black text-orange-800 mb-1">سبب الإلغاء / التأجيل</div>
                <p className="text-[#172B3A] leading-relaxed whitespace-pre-wrap">{operation.statusReason}</p>
              </div>
            )}
            {operation.notes && (
              <div className="rounded-xl bg-[#F5FAFC] border border-[#DFEAF0] p-3 text-xs">
                <div className="font-black text-[#172B3A] mb-1">ملاحظات طبية</div>
                <p className="text-[#536878] leading-relaxed whitespace-pre-wrap">{operation.notes}</p>
              </div>
            )}
            {operation.adminNotes && (
              <div className="rounded-xl bg-[#F5FAFC] border border-[#DFEAF0] p-3 text-xs">
                <div className="font-black text-[#172B3A] mb-1">ملاحظات إدارية</div>
                <p className="text-[#536878] leading-relaxed whitespace-pre-wrap">{operation.adminNotes}</p>
              </div>
            )}
            {operation.followupNotes && (
              <div className="rounded-xl bg-indigo-50/60 border border-indigo-200 p-3 text-xs">
                <div className="font-black text-indigo-800 mb-1">ملاحظات متابعة ما بعد العملية</div>
                <p className="text-[#172B3A] leading-relaxed whitespace-pre-wrap">{operation.followupNotes}</p>
              </div>
            )}
          </div>
        )}

        <div className="rounded-xl bg-[#F5FAFC] border border-[#DFEAF0] p-3 text-[11px] text-[#718394] grid grid-cols-1 sm:grid-cols-2 gap-2 mb-6">
          <div>
            <span className="font-bold text-[#172B3A]">أُنشئت بواسطة: </span>
            {operation.createdByName || 'غير مسجل'} — <span className="fv-num">{formatDateTimeAr(operation.createdAt)}</span>
          </div>
          <div>
            <span className="font-bold text-[#172B3A]">آخر تعديل: </span>
            {operation.updatedByName || 'غير مسجل'} — <span className="fv-num">{formatDateTimeAr(operation.updatedAt)}</span>
          </div>
          {operation.performedAt && (
            <div>
              <span className="font-bold text-[#172B3A]">تاريخ الإجراء الفعلي: </span>
              <span className="fv-num">{formatDateTimeAr(operation.performedAt)}</span>
            </div>
          )}
          {operation.completedAt && (
            <div>
              <span className="font-bold text-[#172B3A]">تاريخ الاكتمال: </span>
              <span className="fv-num">{formatDateTimeAr(operation.completedAt)}</span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2 justify-end">
          {canViewEmr && (
            <button
              type="button"
              onClick={onOpenEmr}
              className="px-4 py-2.5 rounded-xl bg-[#087F8C] text-white text-xs font-bold hover:bg-[#066973] flex items-center gap-1.5 cursor-pointer"
            >
              <Stethoscope size={15} /> فتح الملف الطبي الإلكتروني
            </button>
          )}
          {canChangeStatus && (
            <button
              type="button"
              onClick={onOpenTracking}
              className="px-4 py-2.5 rounded-xl border border-[#087F8C] text-[#087F8C] text-xs font-bold hover:bg-[#F5FAFC] flex items-center gap-1.5 cursor-pointer"
            >
              <CalendarClock size={15} /> تحديث الحالة والمتابعة
            </button>
          )}
          {canViewAudit && operation.dbId && (
            <button
              type="button"
              onClick={onOpenAudit}
              className="px-4 py-2.5 rounded-xl border border-[#DFEAF0] text-[#172B3A] bg-[#F5FAFC] text-xs font-bold hover:bg-white flex items-center gap-1.5 cursor-pointer"
            >
              <History size={15} /> سجل التعديلات
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl border border-[#DFEAF0] text-[#718394] text-xs font-bold hover:bg-[#F5FAFC] cursor-pointer"
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
};

const DetailCell: React.FC<{ label: string; value: string; mono?: boolean }> = ({
  label,
  value,
  mono,
}) => (
  <div className="rounded-xl bg-[#F5FAFC] border border-[#DFEAF0] p-3">
    <div className="text-[10px] font-bold text-[#718394] mb-1">{label}</div>
    <div className={`font-bold text-[#172B3A] break-words ${mono ? 'fv-mono' : ''}`} dir={mono ? 'ltr' : undefined}>
      {value}
    </div>
  </div>
);

// ---------------------------------------------------------------------------
// 4. Status / Stage / Postpone / Cancel / Follow-up Modal
// ---------------------------------------------------------------------------
export const OperationTrackingModal: React.FC<{
  operation: OperationRecordLike;
  actor: OperationAuditActor;
  inputClass: string;
  onClose: () => void;
  onSaved: (updated: OperationRecordLike) => void;
}> = ({ operation, actor, inputClass, onClose, onSaved }) => {
  const initialStage = resolveEffectiveTrackingStage(operation);
  const [stage, setStage] = useState<OperationTrackingStage>(initialStage);
  const [legacyStatus, setLegacyStatus] = useState<LegacyOperationStatus>(operation.status);
  const [reason, setReason] = useState(operation.statusReason || '');
  const [newDate, setNewDate] = useState(operation.date || '');
  const [followupDate, setFollowupDate] = useState(operation.followupDate || '');
  const [followupNotes, setFollowupNotes] = useState(operation.followupNotes || '');
  const [adminNotes, setAdminNotes] = useState(operation.adminNotes || '');
  const [saving, setSaving] = useState(false);

  const needsReason = stage === 'cancelled' || stage === 'postponed' || legacyStatus === 'cancelled';

  const handleStageChange = (nextStage: OperationTrackingStage) => {
    setStage(nextStage);
    setLegacyStatus(deriveLegacyStatusFromStage(nextStage));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!operation.dbId) {
      toast.error('تعذر تحديد معرف العملية في قاعدة البيانات');
      return;
    }
    if (needsReason && !reason.trim()) {
      toast.error(
        stage === 'postponed' ? 'يرجى تسجيل سبب التأجيل' : 'يرجى تسجيل سبب الإلغاء',
      );
      return;
    }
    if (stage === 'postponed' && !newDate) {
      toast.error('يرجى تحديد التاريخ الجديد للعملية المؤجلة');
      return;
    }
    setSaving(true);
    try {
      const updated = await updateOperationTracking(
        operation.dbId,
        {
          trackingStage: stage,
          status: legacyStatus,
          reason: reason.trim() || undefined,
          newDate: stage === 'postponed' ? newDate : undefined,
          followupDate: followupDate || undefined,
          followupNotes: followupNotes.trim() || undefined,
          adminNotes: adminNotes.trim() || undefined,
          previousOperation: {
            patientId: operation.patientId,
            patientName: operation.patientName,
            surgeryType: operation.surgeryType,
            date: operation.date,
            status: operation.status,
            trackingStage: operation.trackingStage,
            followupDate: operation.followupDate,
            followupNotes: operation.followupNotes,
            adminNotes: operation.adminNotes,
            statusReason: operation.statusReason,
          },
        },
        actor,
      );
      if (!updated) return;
      toast.success('تم تحديث حالة ومتابعة العملية وحفظها في سجل التدقيق');
      onSaved(updated);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[106] flex items-center justify-center p-4 bg-[#0B1F35]/65 backdrop-blur-xs animate-in fade-in duration-200">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="bg-white rounded-3xl shadow-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto border border-[#DFEAF0] p-6 sm:p-7 text-right space-y-4"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#DFEAF0] pb-3">
          <div>
            <h3 className="text-lg font-black text-[#172B3A] flex items-center gap-2">
              <CalendarClock size={20} className="text-[#087F8C]" />
              تحديث حالة ومتابعة العملية
            </h3>
            <p className="text-xs font-bold text-[#718394] mt-1">
              {operation.patientName} — {operation.surgeryType}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-[#718394] hover:bg-[#F5FAFC] cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block font-bold text-[#718394] mb-1">مرحلة المتابعة</label>
            <select
              value={stage}
              onChange={(e) => handleStageChange(e.target.value as OperationTrackingStage)}
              className={inputClass}
            >
              {OPERATION_TRACKING_STAGE_ORDER.map((s) => (
                <option key={s} value={s}>
                  {OPERATION_TRACKING_STAGE_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-bold text-[#718394] mb-1">الحالة الأساسية (توافق سابق)</label>
            <select
              value={legacyStatus}
              onChange={(e) => setLegacyStatus(e.target.value as LegacyOperationStatus)}
              className={inputClass}
            >
              <option value="pending">مجدولة (pending)</option>
              <option value="confirmed">مؤكدة / ناجحة (confirmed)</option>
              <option value="cancelled">ملغاة (cancelled)</option>
            </select>
          </div>
        </div>

        {stage === 'postponed' && (
          <div className="text-xs">
            <label className="block font-bold text-orange-800 mb-1">التاريخ الجديد للعملية *</label>
            <input
              type="date"
              value={newDate}
              onChange={(e) => setNewDate(e.target.value)}
              className={`${inputClass} fv-num`}
              required
            />
          </div>
        )}

        <div className="text-xs">
          <label className={`block font-bold mb-1 ${needsReason ? 'text-orange-800' : 'text-[#718394]'}`}>
            {stage === 'postponed'
              ? 'سبب التأجيل *'
              : stage === 'cancelled' || legacyStatus === 'cancelled'
                ? 'سبب الإلغاء *'
                : 'سبب التغيير / ملاحظة الحالة (اختياري)'}
          </label>
          <textarea
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required={needsReason}
            className={inputClass}
            placeholder="اكتب السبب بوضوح لتوثيقه في سجل التدقيق..."
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block font-bold text-[#718394] mb-1">موعد متابعة ما بعد العملية</label>
            <input
              type="date"
              value={followupDate}
              onChange={(e) => setFollowupDate(e.target.value)}
              className={`${inputClass} fv-num`}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block font-bold text-[#718394] mb-1">ملاحظات المتابعة بعد العملية</label>
            <textarea
              rows={2}
              value={followupNotes}
              onChange={(e) => setFollowupNotes(e.target.value)}
              className={inputClass}
              placeholder="ملاحظات الزيارة أو الحالة بعد العملية..."
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block font-bold text-[#718394] mb-1">ملاحظات إدارية</label>
            <textarea
              rows={2}
              value={adminNotes}
              onChange={(e) => setAdminNotes(e.target.value)}
              className={inputClass}
              placeholder="تنسيق التعاقد أو التجهيزات الإدارية..."
            />
          </div>
        </div>

        <div className="flex gap-2 justify-end pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl bg-[#F5FAFC] text-[#718394] border border-[#DFEAF0] text-xs font-bold hover:text-[#172B3A] cursor-pointer"
          >
            إلغاء
          </button>
          <button
            type="submit"
            disabled={saving}
            className="fv-btn-primary px-6 py-2.5 rounded-xl text-white text-xs font-bold disabled:opacity-60 cursor-pointer"
          >
            {saving ? 'جاري الحفظ...' : 'حفظ التحديث'}
          </button>
        </div>
      </form>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 5. Immutable Operation Audit Log Modal
// ---------------------------------------------------------------------------
export const OperationAuditLogModal: React.FC<{
  operationId?: string;
  operationLabel?: string;
  onClose: () => void;
}> = ({ operationId, operationLabel, onClose }) => {
  const [entries, setEntries] = useState<OperationAuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [tableMissing, setTableMissing] = useState(false);
  const [denied, setDenied] = useState(false);
  const [actionFilter, setActionFilter] = useState<OperationAuditAction | ''>('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    void listOperationAuditLogs({ operationId, limit: 250 }).then((res) => {
      if (!active) return;
      setEntries(res.entries);
      setTableMissing(Boolean(res.tableMissing));
      setDenied(Boolean(res.denied));
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [operationId]);

  const filtered = useMemo(
    () => (actionFilter ? entries.filter((e) => e.action === actionFilter) : entries),
    [entries, actionFilter],
  );

  return (
    <div className="fixed inset-0 z-[107] flex items-center justify-center p-4 bg-[#0B1F35]/65 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl shadow-2xl max-w-4xl w-full max-h-[88vh] flex flex-col border border-[#DFEAF0] p-6 text-right">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#DFEAF0] pb-4 mb-4">
          <div>
            <h3 className="text-lg font-black text-[#172B3A] flex items-center gap-2">
              <ShieldCheck size={20} className="text-[#087F8C]" />
              سجل تدقيق وتعديلات العمليات
            </h3>
            <p className="text-xs font-bold text-[#718394] mt-1">
              {operationLabel
                ? `العملية: ${operationLabel}`
                : 'سجل دائم محمي من التعديل أو الحذف لجميع عمليات السجل'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value as OperationAuditAction | '')}
              className="bg-[#F5FAFC] border border-[#DFEAF0] rounded-xl p-2 text-xs font-bold text-[#172B3A] outline-hidden focus:border-[#087F8C]"
            >
              <option value="">كل الإجراءات</option>
              {(Object.keys(OPERATION_AUDIT_ACTION_LABELS) as OperationAuditAction[]).map((act) => (
                <option key={act} value={act}>
                  {OPERATION_AUDIT_ACTION_LABELS[act]}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-[#718394] hover:bg-[#F5FAFC] cursor-pointer"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto space-y-3 pl-1">
          {loading ? (
            <div className="py-12 text-center text-sm font-bold text-[#718394]">جاري تحميل سجل التدقيق...</div>
          ) : denied ? (
            <div className="py-10 text-center text-sm font-bold text-red-600">
              ليس لديك صلاحية عرض سجل تدقيق العمليات.
            </div>
          ) : tableMissing ? (
            <div className="py-10 text-center text-xs font-bold text-amber-800 bg-amber-50 rounded-2xl border border-amber-200 px-4">
              جدول سجل تدقيق العمليات سيُفعّل تلقائياً فور تطبيق الترحيل 0062 على قاعدة البيانات.
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-sm font-bold text-[#718394]">
              لا توجد حركات مسجلة في سجل التدقيق حتى الآن.
            </div>
          ) : (
            filtered.map((entry) => {
              const diffs = diffOperationValues(entry.previousValues, entry.newValues);
              return (
                <div
                  key={entry.id}
                  className="rounded-2xl border border-[#DFEAF0] bg-[#F5FAFC]/60 p-4 text-xs space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-[#087F8C]/10 text-[#087F8C] font-black text-[11px]">
                        {OPERATION_AUDIT_ACTION_LABELS[entry.action] || entry.action}
                      </span>
                      <span className="font-black text-[#172B3A]">{entry.actorName}</span>
                      {entry.patientName && !operationId && (
                        <span className="text-[#718394] font-bold">• {entry.patientName}</span>
                      )}
                    </div>
                    <span className="text-[11px] text-[#718394] fv-num">
                      {formatDateTimeAr(entry.createdAt)}
                    </span>
                  </div>
                  <p className="font-bold text-[#172B3A]">{entry.summary}</p>
                  {entry.reason && (
                    <p className="text-orange-800 bg-orange-50 border border-orange-200 rounded-lg px-2.5 py-1.5 font-semibold">
                      السبب: {entry.reason}
                    </p>
                  )}
                  {diffs.length > 0 && (
                    <div className="overflow-x-auto rounded-xl border border-[#DFEAF0] bg-white">
                      <table className="w-full text-[11px] text-right">
                        <thead className="bg-[#F5FAFC] text-[#718394]">
                          <tr>
                            <th className="p-2">الحقل</th>
                            <th className="p-2">القيمة السابقة</th>
                            <th className="p-2">القيمة الجديدة</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#DFEAF0]/60">
                          {diffs.slice(0, 12).map((d) => (
                            <tr key={d.field}>
                              <td className="p-2 font-bold text-[#172B3A]">{d.label}</td>
                              <td className="p-2 text-red-700">{d.before}</td>
                              <td className="p-2 text-emerald-700 font-bold">{d.after}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 6. Reports & Analytics Modal (Excel + Safe Print/PDF)
// ---------------------------------------------------------------------------
type ReportTab =
  | 'daily'
  | 'monthly'
  | 'yearly'
  | 'doctor'
  | 'surgery'
  | 'contracting'
  | 'status'
  | 'eye';

const REPORT_TABS: Array<{ id: ReportTab; label: string }> = [
  { id: 'daily', label: 'يومي' },
  { id: 'monthly', label: 'شهري' },
  { id: 'yearly', label: 'سنوي' },
  { id: 'doctor', label: 'حسب الطبيب' },
  { id: 'surgery', label: 'حسب نوع العملية' },
  { id: 'contracting', label: 'حسب التعاقد' },
  { id: 'status', label: 'حسب الحالة' },
  { id: 'eye', label: 'حسب العين' },
];

export const OperationReportsModal: React.FC<{
  operations: OperationRecordLike[];
  contractingList: { id: number; name: string }[];
  canViewCosts: boolean;
  canExport: boolean;
  onPrint: (title: string, html: string) => void;
  onClose: () => void;
}> = ({ operations, contractingList, canViewCosts, canExport, onPrint, onClose }) => {
  const [tab, setTab] = useState<ReportTab>('doctor');
  const bundle = useMemo(
    () => computeOperationReports(operations, contractingList),
    [operations, contractingList],
  );

  const rowsByTab: Record<ReportTab, { title: string; rows: OperationReportRow[] }> = {
    daily: { title: 'تقرير العمليات اليومي', rows: bundle.byDay },
    monthly: { title: 'تقرير العمليات الشهري', rows: bundle.byMonth },
    yearly: { title: 'تقرير العمليات السنوي', rows: bundle.byYear },
    doctor: { title: 'تقرير العمليات حسب الطبيب', rows: bundle.byDoctor },
    surgery: { title: 'تقرير العمليات حسب نوع الجراحة', rows: bundle.bySurgeryType },
    contracting: { title: 'تقرير العمليات حسب جهة التعاقد', rows: bundle.byContracting },
    status: { title: 'تقرير العمليات حسب الحالة', rows: bundle.byStatus },
    eye: { title: 'تقرير العمليات حسب العين', rows: bundle.byEye },
  };

  const active = rowsByTab[tab];

  const getHeaders = () => [
    'البند',
    'الإجمالي',
    'مؤكدة',
    'مجدولة',
    'ملغاة',
    'مُجراة/مكتملة',
    ...(canViewCosts ? ['إجمالي التكلفة (ج.م)'] : []),
  ];

  const getMatrix = () =>
    active.rows.map((r) => [
      r.label,
      r.count,
      r.confirmed,
      r.pending,
      r.cancelled,
      r.completed,
      ...(canViewCosts ? [r.totalCost] : []),
    ]);

  const handleExportExcel = () => {
    exportOperationsToExcel(
      `operations_report_${tab}_${new Date().toISOString().slice(0, 10)}`,
      active.title,
      getHeaders(),
      getMatrix(),
    );
    toast.success('تم تصدير التقرير بصيغة Excel');
  };

  const handlePrintPdf = () => {
    const summaryLine = canViewCosts
      ? `إجمالي العمليات النشطة: ${bundle.financial.activeCount} | إجمالي التكاليف: ${formatCurrency(
          bundle.financial.totalActiveCost,
        )} | المتوسط: ${formatCurrency(bundle.financial.averageActiveCost)}`
      : `إجمالي العمليات في التقرير: ${operations.length}`;
    onPrint(active.title, buildOperationReportTableHtml(getHeaders(), getMatrix(), summaryLine));
  };

  return (
    <div className="fixed inset-0 z-[107] flex items-center justify-center p-4 bg-[#0B1F35]/65 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl shadow-2xl max-w-5xl w-full max-h-[90vh] flex flex-col border border-[#DFEAF0] p-6 text-right">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#DFEAF0] pb-4 mb-4">
          <div>
            <h3 className="text-xl font-black text-[#172B3A] flex items-center gap-2">
              <BarChart3 size={22} className="text-[#087F8C]" />
              تقارير وتحليلات سجل العمليات
            </h3>
            <p className="text-xs font-bold text-[#718394] mt-1">
              مبنية على السجلات المصفاة الحالية ({operations.length} عملية)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canExport && (
              <>
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="px-3 py-2 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold hover:bg-emerald-100 flex items-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet size={15} /> Excel
                </button>
                <button
                  type="button"
                  onClick={handlePrintPdf}
                  className="px-3 py-2 rounded-xl bg-[#F5FAFC] text-[#087F8C] border border-[#DFEAF0] text-xs font-bold hover:bg-[#087F8C]/10 flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer size={15} /> طباعة / PDF
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-[#718394] hover:bg-[#F5FAFC] cursor-pointer"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {canViewCosts && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4 text-xs">
            <DetailCell label="تكاليف العمليات النشطة" value={formatCurrency(bundle.financial.totalActiveCost)} mono />
            <DetailCell label="تكاليف المؤكدة" value={formatCurrency(bundle.financial.confirmedCost)} mono />
            <DetailCell label="حساب خاص / تعاقدات" value={`${Math.round(bundle.financial.privateCost).toLocaleString('ar-EG')} / ${Math.round(bundle.financial.contractedCost).toLocaleString('ar-EG')}`} mono />
            <DetailCell label="متوسط تكلفة العملية" value={formatCurrency(bundle.financial.averageActiveCost)} mono />
          </div>
        )}

        <div className="flex flex-wrap gap-1.5 mb-4">
          {REPORT_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                tab === t.id
                  ? 'bg-[#087F8C] text-white border-[#087F8C]'
                  : 'bg-[#F5FAFC] text-[#536878] border-[#DFEAF0] hover:text-[#172B3A]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-auto rounded-2xl border border-[#DFEAF0]">
          <table className="w-full text-right text-xs">
            <thead className="bg-[#F5FAFC] text-[#718394] font-bold border-b border-[#DFEAF0] sticky top-0">
              <tr>
                {getHeaders().map((h) => (
                  <th key={h} className="p-3">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DFEAF0]/70">
              {active.rows.length === 0 ? (
                <tr>
                  <td colSpan={getHeaders().length} className="p-8 text-center text-[#718394] font-bold">
                    لا توجد بيانات مطابقة لعرضها في هذا التقرير.
                  </td>
                </tr>
              ) : (
                active.rows.map((r) => (
                  <tr key={r.key} className="hover:bg-[#F5FAFC]">
                    <td className="p-3 font-black text-[#172B3A]">{r.label}</td>
                    <td className="p-3 font-bold fv-num">{r.count}</td>
                    <td className="p-3 text-emerald-700 font-bold fv-num">{r.confirmed}</td>
                    <td className="p-3 text-amber-700 font-bold fv-num">{r.pending}</td>
                    <td className="p-3 text-red-700 font-bold fv-num">{r.cancelled}</td>
                    <td className="p-3 text-[#1769AA] font-bold fv-num">{r.completed}</td>
                    {canViewCosts && (
                      <td className="p-3 font-black text-[#172B3A] fv-num">{formatCurrency(r.totalCost)}</td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {canExport && (
          <div className="pt-3 flex items-center justify-between text-[11px] text-[#718394]">
            <span className="flex items-center gap-1">
              <Download size={13} /> التصدير يحترم الصلاحيات الحالية ويعكس التصفية المطبقة فقط.
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
