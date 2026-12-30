import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Building2,
  CalendarOff,
  Clock,
  Copy,
  Edit2,
  MapPin,
  Phone,
  Plus,
  Power,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { EGYPT_CENTERS } from "./egyptData";
import type { StaffActor } from "./patientsService";
import type { PermissionUser } from "./permissions";
import {
  WEEKDAY_KEYS,
  WEEKDAY_LABELS_AR,
  canManageClinicLocations,
  createClinicLocation,
  createDefaultWeeklySchedule,
  formatLocationFullAddress,
  formatLocationWeeklySummary,
  formatShiftsArabic,
  toggleClinicLocationActive,
  updateClinicLocation,
  type ClinicLocation,
  type ClinicLocationInput,
  type LocationShift,
  type WeekdayKey,
  type WeeklySchedule,
} from "./clinicLocations";
import {
  CLOSED_EXCEPTION_TYPES,
  EXCEPTION_TYPE_LABELS_AR,
  createScheduleException,
  deleteScheduleException,
  listScheduleExceptions,
  toggleScheduleExceptionActive,
  updateScheduleException,
  validateScheduleException,
  validateStrictWeeklySchedule,
  type ScheduleException,
  type ScheduleExceptionInput,
  type ScheduleExceptionType,
} from "./scheduleAvailability";
import {
  resolveMainBranch,
  type DoctorBranchAssignment,
  type ServiceBranchAssignment,
} from "./branchService";

interface BranchDoctorOption {
  id: string;
  name: string;
  specialty?: string;
}

interface BranchServiceOption {
  id: string;
  title: string;
}

interface LocationsSettingsPanelProps {
  locations: ClinicLocation[];
  currentUser: PermissionUser;
  actor: StaffActor;
  inputClass: string;
  cardClass: string;
  onLocationsChanged: () => Promise<void> | void;
  onLocationSaved?: (location: ClinicLocation) => Promise<void> | void;
  doctors?: BranchDoctorOption[];
  services?: BranchServiceOption[];
  doctorAssignments?: DoctorBranchAssignment[];
  serviceAssignments?: ServiceBranchAssignment[];
  onAssignmentsChanged?: () => Promise<void> | void;
}

const emptyLocationForm = (displayOrder = 1): ClinicLocationInput => ({
  name: "",
  governorate: "",
  city: "",
  address: "",
  phone: "",
  notes: "",
  isActive: true,
  weeklySchedule: createDefaultWeeklySchedule(),
  displayOrder,
  branchCode: "",
  isMain: true,
  whatsappNumber: "",
  email: "",
  mapLocationUrl: "",
  branchSettings: {},
});

export const LocationsSettingsPanel: React.FC<LocationsSettingsPanelProps> = ({
  locations,
  currentUser,
  actor,
  inputClass,
  cardClass,
  onLocationsChanged,
  onLocationSaved,
}) => {
  const canManage = canManageClinicLocations(currentUser);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingLocation, setEditingLocation] = useState<ClinicLocation | null>(null);
  const [form, setForm] = useState<ClinicLocationInput>(() => emptyLocationForm());
  const [saving, setSaving] = useState(false);

  // Copy-to-selected-days state
  const [copySourceDay, setCopySourceDay] = useState<WeekdayKey | null>(null);
  const [copyTargetDays, setCopyTargetDays] = useState<WeekdayKey[]>([]);

  // Exceptional working hours / date overrides state
  const [exceptions, setExceptions] = useState<ScheduleException[]>([]);
  const [isExceptionFormOpen, setIsExceptionFormOpen] = useState(false);
  const [editingExceptionId, setEditingExceptionId] = useState<string | null>(null);
  const [savingException, setSavingException] = useState(false);
  const [exceptionForm, setExceptionForm] = useState<ScheduleExceptionInput>({
    locationId: null,
    exceptionDate: "",
    exceptionType: "holiday",
    isClosed: true,
    shifts: [{ start: "09:00", end: "17:00" }],
    reason: "",
    isActive: true,
  });

  const allLocations = useMemo(() => {
    return [...(locations || [])].sort((a, b) => {
      if (Boolean(a.isMain) !== Boolean(b.isMain)) return a.isMain ? -1 : 1;
      return (a.displayOrder || 999) - (b.displayOrder || 999);
    });
  }, [locations]);

  const singleLocation = useMemo(() => {
    if (!allLocations.length) return null;
    return resolveMainBranch(allLocations) || allLocations[0] || null;
  }, [allLocations]);

  const reloadExceptions = useCallback(async () => {
    try {
      const list = await listScheduleExceptions();
      setExceptions(list);
    } catch {
      // Keep current list on transient errors
    }
  }, []);

  useEffect(() => {
    if (!canManage) return;
    void reloadExceptions();
  }, [canManage, reloadExceptions]);

  if (!canManage) return null;

  const openAddForm = () => {
    setEditingLocation(null);
    const nextOrder = allLocations.reduce((m, l) => Math.max(m, l.displayOrder || 0), 0) + 1;
    const isFirst = allLocations.length === 0;
    setForm({
      ...emptyLocationForm(nextOrder),
      isMain: isFirst,
      isActive: true,
    });
    setIsFormOpen(true);
  };

  const openEditForm = (loc: ClinicLocation) => {
    setEditingLocation(loc);
    setForm({
      name: loc.name,
      governorate: loc.governorate,
      city: loc.city,
      address: loc.address,
      phone: loc.phone || "",
      notes: loc.notes || "",
      isActive: loc.isActive !== false,
      weeklySchedule: JSON.parse(JSON.stringify(loc.weeklySchedule)) as WeeklySchedule,
      displayOrder: loc.displayOrder || 1,
      branchCode: loc.branchCode || "",
      isMain: Boolean(loc.isMain),
      whatsappNumber: loc.whatsappNumber || "",
      email: loc.email || "",
      mapLocationUrl: loc.mapLocationUrl || "",
      branchSettings: loc.branchSettings ? { ...loc.branchSettings } : {},
    });
    setIsFormOpen(true);
  };

  const closeForm = () => {
    setIsFormOpen(false);
    setEditingLocation(null);
  };

  const toggleDayEnabled = (key: WeekdayKey) => {
    setForm((prev) => {
      const current = prev.weeklySchedule[key];
      const nextEnabled = !current.enabled;
      return {
        ...prev,
        weeklySchedule: {
          ...prev.weeklySchedule,
          [key]: {
            enabled: nextEnabled,
            shifts: current.shifts?.length ? current.shifts : [{ start: "09:00", end: "17:00" }],
          },
        },
      };
    });
  };

  const addShiftToDay = (key: WeekdayKey) => {
    setForm((prev) => {
      const current = prev.weeklySchedule[key];
      const lastShift = current.shifts[current.shifts.length - 1];
      const nextShift =
        lastShift?.end && lastShift.end < "17:00"
          ? { start: "17:00", end: "22:00" }
          : { start: "18:00", end: "22:00" };
      return {
        ...prev,
        weeklySchedule: {
          ...prev.weeklySchedule,
          [key]: {
            ...current,
            enabled: true,
            shifts: [...(current.shifts || []), nextShift],
          },
        },
      };
    });
  };

  const updateShiftField = (
    key: WeekdayKey,
    shiftIdx: number,
    field: "start" | "end",
    value: string,
  ) => {
    setForm((prev) => {
      const current = prev.weeklySchedule[key];
      const updatedShifts = current.shifts.map((s, i) =>
        i === shiftIdx ? { ...s, [field]: value } : s,
      );
      return {
        ...prev,
        weeklySchedule: {
          ...prev.weeklySchedule,
          [key]: { ...current, shifts: updatedShifts },
        },
      };
    });
  };

  const removeShiftFromDay = (key: WeekdayKey, shiftIdx: number) => {
    setForm((prev) => {
      const current = prev.weeklySchedule[key];
      if (current.shifts.length <= 1) return prev;
      return {
        ...prev,
        weeklySchedule: {
          ...prev.weeklySchedule,
          [key]: {
            ...current,
            shifts: current.shifts.filter((_, i) => i !== shiftIdx),
          },
        },
      };
    });
  };

  const copyDayShiftsToEnabledDays = (sourceKey: WeekdayKey) => {
    setForm((prev) => {
      const sourceShifts = prev.weeklySchedule[sourceKey]?.shifts || [];
      const cloned = sourceShifts.map((s) => ({ ...s }));
      const nextSchedule = { ...prev.weeklySchedule };
      for (const key of WEEKDAY_KEYS) {
        if (key !== sourceKey && nextSchedule[key].enabled) {
          nextSchedule[key] = { ...nextSchedule[key], shifts: cloned.map((s) => ({ ...s })) };
        }
      }
      return { ...prev, weeklySchedule: nextSchedule };
    });
    toast.success(`تم نسخ فترات يوم ${WEEKDAY_LABELS_AR[sourceKey]} لجميع أيام العمل المفعلة`);
  };

  const openCopyToSelected = (sourceKey: WeekdayKey) => {
    if (copySourceDay === sourceKey) {
      setCopySourceDay(null);
      setCopyTargetDays([]);
      return;
    }
    setCopySourceDay(sourceKey);
    setCopyTargetDays([]);
  };

  const applyCopyToSelectedDays = (sourceKey: WeekdayKey) => {
    if (copyTargetDays.length === 0) {
      toast.error("يرجى اختيار يوم واحد على الأقل للنسخ إليه");
      return;
    }
    setForm((prev) => {
      const sourceShifts = prev.weeklySchedule[sourceKey]?.shifts || [];
      const nextSchedule = { ...prev.weeklySchedule };
      for (const target of copyTargetDays) {
        if (target === sourceKey) continue;
        nextSchedule[target] = {
          enabled: true,
          shifts: sourceShifts.map((s) => ({ ...s })),
        };
      }
      return { ...prev, weeklySchedule: nextSchedule };
    });
    toast.success(
      `تم نسخ فترات يوم ${WEEKDAY_LABELS_AR[sourceKey]} إلى ${copyTargetDays.length} يوم محدد`,
    );
    setCopySourceDay(null);
    setCopyTargetDays([]);
  };

  const openAddExceptionForm = () => {
    setEditingExceptionId(null);
    setExceptionForm({
      locationId: singleLocation?.id || null,
      exceptionDate: "",
      exceptionType: "holiday",
      isClosed: true,
      shifts: [{ start: "09:00", end: "17:00" }],
      reason: "",
      isActive: true,
    });
    setIsExceptionFormOpen(true);
  };

  const openEditExceptionForm = (exc: ScheduleException) => {
    setEditingExceptionId(exc.id);
    setExceptionForm({
      locationId: exc.locationId || singleLocation?.id || null,
      exceptionDate: exc.exceptionDate,
      exceptionType: exc.exceptionType,
      isClosed: exc.isClosed,
      shifts: exc.shifts?.length ? exc.shifts.map((s) => ({ ...s })) : [{ start: "09:00", end: "17:00" }],
      reason: exc.reason || "",
      isActive: exc.isActive,
    });
    setIsExceptionFormOpen(true);
  };

  const handleSaveException = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateScheduleException(exceptionForm);
    if (!check.ok) {
      toast.error(check.message || "يرجى مراجعة بيانات الاستثناء");
      return;
    }
    setSavingException(true);
    try {
      const payload: ScheduleExceptionInput = {
        ...exceptionForm,
        locationId: exceptionForm.locationId || singleLocation?.id || null,
      };
      if (editingExceptionId) {
        await updateScheduleException(editingExceptionId, payload, actor.userId || null);
        toast.success("تم تحديث الاستثناء بنجاح");
      } else {
        await createScheduleException(payload, actor.userId || null);
        toast.success("تم حفظ الاستثناء بنجاح دون تعديل الجدول الأسبوعي المعتاد");
      }
      setIsExceptionFormOpen(false);
      setEditingExceptionId(null);
      await reloadExceptions();
      await onLocationsChanged();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "تعذر حفظ الاستثناء");
    } finally {
      setSavingException(false);
    }
  };

  const handleToggleException = async (exc: ScheduleException) => {
    try {
      await toggleScheduleExceptionActive(exc.id, !exc.isActive, actor.userId || null);
      toast.success(!exc.isActive ? "تم تفعيل الاستثناء" : "تم تعطيل الاستثناء مؤقتاً");
      await reloadExceptions();
      await onLocationsChanged();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "تعذر تحديث حالة الاستثناء");
    }
  };

  const handleDeleteException = async (exc: ScheduleException) => {
    try {
      await deleteScheduleException(exc.id);
      toast.success("تم حذف الاستثناء");
      await reloadExceptions();
      await onLocationsChanged();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "تعذر حذف الاستثناء");
    }
  };

  const handleSaveLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || form.name.trim().length < 2) {
      toast.error("يرجى إدخال اسم المكان");
      return;
    }
    if (!form.address.trim() || form.address.trim().length < 2) {
      toast.error("يرجى إدخال العنوان التفصيلي للمكان");
      return;
    }
    const scheduleValidation = validateStrictWeeklySchedule(form.weeklySchedule, true);
    if (!scheduleValidation.ok) {
      toast.error(scheduleValidation.message || "يرجى مراجعة أيام وساعات العمل");
      return;
    }

    setSaving(true);
    try {
      let savedLocation: ClinicLocation;
      if (editingLocation) {
        const payload: ClinicLocationInput = {
          ...form,
          isActive: editingLocation.isActive !== false,
          isMain: Boolean(editingLocation.isMain),
          displayOrder: editingLocation.displayOrder || 1,
          branchSettings: {
            ...(editingLocation.branchSettings || {}),
            ...(form.branchSettings || {}),
          },
        };
        savedLocation = await updateClinicLocation(
          editingLocation.id,
          payload,
          actor,
          editingLocation,
        );
        toast.success(`تم تحديث بيانات ومواعيد "${savedLocation.name}" بنجاح`);
        if (savedLocation.isMain || allLocations.length <= 1) {
          await onLocationSaved?.(savedLocation);
        }
      } else {
        const isFirst = allLocations.length === 0;
        const nextOrder = allLocations.reduce((m, l) => Math.max(m, l.displayOrder || 0), 0) + 1;
        const payload: ClinicLocationInput = {
          ...form,
          isActive: true,
          isMain: isFirst,
          displayOrder: nextOrder,
          branchSettings: { ...(form.branchSettings || {}) },
        };
        savedLocation = await createClinicLocation(payload, actor);
        toast.success(
          isFirst
            ? `تم حفظ بيانات المركز بنجاح`
            : `تمت إضافة مكان العمل الجديد "${savedLocation.name}" إلى الأماكن الحالية بنجاح`,
        );
        if (isFirst) {
          await onLocationSaved?.(savedLocation);
        }
      }
      await onLocationsChanged();
      closeForm();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "حدث خطأ أثناء حفظ بيانات المركز");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleLocationActive = async (loc: ClinicLocation) => {
    const nextActive = !loc.isActive;
    try {
      await toggleClinicLocationActive(loc.id, nextActive, actor, loc);
      toast.success(
        nextActive
          ? `تم تفعيل "${loc.name}" للحجز بنجاح`
          : `تم إيقاف "${loc.name}" مؤقتاً دون حذف بياناته`,
      );
      await onLocationsChanged();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "تعذر تحديث حالة مكان العمل");
    }
  };

  return (
    <div className={cardClass}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6 pb-4 border-b border-[#DFEAF0]">
        <div className="flex items-center gap-3">
          <div className="bg-[#087F8C]/10 p-2.5 rounded-xl text-[#087F8C]">
            <Building2 size={22} />
          </div>
          <div>
            <h3 className="text-lg font-black text-[#172B3A]">أماكن العمل ومواعيد العمل</h3>
            <p className="text-xs font-medium text-[#718394]">
              يمكنك إضافة أكثر من مكان عمل ومواعيد عمل مستقلة لتظهر تلقائياً للاختيار في نموذج
              الحجز
            </p>
          </div>
        </div>
        {!isFormOpen && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openAddForm}
              className="fv-btn-primary px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2"
            >
              <Plus size={16} />{" "}
              {singleLocation ? "إضافة مكان عمل ومواعيد جديدة" : "إضافة بيانات المركز"}
            </button>
          </div>
        )}
      </div>

      {isFormOpen && (
        <form
          onSubmit={handleSaveLocation}
          className="bg-[#F5FAFC] p-5 md:p-6 rounded-2xl border border-[#25B8C7]/40 mb-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-[#DFEAF0] pb-3">
            <h4 className="font-black text-base text-[#172B3A] flex items-center gap-2">
              {editingLocation ? (
                <Edit2 size={18} className="text-[#087F8C]" />
              ) : (
                <Plus size={18} className="text-[#087F8C]" />
              )}
              {editingLocation
                ? `تعديل بيانات: ${editingLocation.name}`
                : singleLocation
                  ? "إضافة عنوان ومواعيد مركز جديدة"
                  : "إعداد عنوان ومواعيد المركز الطبي"}
            </h4>
            <button
              type="button"
              onClick={closeForm}
              className="p-1.5 rounded-lg text-[#718394] hover:bg-white hover:text-[#172B3A]"
              title="إغلاق"
            >
              <X size={18} />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-bold text-[#718394] mb-1.5 block">
                اسم المركز *
              </label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                className={inputClass}
                placeholder="مثال: مركز طب وجراحة العيون"
                required
              />
            </div>

            <div>
              <label className="text-xs font-bold text-[#718394] mb-1.5 block">
                رقم هاتف المكان (اختياري)
              </label>
              <input
                type="tel"
                value={form.phone || ""}
                onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))}
                className={`${inputClass} fv-num text-left`}
                dir="ltr"
                placeholder="01xxxxxxxxx"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-[#718394] mb-1.5 block">المحافظة</label>
              <select
                value={form.governorate}
                onChange={(e) => setForm((p) => ({ ...p, governorate: e.target.value, city: "" }))}
                className={inputClass}
              >
                <option value="">-- اختر المحافظة (اختياري) --</option>
                {Object.keys(EGYPT_CENTERS).map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-bold text-[#718394] mb-1.5 block">
                المدينة / المركز
              </label>
              {form.governorate && EGYPT_CENTERS[form.governorate] ? (
                <select
                  value={form.city}
                  onChange={(e) => setForm((p) => ({ ...p, city: e.target.value }))}
                  className={inputClass}
                >
                  <option value="">-- اختر المدينة / المركز --</option>
                  {EGYPT_CENTERS[form.governorate].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={form.city}
                  onChange={(e) => setForm((p) => ({ ...p, city: e.target.value }))}
                  className={inputClass}
                  placeholder="أدخل المدينة أو المركز"
                />
              )}
            </div>

            <div className="md:col-span-2">
              <label className="text-xs font-bold text-[#718394] mb-1.5 block">
                العنوان التفصيلي للمكان *
              </label>
              <input
                type="text"
                value={form.address}
                onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))}
                className={inputClass}
                placeholder="الشارع، المبنى، الدور، علامة مميزة..."
                required
              />
            </div>

            <div>
              <label className="text-xs font-bold text-[#718394] mb-1.5 block">
                واتساب المركز (اختياري)
              </label>
              <input
                type="tel"
                value={form.whatsappNumber || ""}
                onChange={(e) => setForm((p) => ({ ...p, whatsappNumber: e.target.value }))}
                className={`${inputClass} fv-num text-left`}
                dir="ltr"
                placeholder="01xxxxxxxxx"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-[#718394] mb-1.5 block">
                البريد الإلكتروني للمركز (اختياري)
              </label>
              <input
                type="email"
                value={form.email || ""}
                onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
                className={`${inputClass} fv-mono text-left`}
                dir="ltr"
                placeholder="info@clinic.com"
              />
            </div>

            <div className="md:col-span-2">
              <label className="text-xs font-bold text-[#718394] mb-1.5 block">
                رابط الموقع على الخريطة (اختياري)
              </label>
              <input
                type="url"
                value={form.mapLocationUrl || ""}
                onChange={(e) => setForm((p) => ({ ...p, mapLocationUrl: e.target.value }))}
                className={`${inputClass} text-left`}
                dir="ltr"
                placeholder="https://maps.google.com/..."
              />
            </div>

            <div>
              <label className="text-xs font-bold text-[#718394] mb-1.5 block">
                ترويسة الإيصالات (اختياري)
              </label>
              <input
                type="text"
                value={form.branchSettings?.receiptHeader || ""}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    branchSettings: { ...(p.branchSettings || {}), receiptHeader: e.target.value },
                  }))
                }
                className={inputClass}
                placeholder="مثال: مركز العيون - خدمة العملاء"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-[#718394] mb-1.5 block">
                الحد الأقصى اليومي للحجوزات (اختياري)
              </label>
              <input
                type="number"
                min={0}
                value={form.branchSettings?.maxDailyBookingsOverride ?? ""}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    branchSettings: {
                      ...(p.branchSettings || {}),
                      maxDailyBookingsOverride: e.target.value ? Number(e.target.value) : null,
                    },
                  }))
                }
                className={`${inputClass} fv-num`}
                placeholder="تركه فارغاً لاستخدام الإعداد العام"
              />
            </div>
          </div>

          <div className="space-y-3 pt-2 border-t border-[#DFEAF0]">
            <div className="flex items-center justify-between">
              <h5 className="font-black text-sm text-[#172B3A] flex items-center gap-2">
                <Clock size={16} className="text-[#087F8C]" /> جدول أيام وساعات العمل (متعدد
                الفترات)
              </h5>
              <span className="text-[11px] text-[#718394] font-medium">
                يمكنك إضافة أكثر من فترة عمل في اليوم الواحد
              </span>
            </div>

            <div className="space-y-2.5">
              {WEEKDAY_KEYS.map((key) => {
                const day = form.weeklySchedule[key];
                return (
                  <div
                    key={key}
                    className={`rounded-xl border p-3.5 transition-colors ${
                      day.enabled
                        ? "bg-white border-[#DFEAF0]"
                        : "bg-[#F5FAFC]/70 border-[#DFEAF0]/70 opacity-80"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="flex items-center gap-2.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={day.enabled}
                          onChange={() => toggleDayEnabled(key)}
                          className="w-4 h-4 accent-[#087F8C] rounded"
                        />
                        <span className="font-black text-sm text-[#172B3A] min-w-[70px]">
                          {WEEKDAY_LABELS_AR[key]}
                        </span>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                            day.enabled
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : "bg-slate-100 text-slate-500 border border-slate-200"
                          }`}
                        >
                          {day.enabled ? "يوم عمل" : "إجازة"}
                        </span>
                      </label>

                      {day.enabled && (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openCopyToSelected(key)}
                            className="text-[11px] font-bold text-[#087F8C] hover:underline flex items-center gap-1"
                            title="نسخ فترات هذا اليوم لأيام محددة"
                          >
                            <Copy size={12} /> نسخ لأيام محددة
                          </button>
                          <button
                            type="button"
                            onClick={() => copyDayShiftsToEnabledDays(key)}
                            className="text-[11px] font-bold text-[#1769AA] hover:underline flex items-center gap-1"
                            title="نسخ فترات هذا اليوم لباقي الأيام المفعلة"
                          >
                            <Copy size={12} /> نسخ للأيام المفعلة
                          </button>
                          <button
                            type="button"
                            onClick={() => addShiftToDay(key)}
                            className="text-[11px] font-bold bg-[#EBF8FA] text-[#087F8C] px-2.5 py-1 rounded-lg border border-[#B8E6EC] hover:bg-[#d8f1f5] flex items-center gap-1"
                          >
                            <Plus size={12} /> إضافة فترة
                          </button>
                        </div>
                      )}
                    </div>

                    {day.enabled && copySourceDay === key && (
                      <div className="mt-3 p-3 rounded-xl bg-[#F5FAFC] border border-[#25B8C7]/35 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {WEEKDAY_KEYS.filter((tk) => tk !== key).map((tk) => {
                            const checked = copyTargetDays.includes(tk);
                            return (
                              <label
                                key={tk}
                                className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border cursor-pointer flex items-center gap-1.5 ${
                                  checked
                                    ? "bg-[#EBF8FA] border-[#087F8C] text-[#087F8C]"
                                    : "bg-white border-[#DFEAF0] text-[#718394]"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setCopyTargetDays((prev) =>
                                      prev.includes(tk)
                                        ? prev.filter((d) => d !== tk)
                                        : [...prev, tk],
                                    )
                                  }
                                  className="w-3.5 h-3.5 accent-[#087F8C]"
                                />
                                {WEEKDAY_LABELS_AR[tk]}
                              </label>
                            );
                          })}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => applyCopyToSelectedDays(key)}
                            className="fv-btn-primary text-[11px] font-bold px-3 py-1.5 rounded-lg"
                          >
                            تطبيق النسخ
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCopySourceDay(null);
                              setCopyTargetDays([]);
                            }}
                            className="text-[11px] font-bold text-[#718394] px-2.5 py-1.5 rounded-lg bg-white border border-[#DFEAF0]"
                          >
                            إلغاء
                          </button>
                        </div>
                      </div>
                    )}

                    {day.enabled && (
                      <div className="mt-3 space-y-2 pr-6">
                        {day.shifts.map((shift, idx) => (
                          <div key={idx} className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] font-bold text-[#718394]">
                              فترة {idx + 1}:
                            </span>
                            <label className="text-[11px] font-bold text-[#718394]">من</label>
                            <input
                              type="time"
                              value={shift.start}
                              onChange={(e) => updateShiftField(key, idx, "start", e.target.value)}
                              className="bg-[#F5FAFC] border border-[#DFEAF0] rounded-lg px-2.5 py-1.5 text-xs font-bold text-[#172B3A] fv-num"
                              required
                            />
                            <label className="text-[11px] font-bold text-[#718394]">إلى</label>
                            <input
                              type="time"
                              value={shift.end}
                              onChange={(e) => updateShiftField(key, idx, "end", e.target.value)}
                              className="bg-[#F5FAFC] border border-[#DFEAF0] rounded-lg px-2.5 py-1.5 text-xs font-bold text-[#172B3A] fv-num"
                              required
                            />
                            {day.shifts.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeShiftFromDay(key, idx)}
                                className="p-1.5 bg-red-50 text-red-600 rounded-lg hover:bg-red-100"
                                title="حذف الفترة"
                              >
                                <Trash2 size={14} />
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
          </div>

          <div className="flex flex-wrap justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={closeForm}
              className="px-5 py-2.5 rounded-xl border border-[#DFEAF0] bg-white text-[#718394] font-bold text-xs hover:text-[#172B3A]"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="fv-btn-primary px-6 py-2.5 rounded-xl font-black text-xs flex items-center gap-2 disabled:opacity-60"
            >
              <Save size={16} />
              {saving ? "جاري الحفظ..." : editingLocation ? "حفظ التعديلات" : "حفظ المكان"}
            </button>
          </div>
        </form>
      )}

      {allLocations.length === 0 ? (
        <div className="bg-[#F5FAFC] border border-dashed border-[#DFEAF0] rounded-2xl p-6 text-center">
          <MapPin size={28} className="text-[#087F8C]/50 mx-auto mb-2" />
          <p className="font-bold text-sm text-[#172B3A]">لم يتم إعداد بيانات عنوان المركز بعد</p>
          <p className="text-xs text-[#718394] mt-1">
            حالياً يعمل نظام الحجز بمواعيد العمل العامة أعلاه. يمكنك إضافة مكان عمل وجدول عمله
            الأسبوعي هنا.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {allLocations.map((loc) => {
            const fullAddress = formatLocationFullAddress(loc);
            const summary = formatLocationWeeklySummary(loc);

            return (
              <div
                key={loc.id}
                className={`rounded-2xl border p-4 md:p-5 transition-all ${
                  loc.isActive
                    ? "bg-[#F5FAFC] border-[#DFEAF0]"
                    : "bg-[#F5FAFC]/60 border-[#DFEAF0]/70 opacity-80"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-black text-base text-[#172B3A]">{loc.name}</h4>
                      {loc.isMain && (
                        <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full border bg-[#EBF8FA] text-[#087F8C] border-[#B8E6EC]">
                          المكان الرئيسي
                        </span>
                      )}
                      <span
                        className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                          loc.isActive
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : "bg-amber-50 text-amber-700 border-amber-200"
                        }`}
                      >
                        {loc.isActive ? "مفعل للحجز" : "متوقف مؤقتاً"}
                      </span>
                    </div>
                    <p className="text-xs font-bold text-[#718394] flex items-center gap-1.5">
                      <MapPin size={13} className="text-[#087F8C] shrink-0" />
                      <span>{fullAddress}</span>
                    </p>
                    {loc.phone && (
                      <p className="text-xs font-bold text-[#718394] flex items-center gap-1.5 fv-num">
                        <Phone size={13} className="text-[#087F8C] shrink-0" />
                        <span dir="ltr">{loc.phone}</span>
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleLocationActive(loc)}
                      className={`px-3 py-1.5 rounded-xl border font-bold text-xs flex items-center gap-1.5 ${
                        loc.isActive
                          ? "bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100"
                          : "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                      }`}
                    >
                      <Power size={13} /> {loc.isActive ? "إيقاف مؤقت" : "تفعيل"}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditForm(loc)}
                      className="px-3 py-1.5 rounded-xl bg-white border border-[#DFEAF0] text-[#087F8C] hover:border-[#087F8C] font-bold text-xs flex items-center gap-1.5"
                    >
                      <Edit2 size={14} /> تعديل
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-3 border-t border-[#DFEAF0]/80">
                  {summary.openDays.map((d) => (
                    <div
                      key={d.key}
                      className="bg-white rounded-xl border border-[#DFEAF0] px-3 py-2 text-xs"
                    >
                      <span className="font-black text-[#172B3A] block">{d.dayLabel}</span>
                      <span className="text-[11px] font-bold text-[#087F8C] fv-num">
                        {d.shiftsText}
                      </span>
                    </div>
                  ))}
                  {summary.closedDaysLabel.length > 0 && (
                    <div className="bg-slate-100/80 rounded-xl border border-slate-200 px-3 py-2 text-xs">
                      <span className="font-bold text-[#718394] block">أيام الإجازة</span>
                      <span className="text-[11px] font-medium text-[#718394]">
                        {summary.closedDaysLabel.join("، ")}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Exceptional Working Hours, Official Holidays & Temporary Closures */}
      <div className="mt-6 pt-6 border-t border-[#DFEAF0] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="bg-[#087F8C]/10 p-2 rounded-xl text-[#087F8C]">
              <CalendarOff size={18} />
            </div>
            <div>
              <h4 className="font-black text-sm text-[#172B3A]">
                الإجازات الاستثنائية وأيام العمل الخاصة
              </h4>
              <p className="text-[11px] text-[#718394] font-medium">
                أضف إجازة رسمية أو إغلاقاً مؤقتاً أو يوم عمل استثنائياً دون تعديل الجدول الأسبوعي المعتاد
              </p>
            </div>
          </div>
          {!isExceptionFormOpen && (
            <button
              type="button"
              onClick={openAddExceptionForm}
              className="px-3.5 py-2 rounded-xl bg-white border border-[#DFEAF0] text-[#087F8C] hover:border-[#087F8C] font-bold text-xs flex items-center gap-1.5"
            >
              <Plus size={14} /> إضافة استثناء تاريخ
            </button>
          )}
        </div>

        {isExceptionFormOpen && (
          <form
            onSubmit={handleSaveException}
            className="bg-[#F5FAFC] p-4 rounded-2xl border border-[#25B8C7]/40 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#DFEAF0] pb-2.5">
              <h5 className="font-black text-xs text-[#172B3A]">
                {editingExceptionId ? "تعديل استثناء التاريخ" : "إضافة إجازة أو يوم عمل استثنائي"}
              </h5>
              <button
                type="button"
                onClick={() => {
                  setIsExceptionFormOpen(false);
                  setEditingExceptionId(null);
                }}
                className="p-1 rounded-lg text-[#718394] hover:bg-white"
              >
                <X size={16} />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-bold text-[#718394] mb-1 block">التاريخ *</label>
                <input
                  type="date"
                  required
                  value={exceptionForm.exceptionDate}
                  onChange={(e) =>
                    setExceptionForm((p) => ({ ...p, exceptionDate: e.target.value }))
                  }
                  className={inputClass}
                />
              </div>

              <div>
                <label className="text-xs font-bold text-[#718394] mb-1 block">نوع الاستثناء *</label>
                <select
                  value={exceptionForm.exceptionType}
                  onChange={(e) => {
                    const nextType = e.target.value as ScheduleExceptionType;
                    const defaultClosed = CLOSED_EXCEPTION_TYPES.includes(nextType);
                    setExceptionForm((p) => ({
                      ...p,
                      exceptionType: nextType,
                      isClosed: defaultClosed,
                      shifts: p.shifts?.length ? p.shifts : [{ start: "09:00", end: "17:00" }],
                    }));
                  }}
                  className={inputClass}
                >
                  {(Object.keys(EXCEPTION_TYPE_LABELS_AR) as ScheduleExceptionType[]).map((t) => (
                    <option key={t} value={t}>
                      {EXCEPTION_TYPE_LABELS_AR[t]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs font-bold text-[#718394] mb-1 block">
                  السبب / ملاحظة (اختياري)
                </label>
                <input
                  type="text"
                  value={exceptionForm.reason || ""}
                  onChange={(e) => setExceptionForm((p) => ({ ...p, reason: e.target.value }))}
                  className={inputClass}
                  placeholder="مثال: إجازة رسمية / صيانة طارئة"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-[#172B3A]">
                <input
                  type="radio"
                  name="exc-mode"
                  checked={exceptionForm.isClosed}
                  onChange={() => setExceptionForm((p) => ({ ...p, isClosed: true }))}
                  className="accent-[#087F8C]"
                />
                مغلق بالكامل في هذا اليوم
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-[#172B3A]">
                <input
                  type="radio"
                  name="exc-mode"
                  checked={!exceptionForm.isClosed}
                  onChange={() =>
                    setExceptionForm((p) => ({
                      ...p,
                      isClosed: false,
                      shifts: p.shifts?.length ? p.shifts : [{ start: "09:00", end: "17:00" }],
                    }))
                  }
                  className="accent-[#087F8C]"
                />
                مفتوح بساعات عمل استثنائية
              </label>
            </div>

            {!exceptionForm.isClosed && (
              <div className="space-y-2 bg-white border border-[#DFEAF0] rounded-xl p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black text-[#172B3A]">فترات العمل الاستثنائية</span>
                  <button
                    type="button"
                    onClick={() =>
                      setExceptionForm((p) => ({
                        ...p,
                        shifts: [...(p.shifts || []), { start: "17:00", end: "22:00" }],
                      }))
                    }
                    className="text-[11px] font-bold bg-[#EBF8FA] text-[#087F8C] px-2.5 py-1 rounded-lg border border-[#B8E6EC] flex items-center gap-1"
                  >
                    <Plus size={12} /> إضافة فترة
                  </button>
                </div>
                {(exceptionForm.shifts || []).map((sh: LocationShift, idx: number) => (
                  <div key={idx} className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-bold text-[#718394]">فترة {idx + 1}:</span>
                    <label className="text-[11px] font-bold text-[#718394]">من</label>
                    <input
                      type="time"
                      required
                      value={sh.start}
                      onChange={(e) =>
                        setExceptionForm((p) => ({
                          ...p,
                          shifts: p.shifts.map((item, i) =>
                            i === idx ? { ...item, start: e.target.value } : item,
                          ),
                        }))
                      }
                      className="bg-[#F5FAFC] border border-[#DFEAF0] rounded-lg px-2.5 py-1.5 text-xs font-bold text-[#172B3A] fv-num"
                    />
                    <label className="text-[11px] font-bold text-[#718394]">إلى</label>
                    <input
                      type="time"
                      required
                      value={sh.end}
                      onChange={(e) =>
                        setExceptionForm((p) => ({
                          ...p,
                          shifts: p.shifts.map((item, i) =>
                            i === idx ? { ...item, end: e.target.value } : item,
                          ),
                        }))
                      }
                      className="bg-[#F5FAFC] border border-[#DFEAF0] rounded-lg px-2.5 py-1.5 text-xs font-bold text-[#172B3A] fv-num"
                    />
                    {exceptionForm.shifts.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setExceptionForm((p) => ({
                            ...p,
                            shifts: p.shifts.filter((_, i) => i !== idx),
                          }))
                        }
                        className="p-1.5 bg-red-50 text-red-600 rounded-lg hover:bg-red-100"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsExceptionFormOpen(false);
                  setEditingExceptionId(null);
                }}
                className="px-4 py-2 rounded-xl border border-[#DFEAF0] bg-white text-[#718394] font-bold text-xs"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={savingException}
                className="fv-btn-primary px-5 py-2 rounded-xl font-black text-xs flex items-center gap-1.5 disabled:opacity-60"
              >
                <Save size={14} />
                {savingException ? "جاري الحفظ..." : editingExceptionId ? "حفظ التعديل" : "حفظ الاستثناء"}
              </button>
            </div>
          </form>
        )}

        {exceptions.length === 0 ? (
          <div className="bg-[#F5FAFC] border border-dashed border-[#DFEAF0] rounded-xl p-4 text-center text-xs text-[#718394] font-medium">
            لا توجد إجازات استثنائية أو أيام عمل خاصة مسجلة حالياً.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {exceptions.map((exc) => (
              <div
                key={exc.id}
                className={`rounded-xl border p-3.5 flex items-start justify-between gap-3 ${
                  exc.isActive
                    ? "bg-white border-[#DFEAF0]"
                    : "bg-[#F5FAFC]/70 border-[#DFEAF0]/70 opacity-75"
                }`}
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-black text-xs text-[#172B3A] fv-num">
                      {exc.exceptionDate}
                    </span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${
                        exc.isClosed
                          ? "bg-red-50 text-red-700 border-red-200"
                          : "bg-emerald-50 text-emerald-700 border-emerald-200"
                      }`}
                    >
                      {EXCEPTION_TYPE_LABELS_AR[exc.exceptionType]}
                    </span>
                    {!exc.isActive && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 border border-slate-200">
                        معطل
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-bold text-[#087F8C] fv-num">
                    {exc.isClosed ? "مغلق بالكامل" : formatShiftsArabic(exc.shifts)}
                  </p>
                  {exc.reason && (
                    <p className="text-[11px] text-[#718394] font-medium truncate">{exc.reason}</p>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleException(exc)}
                    className={`p-1.5 rounded-lg border ${
                      exc.isActive
                        ? "text-amber-600 border-amber-200 bg-amber-50 hover:bg-amber-100"
                        : "text-emerald-600 border-emerald-200 bg-emerald-50 hover:bg-emerald-100"
                    }`}
                    title={exc.isActive ? "تعطيل مؤقت" : "تفعيل"}
                  >
                    <Power size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditExceptionForm(exc)}
                    className="p-1.5 rounded-lg border border-[#DFEAF0] text-[#087F8C] bg-white hover:border-[#087F8C]"
                    title="تعديل"
                  >
                    <Edit2 size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteException(exc)}
                    className="p-1.5 rounded-lg bg-red-50 text-red-600 border border-red-200 hover:bg-red-100"
                    title="حذف"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
