import React from 'react';
import { CalendarDays, Clock, Copy, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  WEEKDAY_KEYS,
  WEEKDAY_LABELS_AR,
  createDefaultWeeklySchedule,
  normalizeWeeklySchedule,
  type WeekdayKey,
  type WeeklySchedule,
} from './clinicLocations';
import type { ServiceAvailabilityConfig } from './scheduleAvailability';

interface ServiceAvailabilityEditorProps {
  value: ServiceAvailabilityConfig;
  onChange: (next: ServiceAvailabilityConfig) => void;
  inputClass: string;
}

export const ServiceAvailabilityEditor: React.FC<ServiceAvailabilityEditorProps> = ({
  value,
  onChange,
  inputClass,
}) => {
  const isActive = value.isActive !== false;
  const isPubliclyBookable = value.isPubliclyBookable !== false;
  const isStaffBookable = value.isStaffBookable !== false;
  const useCustomSchedule = Boolean(value.useCustomSchedule);
  const schedule: WeeklySchedule = value.weeklySchedule
    ? normalizeWeeklySchedule(value.weeklySchedule)
    : createDefaultWeeklySchedule();

  const update = (patch: Partial<ServiceAvailabilityConfig>) => {
    onChange({ ...value, ...patch });
  };

  const toggleCustomSchedule = (enabled: boolean) => {
    update({
      useCustomSchedule: enabled,
      weeklySchedule: enabled
        ? value.weeklySchedule
          ? normalizeWeeklySchedule(value.weeklySchedule)
          : createDefaultWeeklySchedule()
        : value.weeklySchedule || null,
    });
  };

  const toggleDayEnabled = (key: WeekdayKey) => {
    const current = schedule[key];
    update({
      weeklySchedule: {
        ...schedule,
        [key]: {
          enabled: !current.enabled,
          shifts: current.shifts?.length ? current.shifts : [{ start: '09:00', end: '17:00' }],
        },
      },
    });
  };

  const addShiftToDay = (key: WeekdayKey) => {
    const current = schedule[key];
    const lastShift = current.shifts[current.shifts.length - 1];
    const nextShift =
      lastShift?.end && lastShift.end < '17:00'
        ? { start: '17:00', end: '21:00' }
        : { start: '18:00', end: '22:00' };
    update({
      weeklySchedule: {
        ...schedule,
        [key]: {
          ...current,
          enabled: true,
          shifts: [...(current.shifts || []), nextShift],
        },
      },
    });
  };

  const updateShiftField = (
    key: WeekdayKey,
    shiftIdx: number,
    field: 'start' | 'end',
    val: string,
  ) => {
    const current = schedule[key];
    update({
      weeklySchedule: {
        ...schedule,
        [key]: {
          ...current,
          shifts: current.shifts.map((s, i) => (i === shiftIdx ? { ...s, [field]: val } : s)),
        },
      },
    });
  };

  const removeShiftFromDay = (key: WeekdayKey, shiftIdx: number) => {
    const current = schedule[key];
    if (current.shifts.length <= 1) return;
    update({
      weeklySchedule: {
        ...schedule,
        [key]: {
          ...current,
          shifts: current.shifts.filter((_, i) => i !== shiftIdx),
        },
      },
    });
  };

  const copyDayToEnabled = (sourceKey: WeekdayKey) => {
    const sourceShifts = schedule[sourceKey]?.shifts || [];
    const nextSchedule: WeeklySchedule = { ...schedule };
    for (const key of WEEKDAY_KEYS) {
      if (key !== sourceKey && nextSchedule[key].enabled) {
        nextSchedule[key] = {
          ...nextSchedule[key],
          shifts: sourceShifts.map((s) => ({ ...s })),
        };
      }
    }
    update({ weeklySchedule: nextSchedule });
    toast.success(`تم نسخ فترات يوم ${WEEKDAY_LABELS_AR[sourceKey]} لجميع الأيام المفعلة`);
  };

  return (
    <div className="md:col-span-2 bg-[#F5FAFC] rounded-2xl border border-[#DFEAF0] p-4 md:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#DFEAF0]">
        <div className="flex items-center gap-2">
          <CalendarDays size={18} className="text-[#087F8C]" />
          <h4 className="font-black text-sm text-[#172B3A]">إتاحة الخدمة ومواعيد تقديمها</h4>
        </div>
        <span className="text-[11px] font-medium text-[#718394]">
          افتراضياً ترث الخدمة مواعيد عمل المركز الرسمية
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="flex items-center gap-2.5 bg-white border border-[#DFEAF0] rounded-xl px-3.5 py-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => update({ isActive: e.target.checked })}
            className="w-4 h-4 accent-[#087F8C] rounded"
          />
          <div>
            <span className="text-xs font-black text-[#172B3A] block">الخدمة مفعلة</span>
            <span className="text-[10px] text-[#718394]">إلغاء التفعيل يوقفها مؤقتاً دون حذف</span>
          </div>
        </label>

        <label className="flex items-center gap-2.5 bg-white border border-[#DFEAF0] rounded-xl px-3.5 py-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={isPubliclyBookable}
            onChange={(e) => update({ isPubliclyBookable: e.target.checked })}
            className="w-4 h-4 accent-[#087F8C] rounded"
          />
          <div>
            <span className="text-xs font-black text-[#172B3A] block">متاحة للحجز عبر الموقع</span>
            <span className="text-[10px] text-[#718394]">إظهارها للحجز الإلكتروني للمرضى</span>
          </div>
        </label>

        <label className="flex items-center gap-2.5 bg-white border border-[#DFEAF0] rounded-xl px-3.5 py-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={isStaffBookable}
            onChange={(e) => update({ isStaffBookable: e.target.checked })}
            className="w-4 h-4 accent-[#087F8C] rounded"
          />
          <div>
            <span className="text-xs font-black text-[#172B3A] block">متاحة لحجز الموظفين</span>
            <span className="text-[10px] text-[#718394]">السماح بحجزها من لوحة التحكم</span>
          </div>
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <div>
          <label className="text-xs font-bold text-[#718394] mb-1.5 block">
            تاريخ بداية الإتاحة (اختياري)
          </label>
          <input
            type="date"
            value={value.availableFrom || ''}
            onChange={(e) => update({ availableFrom: e.target.value || null })}
            className={inputClass}
          />
        </div>
        <div>
          <label className="text-xs font-bold text-[#718394] mb-1.5 block">
            تاريخ نهاية الإتاحة (اختياري)
          </label>
          <input
            type="date"
            value={value.availableUntil || ''}
            onChange={(e) => update({ availableUntil: e.target.value || null })}
            className={inputClass}
          />
        </div>
        <div className="sm:col-span-2 lg:col-span-1">
          <label className="text-xs font-bold text-[#718394] mb-1.5 block">
            رسالة عدم الإتاحة (اختياري)
          </label>
          <input
            type="text"
            value={value.unavailableMessage || ''}
            onChange={(e) => update({ unavailableMessage: e.target.value })}
            className={inputClass}
            placeholder="مثال: متاحة قريباً أو يرجى الاتصال للاستعلام"
          />
        </div>
      </div>

      <div className="pt-2 border-t border-[#DFEAF0]">
        <label className="flex items-center gap-2.5 cursor-pointer mb-3">
          <input
            type="checkbox"
            checked={useCustomSchedule}
            onChange={(e) => toggleCustomSchedule(e.target.checked)}
            className="w-4 h-4 accent-[#087F8C] rounded"
          />
          <Clock size={15} className="text-[#087F8C]" />
          <span className="text-xs font-black text-[#172B3A]">
            تخصيص جدول أيام وساعات عمل مستقل لهذه الخدمة
          </span>
        </label>

        {useCustomSchedule && (
          <div className="space-y-2">
            {WEEKDAY_KEYS.map((key) => {
              const day = schedule[key];
              return (
                <div
                  key={key}
                  className={`rounded-xl border p-3 transition-colors ${
                    day.enabled
                      ? 'bg-white border-[#DFEAF0]'
                      : 'bg-[#F5FAFC]/70 border-[#DFEAF0]/70 opacity-80'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={day.enabled}
                        onChange={() => toggleDayEnabled(key)}
                        className="w-4 h-4 accent-[#087F8C] rounded"
                      />
                      <span className="font-black text-xs text-[#172B3A] min-w-[65px]">
                        {WEEKDAY_LABELS_AR[key]}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                          day.enabled
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border border-slate-200'
                        }`}
                      >
                        {day.enabled ? 'متاحة' : 'غير متاحة'}
                      </span>
                    </label>
                    {day.enabled && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => copyDayToEnabled(key)}
                          className="text-[10px] font-bold text-[#1769AA] hover:underline flex items-center gap-1"
                        >
                          <Copy size={11} /> نسخ للأيام المفعلة
                        </button>
                        <button
                          type="button"
                          onClick={() => addShiftToDay(key)}
                          className="text-[10px] font-bold bg-[#EBF8FA] text-[#087F8C] px-2 py-1 rounded-lg border border-[#B8E6EC] hover:bg-[#d8f1f5] flex items-center gap-1"
                        >
                          <Plus size={11} /> إضافة فترة
                        </button>
                      </div>
                    )}
                  </div>

                  {day.enabled && (
                    <div className="mt-2.5 space-y-2 pr-6">
                      {day.shifts.map((shift, idx) => (
                        <div key={idx} className="flex flex-wrap items-center gap-2">
                          <span className="text-[10px] font-bold text-[#718394]">فترة {idx + 1}:</span>
                          <label className="text-[10px] font-bold text-[#718394]">من</label>
                          <input
                            type="time"
                            value={shift.start}
                            onChange={(e) => updateShiftField(key, idx, 'start', e.target.value)}
                            className="bg-[#F5FAFC] border border-[#DFEAF0] rounded-lg px-2 py-1 text-xs font-bold text-[#172B3A] fv-num"
                          />
                          <label className="text-[10px] font-bold text-[#718394]">إلى</label>
                          <input
                            type="time"
                            value={shift.end}
                            onChange={(e) => updateShiftField(key, idx, 'end', e.target.value)}
                            className="bg-[#F5FAFC] border border-[#DFEAF0] rounded-lg px-2 py-1 text-xs font-bold text-[#172B3A] fv-num"
                          />
                          {day.shifts.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeShiftFromDay(key, idx)}
                              className="p-1 bg-red-50 text-red-600 rounded-lg hover:bg-red-100"
                              title="حذف الفترة"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
