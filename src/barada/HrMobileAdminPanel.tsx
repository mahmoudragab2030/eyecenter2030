// HR Administration & Monitoring panel for Mobile Biometric Attendance (strictly additive tab).
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  MapPin,
  RefreshCw,
  Save,
  ShieldAlert,
  Smartphone,
  Trash2,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import type { StaffActor } from './patientsService';
import { normalizeGoogleMapsUrl, parseWorkplaceCoordsInput } from './hrMobileLogic';
import {
  approveEmployeeDevice,
  loadHrMobileAdminBundle,
  purgeExpiredLocationLogs,
  reviewAttendanceRequest,
  revokeEmployeeAuthenticator,
  revokeEmployeeDevice,
  saveHrMobileSettings,
} from './hrMobileService';
import {
  HR_ATTENDANCE_REQUEST_STATUS_LABELS,
  HR_ATTENDANCE_REQUEST_TYPE_LABELS,
  HR_DEVICE_STATUS_LABELS,
  HR_MOBILE_EVENT_STATUS_LABELS,
  HR_MOBILE_EVENT_TYPE_LABELS,
  type HrAttendanceRequestRecord,
  type HrMobileAdminBundle,
  type HrMobileAttendanceSettingsRecord,
} from './hrMobileTypes';
import type { HrAdvanceRecord, HrAttendanceRecord, HrEmployeeRecord, HrSettingsRecord } from './hrTypes';

export interface HrMobileAdminPanelProps {
  employees: HrEmployeeRecord[];
  hrSettings: HrSettingsRecord;
  existingAttendanceRecords: HrAttendanceRecord[];
  existingAdvances: HrAdvanceRecord[];
  actor: StaffActor;
  canManageDevices: boolean;
  canManageLocationSettings: boolean;
  canManageRequests: boolean;
  cardClass: string;
  inputClass: string;
  onDataChanged?: () => void;
}

type AdminSection = 'monitor' | 'devices' | 'requests' | 'settings';

export const HrMobileAdminPanel: React.FC<HrMobileAdminPanelProps> = ({
  employees,
  hrSettings,
  existingAttendanceRecords,
  existingAdvances,
  actor,
  canManageDevices,
  canManageLocationSettings,
  canManageRequests,
  cardClass,
  inputClass,
  onDataChanged,
}) => {
  const [section, setSection] = useState<AdminSection>('monitor');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [bundle, setBundle] = useState<HrMobileAdminBundle | null>(null);
  const [draftSettings, setDraftSettings] = useState<HrMobileAttendanceSettingsRecord | null>(null);
  const [revokeReasonById, setRevokeReasonById] = useState<Record<string, string>>({});
  const [decisionNoteById, setDecisionNoteById] = useState<Record<string, string>>({});
  const [eventFilter, setEventFilter] = useState<'all' | 'accepted' | 'rejected'>('all');
  const [locating, setLocating] = useState(false);
  const [coordsPasteInput, setCoordsPasteInput] = useState('');
  const [locationErrorMsg, setLocationErrorMsg] = useState('');

  const employeeById = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const data = await loadHrMobileAdminBundle();
      setBundle(data);
      setDraftSettings(data.settings);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر تحميل بيانات مراقبة الحضور بالهاتف');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const filteredEvents = useMemo(() => {
    const evts = bundle?.events || [];
    return eventFilter === 'all' ? evts : evts.filter((e) => e.eventStatus === eventFilter);
  }, [bundle?.events, eventFilter]);

  const pendingDevicesCount = useMemo(() => (bundle?.devices || []).filter((d) => d.status === 'pending').length, [bundle?.devices]);
  const pendingRequestsCount = useMemo(() => (bundle?.requests || []).filter((r) => r.status === 'pending').length, [bundle?.requests]);

  const applyDetectedCoords = (latitude: number, longitude: number, accuracy?: number) => {
    setDraftSettings((prev) =>
      prev
        ? {
            ...prev,
            workplaceLatitude: Math.round(latitude * 1000000) / 1000000,
            workplaceLongitude: Math.round(longitude * 1000000) / 1000000,
          }
        : prev,
    );
    setLocationErrorMsg('');
    const accText = Number.isFinite(accuracy) ? ` (الدقة التقريبية ±${Math.round(accuracy!)} م)` : '';
    toast.success(`تم التقاط إحداثيات موقعك الحالي بنجاح${accText}`);
  };

  const formatGeoError = (err: GeolocationPositionError): string => {
    if (err.code === err.PERMISSION_DENIED) {
      return 'تم منع الوصول للموقع من المتصفح أو إطار المعاينة. يمكنك السماح بالموقع أو لصق رابط Google Maps / الإحداثيات أدناه.';
    }
    if (err.code === err.TIMEOUT) {
      return 'انتهت مهلة تحديد الموقع. حاول مجدداً أو الصق رابط Google Maps / الإحداثيات مباشرة أدناه.';
    }
    return 'تعذر تحديد الموقع الجغرافي على هذا الجهاز (قد لا تتوفر خدمة GPS). يمكنك لصق رابط Google Maps أو الإحداثيات أدناه.';
  };

  const handleUseCurrentLocation = () => {
    setLocationErrorMsg('');
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      const msg = 'يتطلب تحديد الموقع اتصالاً آمناً (HTTPS). يمكنك لصق رابط Google Maps أو الإحداثيات مباشرة أدناه.';
      setLocationErrorMsg(msg);
      toast.error(msg);
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      const msg = 'المتصفح لا يدعم تحديد الموقع الجغرافي. يمكنك لصق رابط Google Maps أو الإحداثيات مباشرة أدناه.';
      setLocationErrorMsg(msg);
      toast.error(msg);
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        applyDetectedCoords(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
      },
      (err) => {
        // Retry once with lower accuracy (helps desktops/laptops via Wi-Fi/network location)
        if (err.code === err.TIMEOUT || err.code === err.POSITION_UNAVAILABLE) {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              setLocating(false);
              applyDetectedCoords(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
            },
            (fallbackErr) => {
              setLocating(false);
              const msg = formatGeoError(fallbackErr);
              setLocationErrorMsg(msg);
              toast.error(msg);
            },
            { enableHighAccuracy: false, timeout: 12000, maximumAge: 60000 },
          );
          return;
        }
        setLocating(false);
        const msg = formatGeoError(err);
        setLocationErrorMsg(msg);
        toast.error(msg);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  };

  const applyLocationInput = (
    rawInput: string,
    options?: { silentError?: boolean },
  ): { applied: boolean; workplaceMapsUrl?: string | null; workplaceLatitude?: number | null; workplaceLongitude?: number | null } => {
    const text = rawInput.trim();
    if (!text) return { applied: false };

    const mapsUrl = normalizeGoogleMapsUrl(text);
    const parsedCoords = parseWorkplaceCoordsInput(text);

    if (mapsUrl) {
      setDraftSettings((prev) =>
        prev
          ? {
              ...prev,
              workplaceMapsUrl: mapsUrl,
              workplaceLatitude: parsedCoords ? parsedCoords.latitude : prev.workplaceLatitude,
              workplaceLongitude: parsedCoords ? parsedCoords.longitude : prev.workplaceLongitude,
            }
          : prev,
      );
      setCoordsPasteInput('');
      setLocationErrorMsg('');
      toast.success(
        parsedCoords
          ? `تم اعتماد رابط Google Maps والإحداثيات بنجاح (${parsedCoords.latitude}, ${parsedCoords.longitude})`
          : 'تم اعتماد رابط Google Maps مباشرة بدون الحاجة لإحداثيات',
      );
      return {
        applied: true,
        workplaceMapsUrl: mapsUrl,
        ...(parsedCoords
          ? { workplaceLatitude: parsedCoords.latitude, workplaceLongitude: parsedCoords.longitude }
          : {}),
      };
    }

    if (parsedCoords) {
      setDraftSettings((prev) =>
        prev
          ? {
              ...prev,
              workplaceLatitude: parsedCoords.latitude,
              workplaceLongitude: parsedCoords.longitude,
            }
          : prev,
      );
      setCoordsPasteInput('');
      setLocationErrorMsg('');
      toast.success(`تم اعتماد الإحداثيات بنجاح (${parsedCoords.latitude}, ${parsedCoords.longitude})`);
      return {
        applied: true,
        workplaceLatitude: parsedCoords.latitude,
        workplaceLongitude: parsedCoords.longitude,
      };
    }

    if (!options?.silentError) {
      const msg = 'يرجى لصق رابط Google Maps صحيح أو إحداثيات بصيغة: 30.0444, 31.2357';
      setLocationErrorMsg(msg);
      toast.error(msg);
    }
    return { applied: false };
  };

  const handleExtractCoords = (inputRaw?: string) => {
    applyLocationInput(inputRaw ?? coordsPasteInput, { silentError: false });
  };

  const handleCoordsPasteChange = (val: string) => {
    setCoordsPasteInput(val);
    if (normalizeGoogleMapsUrl(val) || parseWorkplaceCoordsInput(val)) {
      applyLocationInput(val, { silentError: true });
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftSettings) return;
    let payloadToSave = draftSettings;
    if (coordsPasteInput.trim()) {
      const res = applyLocationInput(coordsPasteInput, { silentError: false });
      if (!res.applied) return;
      payloadToSave = {
        ...draftSettings,
        ...(res.workplaceMapsUrl !== undefined ? { workplaceMapsUrl: res.workplaceMapsUrl } : {}),
        ...(res.workplaceLatitude !== undefined ? { workplaceLatitude: res.workplaceLatitude } : {}),
        ...(res.workplaceLongitude !== undefined ? { workplaceLongitude: res.workplaceLongitude } : {}),
      };
    }
    setBusy(true);
    try {
      await saveHrMobileSettings(payloadToSave, actor);
      setLocationErrorMsg('');
      toast.success('تم حفظ إعدادات الحضور بالهاتف بنجاح');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر حفظ الإعدادات');
    } finally {
      setBusy(false);
    }
  };

  const handlePurgeExpired = async () => {
    setBusy(true);
    try {
      const removed = await purgeExpiredLocationLogs(actor);
      toast.success(removed > 0 ? `تم حذف ${removed} سجل موقع جغرافي منتهي الصلاحية` : 'لا توجد سجلات موقع منتهية الصلاحية حالياً');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر تنظيف السجلات');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveDevice = async (deviceId: string) => {
    const device = bundle?.devices.find((d) => d.id === deviceId);
    if (!device || !bundle) return;
    setBusy(true);
    try {
      await approveEmployeeDevice({
        device,
        enforceSingleDevice: bundle.settings.enforceSingleDevice,
        actor,
        employeeName: employeeById.get(device.employeeId)?.fullName,
      });
      toast.success('تم اعتماد الهاتف بنجاح');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر اعتماد الهاتف');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    const device = bundle?.devices.find((d) => d.id === deviceId);
    if (!device) return;
    const reason = (revokeReasonById[deviceId] || '').trim();
    if (!reason) {
      toast.error('يرجى كتابة سبب إيقاف الجهاز أولاً');
      return;
    }
    setBusy(true);
    try {
      await revokeEmployeeDevice({
        device,
        reason,
        actor,
        employeeName: employeeById.get(device.employeeId)?.fullName,
      });
      toast.success('تم إيقاف الهاتف وتعطيل مفاتيح الأمان المرتبطة به');
      setRevokeReasonById((prev) => ({ ...prev, [deviceId]: '' }));
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر إيقاف الهاتف');
    } finally {
      setBusy(false);
    }
  };

  const handleReviewRequest = async (req: HrAttendanceRequestRecord, decision: 'approved' | 'rejected') => {
    const employee = employeeById.get(req.employeeId);
    if (!employee) {
      toast.error('سجل الموظف غير موجود');
      return;
    }
    setBusy(true);
    try {
      await reviewAttendanceRequest({
        request: req,
        decision,
        decisionNote: decisionNoteById[req.id] || undefined,
        actor,
        employee,
        hrSettings,
        existingAttendanceRecords,
        existingAdvances,
      });
      toast.success(decision === 'approved' ? 'تم اعتماد الطلب وتحديث سجلات الموارد البشرية تلقائياً' : 'تم رفض الطلب');
      onDataChanged?.();
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر مراجعة الطلب');
    } finally {
      setBusy(false);
    }
  };

  if (loading || !bundle || !draftSettings) {
    return <div className={`${cardClass} p-8 text-center text-sm text-slate-600`}>جاري تحميل لوحة مراقبة وإعدادات الحضور بالهاتف...</div>;
  }

  return (
    <div className="space-y-4" dir="rtl">
      <div className={`${cardClass} p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2`}>
        <div>
          <h3 className="text-base font-bold text-[#172B3A]">إدارة ومراقبة الحضور بالهاتف (WebAuthn + GPS)</h3>
          <p className="text-xs text-slate-500">
            الحالة الحالية: <strong className={bundle.settings.enabled ? 'text-emerald-700' : 'text-amber-700'}>{bundle.settings.enabled ? 'مفعّل' : 'معطّل افتراضياً'}</strong> • النطاق: {bundle.settings.allowedRadiusMeters} م • دقة GPS القصوى: {bundle.settings.maxGpsAccuracyMeters} م
          </p>
        </div>
        <button type="button" onClick={() => void loadAll()} disabled={busy} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DFEAF0] bg-white text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC]">
          <RefreshCw size={13} className={busy ? 'animate-spin' : ''} />
          تحديث
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {([
          { id: 'monitor', label: `المراقبة وسجل المحاولات (${bundle.events.length})`, icon: <ShieldAlert size={14} />, visible: true },
          { id: 'devices', label: `الأجهزة المعتمدة (${pendingDevicesCount} معلّق)`, icon: <Smartphone size={14} />, visible: canManageDevices },
          { id: 'requests', label: `طلبات الموظفين (${pendingRequestsCount} معلّق)`, icon: <ClipboardCheck size={14} />, visible: canManageRequests },
          { id: 'settings', label: 'إعدادات الموقع والأمان', icon: <MapPin size={14} />, visible: canManageLocationSettings },
        ] as { id: AdminSection; label: string; icon: React.ReactNode; visible: boolean }[])
          .filter((t) => t.visible)
          .map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSection(t.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border ${
                section === t.id ? 'bg-[#087F8C] text-white border-[#087F8C]' : 'bg-white text-[#172B3A] border-[#DFEAF0] hover:bg-[#F5FAFC]'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
      </div>

      {section === 'monitor' && (
        <div className={`${cardClass} p-4 space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-bold text-sm text-[#172B3A]">سجل محاولات الحضور بالهاتف (توقيت الخادم)</h4>
            <div className="flex gap-1.5 text-xs">
              {(['all', 'accepted', 'rejected'] as const).map((f) => (
                <button key={f} type="button" onClick={() => setEventFilter(f)} className={`px-2.5 py-1 rounded border font-semibold ${eventFilter === f ? 'bg-[#172B3A] text-white border-[#172B3A]' : 'bg-white text-slate-600 border-[#DFEAF0]'}`}>
                  {f === 'all' ? 'الكل' : f === 'accepted' ? 'المقبولة' : 'المرفوضة'}
                </button>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="bg-[#F5FAFC] border-b border-[#DFEAF0] text-[#172B3A]">
                  <th className="p-2">الموظف</th>
                  <th className="p-2">العملية</th>
                  <th className="p-2">وقت الخادم</th>
                  <th className="p-2">المسافة / الدقة</th>
                  <th className="p-2">WebAuthn</th>
                  <th className="p-2">الحالة</th>
                  <th className="p-2">التفاصيل</th>
                </tr>
              </thead>
              <tbody>
                {filteredEvents.length === 0 ? (
                  <tr><td colSpan={7} className="p-5 text-center text-slate-500">لا توجد محاولات حضور بالهاتف مسجلة</td></tr>
                ) : (
                  filteredEvents.map((ev) => (
                    <tr key={ev.id} className="border-b border-[#DFEAF0]/70">
                      <td className="p-2 font-semibold">{employeeById.get(ev.employeeId)?.fullName || ev.employeeId}</td>
                      <td className="p-2">{HR_MOBILE_EVENT_TYPE_LABELS[ev.eventType]}</td>
                      <td className="p-2 font-mono">{ev.attendanceDate} {ev.serverHhmm}</td>
                      <td className="p-2 font-mono">
                        {ev.distanceMeters !== null && ev.distanceMeters !== undefined ? `${Math.round(ev.distanceMeters)}م` : '—'}
                        {ev.accuracyMeters !== null && ev.accuracyMeters !== undefined ? ` (±${Math.round(ev.accuracyMeters)}م)` : ''}
                      </td>
                      <td className="p-2">{ev.webauthnVerified ? 'تم التحقق' : '—'}</td>
                      <td className="p-2">
                        <span className={`px-2 py-0.5 rounded-full font-bold ${ev.eventStatus === 'accepted' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                          {HR_MOBILE_EVENT_STATUS_LABELS[ev.eventStatus]}
                        </span>
                      </td>
                      <td className="p-2 text-slate-600">{ev.rejectionReason || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === 'devices' && (
        <div className={`${cardClass} p-4 space-y-4`}>
          <h4 className="font-bold text-sm text-[#172B3A]">أجهزة الموظفين المعتمدة ومفاتيح Passkey</h4>
          {bundle.devices.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-6">لا توجد أجهزة مسجلة حتى الآن</p>
          ) : (
            <div className="space-y-2.5">
              {bundle.devices.map((dev) => {
                const emp = employeeById.get(dev.employeeId);
                const devAuths = bundle.authenticators.filter((a) => a.deviceId === dev.id);
                return (
                  <div key={dev.id} className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] p-3 text-xs space-y-2">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div>
                        <span className="font-bold text-[#172B3A]">{emp?.fullName || dev.employeeId}</span>
                        <span className="mx-2 text-slate-400">•</span>
                        <span>{dev.deviceName} ({dev.devicePlatform || 'غير محدد'})</span>
                        <div className="text-slate-500 mt-0.5">
                          مفاتيح WebAuthn النشطة: {devAuths.filter((a) => a.isActive).length}
                          {dev.revocationReason ? ` • سبب الإيقاف: ${dev.revocationReason}` : ''}
                        </div>
                      </div>
                      <span className="px-2.5 py-0.5 rounded-full font-bold bg-white border border-[#DFEAF0] self-start">{HR_DEVICE_STATUS_LABELS[dev.status]}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {dev.status !== 'approved' && (
                        <button type="button" disabled={busy} onClick={() => void handleApproveDevice(dev.id)} className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-[#087F8C] text-white font-bold hover:bg-[#066973]">
                          <CheckCircle2 size={13} />
                          اعتماد (واستبدال الجهاز السابق)
                        </button>
                      )}
                      {dev.status !== 'revoked' && (
                        <>
                          <input type="text" value={revokeReasonById[dev.id] || ''} onChange={(e) => setRevokeReasonById((p) => ({ ...p, [dev.id]: e.target.value }))} placeholder="سبب الإيقاف..." className={`${inputClass} w-52`} />
                          <button type="button" disabled={busy} onClick={() => void handleRevokeDevice(dev.id)} className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-rose-600 text-white font-bold hover:bg-rose-700">
                            <XCircle size={13} />
                            إيقاف الجهاز
                          </button>
                        </>
                      )}
                    </div>
                    {devAuths.some((a) => a.isActive) && (
                      <div className="flex flex-wrap gap-2 pt-1 border-t border-[#DFEAF0]">
                        {devAuths.filter((a) => a.isActive).map((auth) => (
                          <button
                            key={auth.id}
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              await revokeEmployeeAuthenticator({ authenticator: auth, actor });
                              toast.success('تم تعطيل مفتاح الأمان');
                              await loadAll();
                            }}
                            className="text-[11px] text-rose-700 hover:underline"
                          >
                            تعطيل مفتاح {auth.algorithm} ({auth.credentialId.slice(0, 10)}...)
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {section === 'requests' && (
        <div className={`${cardClass} p-4 space-y-3`}>
          <h4 className="font-bold text-sm text-[#172B3A]">طلبات الموظفين (إجازات / سلف / تصحيح حضور)</h4>
          {bundle.requests.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-6">لا توجد طلبات حالياً</p>
          ) : (
            <div className="space-y-2.5">
              {bundle.requests.map((req) => (
                <div key={req.id} className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] p-3 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-[#172B3A]">{employeeById.get(req.employeeId)?.fullName || req.employeeId}</span>
                      <span className="mx-2 text-slate-400">•</span>
                      <span className="font-semibold text-[#087F8C]">{HR_ATTENDANCE_REQUEST_TYPE_LABELS[req.requestType]}</span>
                    </div>
                    <span className="font-bold">{HR_ATTENDANCE_REQUEST_STATUS_LABELS[req.status]}</span>
                  </div>
                  <div className="text-slate-700">{req.reason}</div>
                  {req.status === 'pending' && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input type="text" value={decisionNoteById[req.id] || ''} onChange={(e) => setDecisionNoteById((p) => ({ ...p, [req.id]: e.target.value }))} placeholder="ملاحظة المراجعة (اختياري)..." className={`${inputClass} flex-1 min-w-[180px]`} />
                      <button type="button" disabled={busy} onClick={() => void handleReviewRequest(req, 'approved')} className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 text-white font-bold hover:bg-emerald-700">
                        <CheckCircle2 size={13} />
                        اعتماد وتطبيق
                      </button>
                      <button type="button" disabled={busy} onClick={() => void handleReviewRequest(req, 'rejected')} className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-rose-600 text-white font-bold hover:bg-rose-700">
                        <XCircle size={13} />
                        رفض
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {section === 'settings' && (
        <form onSubmit={handleSaveSettings} className={`${cardClass} p-4 space-y-4`}>
          <h4 className="font-bold text-sm text-[#172B3A]">إعدادات موقع العمل والأمان للحضور بالهاتف</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            <label className="flex items-center gap-2 p-2.5 rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] cursor-pointer">
              <input type="checkbox" checked={draftSettings.enabled} onChange={(e) => setDraftSettings((s) => (s ? { ...s, enabled: e.target.checked } : s))} />
              <span className="font-bold text-[#172B3A]">تفعيل الحضور بالهاتف للموظفين</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] cursor-pointer">
              <input type="checkbox" checked={draftSettings.requireWebauthn} onChange={(e) => setDraftSettings((s) => (s ? { ...s, requireWebauthn: e.target.checked } : s))} />
              <span>إلزام التحقق البيومتري (WebAuthn)</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] cursor-pointer">
              <input type="checkbox" checked={draftSettings.requireGps} onChange={(e) => setDraftSettings((s) => (s ? { ...s, requireGps: e.target.checked } : s))} />
              <span>إلزام التحقق الجغرافي (GPS)</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] cursor-pointer">
              <input type="checkbox" checked={draftSettings.enforceSingleDevice} onChange={(e) => setDraftSettings((s) => (s ? { ...s, enforceSingleDevice: e.target.checked } : s))} />
              <span>جهاز واحد معتمد فقط لكل موظف</span>
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block font-semibold mb-1">اسم موقع العمل</label>
              <input type="text" value={draftSettings.workplaceName} onChange={(e) => setDraftSettings((s) => (s ? { ...s, workplaceName: e.target.value } : s))} className={inputClass} />
            </div>
            <div>
              <label className="block font-semibold mb-1">خط العرض (Latitude)</label>
              <input type="number" step="0.000001" value={draftSettings.workplaceLatitude ?? ''} onChange={(e) => setDraftSettings((s) => (s ? { ...s, workplaceLatitude: e.target.value === '' ? null : Number(e.target.value) } : s))} className={inputClass} />
            </div>
            <div>
              <label className="block font-semibold mb-1">خط الطول (Longitude)</label>
              <input type="number" step="0.000001" value={draftSettings.workplaceLongitude ?? ''} onChange={(e) => setDraftSettings((s) => (s ? { ...s, workplaceLongitude: e.target.value === '' ? null : Number(e.target.value) } : s))} className={inputClass} />
            </div>
            <div>
              <label className="block font-semibold mb-1">نطاق المسافة المسموح (متر)</label>
              <input type="number" min="20" max="5000" value={draftSettings.allowedRadiusMeters} onChange={(e) => setDraftSettings((s) => (s ? { ...s, allowedRadiusMeters: Number(e.target.value) } : s))} className={inputClass} />
            </div>
            <div>
              <label className="block font-semibold mb-1">أقصى دقة GPS مسموحة (متر)</label>
              <input type="number" min="10" max="500" value={draftSettings.maxGpsAccuracyMeters} onChange={(e) => setDraftSettings((s) => (s ? { ...s, maxGpsAccuracyMeters: Number(e.target.value) } : s))} className={inputClass} />
            </div>
            <div>
              <label className="block font-semibold mb-1">مدة الاحتفاظ بسجل المواقع (يوم)</label>
              <input type="number" min="7" max="365" value={draftSettings.locationRetentionDays} onChange={(e) => setDraftSettings((s) => (s ? { ...s, locationRetentionDays: Number(e.target.value) } : s))} className={inputClass} />
            </div>
          </div>
          <div className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] p-3 space-y-2 text-xs">
            <label className="block font-semibold text-[#172B3A]">
              لصق رابط Google Maps أو الإحداثيات (بديل سريع عند تعذر GPS)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                dir="ltr"
                value={coordsPasteInput}
                onChange={(e) => handleCoordsPasteChange(e.target.value)}
                onPaste={(e) => {
                  const pasted = e.clipboardData?.getData('text') || '';
                  if (pasted && (normalizeGoogleMapsUrl(pasted) || parseWorkplaceCoordsInput(pasted))) {
                    e.preventDefault();
                    handleCoordsPasteChange(pasted);
                  }
                }}
                placeholder="الصق رابط Google Maps مباشرة أو الإحداثيات (مثال: 30.0444, 31.2357)"
                className={`${inputClass} flex-1 text-left`}
              />
              <button
                type="button"
                onClick={() => handleExtractCoords()}
                disabled={!coordsPasteInput.trim()}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#087F8C] text-[#087F8C] font-bold hover:bg-white disabled:opacity-50 shrink-0"
              >
                <MapPin size={13} />
                اعتماد الرابط
              </button>
            </div>
            {draftSettings.workplaceMapsUrl && normalizeGoogleMapsUrl(draftSettings.workplaceMapsUrl) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 text-emerald-800">
                <div className="min-w-0 flex-1">
                  <span className="font-semibold">رابط Google Maps المعتمد: </span>
                  <a
                    href={normalizeGoogleMapsUrl(draftSettings.workplaceMapsUrl)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    dir="ltr"
                    className="underline font-mono break-all"
                  >
                    {draftSettings.workplaceMapsUrl}
                  </a>
                </div>
                <button
                  type="button"
                  onClick={() => setDraftSettings((s) => (s ? { ...s, workplaceMapsUrl: null } : s))}
                  className="text-rose-700 font-bold hover:underline shrink-0"
                >
                  إزالة
                </button>
              </div>
            )}
            {draftSettings.workplaceLatitude !== null && draftSettings.workplaceLongitude !== null && (
              <p className="text-emerald-700 font-semibold">
                الإحداثيات المعتمدة حالياً: <span dir="ltr" className="font-mono">{draftSettings.workplaceLatitude}, {draftSettings.workplaceLongitude}</span> — اضغط «حفظ الإعدادات» للتثبيت.
              </p>
            )}
            {locationErrorMsg && (
              <p className="text-amber-700 font-semibold leading-relaxed">{locationErrorMsg}</p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button type="button" disabled={locating} onClick={handleUseCurrentLocation} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#087F8C] text-[#087F8C] text-xs font-bold hover:bg-[#F5FAFC] disabled:opacity-50">
              <MapPin size={14} className={locating ? 'animate-pulse' : ''} />
              {locating ? 'جاري تحديد الموقع...' : 'استخدام موقعي الحالي'}
            </button>
            <button type="submit" disabled={busy} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#087F8C] text-white text-xs font-bold hover:bg-[#066973] disabled:opacity-50">
              <Save size={14} />
              حفظ الإعدادات
            </button>
            <button type="button" disabled={busy} onClick={() => void handlePurgeExpired()} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-rose-200 text-rose-700 text-xs font-bold hover:bg-rose-50">
              <Trash2 size={14} />
              تنظيف سجلات الموقع المنتهية
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
