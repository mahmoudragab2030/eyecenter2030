import React from 'react';
import { ExternalLink, Monitor, Volume2 } from 'lucide-react';
import { DEFAULT_DISPLAY_WELCOME_MESSAGE } from './patientQueueService';
import type { QueueSettingsRecord } from './patientQueueTypes';

interface QueueDisplaySettingsCardProps {
  draft: QueueSettingsRecord;
  onChange: (next: QueueSettingsRecord) => void;
  doctors: Array<{ id: number; name: string }>;
  inputClass: string;
}

export const QueueDisplaySettingsCard: React.FC<QueueDisplaySettingsCardProps> = ({
  draft,
  onChange,
  doctors,
  inputClass,
}) => {
  const doctorRooms = draft.doctorRooms || {};

  const updateRoom = (doctorName: string, roomValue: string) => {
    const nextRooms = { ...doctorRooms };
    const trimmed = roomValue;
    if (trimmed.trim()) {
      nextRooms[doctorName] = trimmed;
    } else {
      delete nextRooms[doctorName];
    }
    onChange({ ...draft, doctorRooms: nextRooms });
  };

  return (
    <div className="space-y-5 mt-6 pt-6 border-t border-[#DFEAF0]">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Monitor size={18} className="text-[#087F8C]" />
          <h4 className="text-base font-black text-[#172B3A]">
            إعدادات شاشة العرض العامة (/queue-display)
          </h4>
        </div>
        <a
          href="/queue-display"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0B1F35] hover:bg-[#102C48] text-white text-xs font-black transition-colors"
        >
          <ExternalLink size={14} /> معاينة شاشة العرض العامة
        </a>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <div>
          <label className="text-xs font-bold text-[#718394] mb-1.5 block">
            تنبيه مبكر قبل التأخير (دقيقة)
          </label>
          <input
            type="number"
            min={5}
            max={480}
            value={draft.delayWarningMinutes ?? 20}
            onChange={(e) =>
              onChange({
                ...draft,
                delayWarningMinutes: Number(e.target.value) || 20,
              })
            }
            className={`${inputClass} fv-num`}
          />
        </div>
        <div>
          <label className="text-xs font-bold text-[#718394] mb-1.5 block">
            معدل تحديث الشاشة (ثانية)
          </label>
          <input
            type="number"
            min={5}
            max={120}
            value={draft.displayRefreshSeconds ?? 10}
            onChange={(e) =>
              onChange({
                ...draft,
                displayRefreshSeconds: Number(e.target.value) || 10,
              })
            }
            className={`${inputClass} fv-num`}
          />
        </div>
        <div>
          <label className="text-xs font-bold text-[#718394] mb-1.5 block">
            عدد الأدوار بكل صفحة
          </label>
          <input
            type="number"
            min={2}
            max={20}
            value={draft.displayPageSize ?? 8}
            onChange={(e) =>
              onChange({
                ...draft,
                displayPageSize: Number(e.target.value) || 8,
              })
            }
            className={`${inputClass} fv-num`}
          />
        </div>
        <div>
          <label className="text-xs font-bold text-[#718394] mb-1.5 block">
            مدة تبديل الصفحات تلقائياً (ثانية)
          </label>
          <input
            type="number"
            min={3}
            max={60}
            value={draft.displayPageIntervalSeconds ?? 8}
            onChange={(e) =>
              onChange({
                ...draft,
                displayPageIntervalSeconds: Number(e.target.value) || 8,
              })
            }
            className={`${inputClass} fv-num`}
          />
        </div>
      </div>

      <div>
        <label className="text-xs font-bold text-[#718394] mb-1.5 block">
          رسالة الترحيب على شاشة العرض العامة
        </label>
        <input
          type="text"
          value={draft.displayWelcomeMessage ?? DEFAULT_DISPLAY_WELCOME_MESSAGE}
          onChange={(e) =>
            onChange({
              ...draft,
              displayWelcomeMessage: e.target.value,
            })
          }
          placeholder={DEFAULT_DISPLAY_WELCOME_MESSAGE}
          className={inputClass}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <label className="flex items-center gap-2.5 p-3 bg-[#F5FAFC] rounded-xl border border-[#DFEAF0] cursor-pointer">
          <input
            type="checkbox"
            checked={draft.displayEnabled !== false}
            onChange={(e) => onChange({ ...draft, displayEnabled: e.target.checked })}
            className="w-4 h-4 text-[#087F8C] rounded-sm"
          />
          <span className="text-xs font-bold text-[#172B3A]">تفعيل شاشة العرض العامة</span>
        </label>

        <label className="flex items-center gap-2.5 p-3 bg-[#F5FAFC] rounded-xl border border-[#DFEAF0] cursor-pointer">
          <input
            type="checkbox"
            checked={draft.priorityOrderEnabled !== false}
            onChange={(e) => onChange({ ...draft, priorityOrderEnabled: e.target.checked })}
            className="w-4 h-4 text-[#087F8C] rounded-sm"
          />
          <span className="text-xs font-bold text-[#172B3A]">اعتماد الأولوية الطبية في الترتيب</span>
        </label>

        <label className="flex items-center gap-2.5 p-3 bg-[#F5FAFC] rounded-xl border border-[#DFEAF0] cursor-pointer">
          <input
            type="checkbox"
            checked={draft.displayShowDoctor !== false}
            onChange={(e) => onChange({ ...draft, displayShowDoctor: e.target.checked })}
            className="w-4 h-4 text-[#087F8C] rounded-sm"
          />
          <span className="text-xs font-bold text-[#172B3A]">إظهار اسم الطبيب</span>
        </label>

        <label className="flex items-center gap-2.5 p-3 bg-[#F5FAFC] rounded-xl border border-[#DFEAF0] cursor-pointer">
          <input
            type="checkbox"
            checked={draft.displayShowRoom !== false}
            onChange={(e) => onChange({ ...draft, displayShowRoom: e.target.checked })}
            className="w-4 h-4 text-[#087F8C] rounded-sm"
          />
          <span className="text-xs font-bold text-[#172B3A]">إظهار رقم / اسم الغرفة</span>
        </label>

        <label className="flex items-center gap-2.5 p-3 bg-[#F5FAFC] rounded-xl border border-[#DFEAF0] cursor-pointer">
          <input
            type="checkbox"
            checked={draft.displayShowStage !== false}
            onChange={(e) => onChange({ ...draft, displayShowStage: e.target.checked })}
            className="w-4 h-4 text-[#087F8C] rounded-sm"
          />
          <span className="text-xs font-bold text-[#172B3A]">إظهار الحالة العامة للمرحلة</span>
        </label>

        <label className="flex items-center gap-2.5 p-3 bg-[#F5FAFC] rounded-xl border border-[#DFEAF0] cursor-pointer">
          <input
            type="checkbox"
            checked={draft.displayAudioEnabled !== false}
            onChange={(e) => onChange({ ...draft, displayAudioEnabled: e.target.checked })}
            className="w-4 h-4 text-[#087F8C] rounded-sm"
          />
          <span className="text-xs font-bold text-[#172B3A] flex items-center gap-1">
            <Volume2 size={13} className="text-[#087F8C]" /> تنبيه صوتي (نغمة)
          </span>
        </label>

        <label className="flex items-center gap-2.5 p-3 bg-[#F5FAFC] rounded-xl border border-[#DFEAF0] cursor-pointer">
          <input
            type="checkbox"
            checked={draft.displayVoiceAnnouncement !== false}
            onChange={(e) => onChange({ ...draft, displayVoiceAnnouncement: e.target.checked })}
            className="w-4 h-4 text-[#087F8C] rounded-sm"
          />
          <span className="text-xs font-bold text-[#172B3A]">نطق رقم الدور بالعربية</span>
        </label>

        <label className="flex items-center gap-2.5 p-3 bg-[#F5FAFC] rounded-xl border border-[#DFEAF0] cursor-pointer">
          <input
            type="checkbox"
            checked={draft.displayFullscreenHint !== false}
            onChange={(e) => onChange({ ...draft, displayFullscreenHint: e.target.checked })}
            className="w-4 h-4 text-[#087F8C] rounded-sm"
          />
          <span className="text-xs font-bold text-[#172B3A]">إظهار زر وتلميح ملء الشاشة</span>
        </label>
      </div>

      {doctors.length > 0 && (
        <div className="space-y-2.5">
          <div className="text-xs font-black text-[#172B3A]">
            تخصيص الغرف / العيادات للأطباء (يظهر على شاشة العرض العامة فقط عند تفعيل إظهار الغرفة)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {doctors.map((doc) => (
              <div
                key={doc.id}
                className="flex flex-col gap-1 p-3 bg-[#F5FAFC] rounded-xl border border-[#DFEAF0]"
              >
                <span className="text-xs font-bold text-[#172B3A] truncate">{doc.name}</span>
                <input
                  type="text"
                  value={doctorRooms[doc.name] || ''}
                  onChange={(e) => updateRoom(doc.name, e.target.value)}
                  placeholder="مثال: عيادة 1"
                  maxLength={60}
                  className="bg-white border border-[#DFEAF0] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[#172B3A] outline-hidden focus:border-[#087F8C]"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 text-[11px] font-bold text-sky-900">
        حماية الخصوصية: تعرض شاشة الانتظار العامة أرقام الأدوار وأسماء المرضى والحالات العامة فقط دون أرقام الهواتف أو الأكواد أو البيانات الطبية أو مؤقتات قطرات التوسيع.
      </div>
    </div>
  );
};

export default QueueDisplaySettingsCard;
