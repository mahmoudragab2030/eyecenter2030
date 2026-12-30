import React, { useState } from 'react';
import { Clock, Eye, Play, RotateCcw, Save, ShieldCheck, Square } from 'lucide-react';
import { toast } from 'sonner';
import type { StaffActor } from './patientsService';
import type { PermissionUser } from './permissions';
import { updateQueueClinicalPrep, updateQueueOperationalStage } from './patientQueueService';
import type { QueueEntryRecord, QueueJourneyStage } from './patientQueueTypes';

interface QueueClinicalTableProps {
  entries: QueueEntryRecord[];
  currentUser: PermissionUser;
  actor: StaffActor;
  canEdit: boolean;
  nowTick: number;
  onUpdated: () => Promise<void>;
}

function getDilationCountdown(
  startedAt?: string,
  durationMinutes = 20,
  nowMs: number = Date.now(),
): { active: boolean; ready: boolean; remainingSeconds: number; label: string } {
  if (!startedAt) {
    return { active: false, ready: false, remainingSeconds: 0, label: 'لم يبدأ' };
  }
  const startMs = new Date(startedAt).getTime();
  if (!Number.isFinite(startMs)) {
    return { active: false, ready: false, remainingSeconds: 0, label: '—' };
  }
  const totalSec = Math.max(1, durationMinutes) * 60;
  const elapsedSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  const remainingSec = Math.max(0, totalSec - elapsedSec);
  if (remainingSec === 0) {
    return { active: true, ready: true, remainingSeconds: 0, label: 'جاهز للفحص' };
  }
  const mm = Math.floor(remainingSec / 60);
  const ss = remainingSec % 60;
  return {
    active: true,
    ready: false,
    remainingSeconds: remainingSec,
    label: `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`,
  };
}

/**
 * Staff-only internal eye-care preparation & dilation drops timer panel.
 * Strictly internal to the dashboard — NEVER imported or rendered by /queue-display.
 */
export const QueueClinicalTable: React.FC<QueueClinicalTableProps> = ({
  entries,
  currentUser,
  actor,
  canEdit,
  nowTick,
  onUpdated,
}) => {
  const arrivedEntries = entries.filter((e) => e.primaryStatus === 'وصل المريض');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});
  const [draftRooms, setDraftRooms] = useState<Record<string, string>>({});
  const [draftDurations, setDraftDurations] = useState<Record<string, number>>({});

  const savePrep = async (
    entry: QueueEntryRecord,
    patch: Parameters<typeof updateQueueClinicalPrep>[2],
    successMsg: string,
  ) => {
    setBusyId(entry.id);
    try {
      await updateQueueClinicalPrep(currentUser, entry, patch, actor);
      toast.success(successMsg);
      await onUpdated();
    } catch (err: any) {
      toast.error(err?.message || 'تعذر حفظ بيانات التحضير الداخلي');
    } finally {
      setBusyId(null);
    }
  };

  const quickStage = async (entry: QueueEntryRecord, stage: QueueJourneyStage) => {
    setBusyId(entry.id);
    try {
      await updateQueueOperationalStage(currentUser, entry, stage, actor);
      toast.success(`تم نقل المريض إلى مرحلة: ${stage}`);
      await onUpdated();
    } catch (err: any) {
      toast.error(err?.message || 'تعذر تغيير المرحلة');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="bg-white rounded-3xl border border-[#DFEAF0] shadow-xs overflow-hidden">
      <div className="px-5 py-3.5 bg-[#F5FAFC] border-b border-[#DFEAF0] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Eye size={17} className="text-[#087F8C]" />
          <h4 className="text-sm font-black text-[#172B3A]">
            التحضير الداخلي للعيون ومؤقت قطرات التوسيع ({arrivedEntries.length})
          </h4>
        </div>
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-teal-50 text-teal-800 border border-teal-200 text-[10px] font-bold">
          <ShieldCheck size={12} /> داخلي للموظفين فقط — لا يظهر على الشاشة العامة
        </span>
      </div>

      {arrivedEntries.length === 0 ? (
        <div className="p-6 text-center text-xs font-bold text-[#718394]">
          لا يوجد مرضى حاضرون داخل العيادة حالياً.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse text-xs">
            <thead className="bg-[#F5FAFC]/70 text-[#718394] border-b border-[#DFEAF0]">
              <tr>
                <th className="p-3 font-bold">الدور والمريض</th>
                <th className="p-3 font-bold">المرحلة الحالية</th>
                <th className="p-3 font-bold">الغرفة / العيادة</th>
                <th className="p-3 font-bold">مؤقت قطرة التوسيع</th>
                <th className="p-3 font-bold">ملاحظة القياسات / التحضير</th>
                {canEdit && <th className="p-3 font-bold">نقل سريع</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DFEAF0]">
              {arrivedEntries.map((entry) => {
                const duration = draftDurations[entry.id] ?? entry.dilationDurationMinutes ?? 20;
                const roomValue = draftRooms[entry.id] ?? entry.roomLabel ?? '';
                const noteValue = draftNotes[entry.id] ?? entry.clinicalPrepNote ?? '';
                const countdown = getDilationCountdown(
                  entry.dilationStartedAt,
                  entry.dilationDurationMinutes ?? 20,
                  nowTick,
                );
                const isBusy = busyId === entry.id;

                return (
                  <tr key={entry.id} className="hover:bg-[#F5FAFC]/60 align-top">
                    <td className="p-3">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-lg bg-[#087F8C] text-white font-black fv-num">
                          #{entry.queueNumber}
                        </span>
                        <div>
                          <div className="font-black text-[#172B3A]">{entry.patientName}</div>
                          <div className="text-[11px] text-[#718394]">{entry.doctorName}</div>
                        </div>
                      </div>
                    </td>

                    <td className="p-3">
                      <span className="inline-block px-2 py-1 rounded-lg bg-sky-50 text-sky-800 border border-sky-200 text-[11px] font-bold">
                        {entry.currentStage}
                      </span>
                    </td>

                    <td className="p-3 min-w-[140px]">
                      {canEdit ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={roomValue}
                            onChange={(e) =>
                              setDraftRooms((prev) => ({ ...prev, [entry.id]: e.target.value }))
                            }
                            placeholder="عيادة 1"
                            maxLength={60}
                            className="w-24 bg-white border border-[#DFEAF0] rounded-lg px-2 py-1.5 text-[11px] font-semibold outline-hidden focus:border-[#087F8C]"
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void savePrep(entry, { roomLabel: roomValue }, 'تم تحديث رقم الغرفة')
                            }
                            className="p-1.5 rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] hover:border-[#087F8C] text-[#087F8C] disabled:opacity-40"
                            title="حفظ الغرفة"
                          >
                            <Save size={13} />
                          </button>
                        </div>
                      ) : (
                        <span className="text-[#172B3A] font-semibold">{entry.roomLabel || '—'}</span>
                      )}
                    </td>

                    <td className="p-3 min-w-[220px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[11px] font-black fv-num ${
                            !countdown.active
                              ? 'bg-slate-50 text-slate-600 border-slate-200'
                              : countdown.ready
                                ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                : 'bg-amber-50 text-amber-800 border-amber-300'
                          }`}
                        >
                          <Clock size={12} /> {countdown.label}
                        </span>

                        {canEdit && (
                          <>
                            <input
                              type="number"
                              min={5}
                              max={90}
                              value={duration}
                              onChange={(e) =>
                                setDraftDurations((prev) => ({
                                  ...prev,
                                  [entry.id]: Math.max(5, Math.min(90, Number(e.target.value) || 20)),
                                }))
                              }
                              className="w-14 bg-white border border-[#DFEAF0] rounded-lg px-1.5 py-1 text-[11px] fv-num text-center"
                              title="مدة التوسيع بالدقائق"
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void savePrep(
                                  entry,
                                  {
                                    dilationStartedAt: new Date().toISOString(),
                                    dilationDurationMinutes: duration,
                                  },
                                  'تم بدء مؤقت قطرة التوسيع',
                                )
                              }
                              className="px-2 py-1 rounded-lg bg-[#087F8C] text-white text-[10px] font-black inline-flex items-center gap-1 disabled:opacity-40"
                              title={countdown.active ? 'إعادة تشغيل المؤقت' : 'بدء المؤقت'}
                            >
                              {countdown.active ? <RotateCcw size={11} /> : <Play size={11} />}
                              {countdown.active ? 'إعادة' : 'بدء'}
                            </button>
                            {countdown.active && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  void savePrep(
                                    entry,
                                    { dilationStartedAt: null },
                                    'تم إيقاف مؤقت التوسيع',
                                  )
                                }
                                className="p-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 disabled:opacity-40"
                                title="إيقاف / مسح المؤقت"
                              >
                                <Square size={11} />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>

                    <td className="p-3 min-w-[200px]">
                      {canEdit ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={noteValue}
                            onChange={(e) =>
                              setDraftNotes((prev) => ({ ...prev, [entry.id]: e.target.value }))
                            }
                            placeholder="قياسات داخلية / ملاحظة قطرة..."
                            className="flex-1 bg-white border border-[#DFEAF0] rounded-lg px-2 py-1.5 text-[11px] outline-hidden focus:border-[#087F8C]"
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void savePrep(
                                entry,
                                { clinicalPrepNote: noteValue },
                                'تم حفظ ملاحظة التحضير الداخلي',
                              )
                            }
                            className="p-1.5 rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] hover:border-[#087F8C] text-[#087F8C] disabled:opacity-40"
                            title="حفظ الملاحظة"
                          >
                            <Save size={13} />
                          </button>
                        </div>
                      ) : (
                        <span className="text-[#718394]">{entry.clinicalPrepNote || '—'}</span>
                      )}
                    </td>

                    {canEdit && (
                      <td className="p-3">
                        <div className="flex flex-wrap gap-1">
                          {(['في انتظار الفحوصات', 'داخل الفحوصات', 'العودة للطبيب', 'داخل الكشف'] as QueueJourneyStage[]).map(
                            (st) => (
                              <button
                                key={st}
                                type="button"
                                disabled={isBusy || entry.currentStage === st}
                                onClick={() => void quickStage(entry, st)}
                                className="px-2 py-1 rounded-lg border border-[#DFEAF0] bg-[#F5FAFC] hover:border-[#087F8C] text-[10px] font-bold text-[#172B3A] disabled:opacity-40"
                              >
                                {st}
                              </button>
                            ),
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default QueueClinicalTable;
