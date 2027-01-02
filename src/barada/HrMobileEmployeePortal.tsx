// Mobile-friendly Employee Self-Service Portal (strictly additive HR tab).
// Employees can view and interact ONLY with their own linked record (linked_user_id).
// Uses WebAuthn / Passkeys public key metadata only — never collects or stores biometric templates.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  CheckCircle2,
  Clock,
  Fingerprint,
  Lock,
  LogIn,
  LogOut,
  MapPin,
  Printer,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Wallet,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { cairoTodayStr } from './dateUtils';
import { getOrCreateBrowserDeviceKey, isWebAuthnSupported, normalizeGoogleMapsUrl } from './hrMobileLogic';
import {
  cancelMyPendingRequest,
  fetchAuthoritativeServerClock,
  linkUserAccountToEmployee,
  loadMySelfServiceBundle,
  registerEmployeeDeviceAndPasskey,
  submitAttendanceRequest,
  submitMobileAttendancePunch,
  verifyEmployeePasskeyAssertion,
  type EmployeeSelfServiceBundle,
} from './hrMobileService';
import {
  HR_ATTENDANCE_REQUEST_STATUS_LABELS,
  HR_ATTENDANCE_REQUEST_TYPE_LABELS,
  HR_DEVICE_STATUS_LABELS,
  type HrAttendanceRequestType,
} from './hrMobileTypes';
import {
  HR_ATTENDANCE_STATUS_LABELS,
  type HrAdvanceRepaymentMethod,
  type HrEmployeeRecord,
  type HrHolidayRecord,
  type HrSettingsRecord,
} from './hrTypes';
import { buildSalarySlipPrintHtml, computeMonthlyAttendanceSummary } from './hrService';

export interface HrMobileEmployeePortalProps {
  currentUserUuid?: string;
  hrSettings: HrSettingsRecord;
  holidays: HrHolidayRecord[];
  employees?: HrEmployeeRecord[];
  canLinkEmployees?: boolean;
  actor?: { userId?: string; name: string };
  cardClass: string;
  inputClass: string;
  onPrintReport: (title: string, contentHtml: string) => void;
  onAttendanceChanged?: () => void;
  onEmployeeLinked?: () => void;
  onGoToEmployees?: () => void;
}

type PortalSection = 'punch' | 'attendance' | 'requests' | 'payslips';

const formatHoursFromMinutes = (mins: number): string => {
  const safe = Math.max(0, Math.round(mins));
  return `${Math.floor(safe / 60)}س ${safe % 60}د`;
};

function readCurrentGpsPosition(): Promise<{ latitude: number; longitude: number; accuracyMeters: number }> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('المتصفح لا يدعم خدمة تحديد الموقع الجغرافي (GPS)'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyMeters: Math.round(pos.coords.accuracy * 10) / 10,
        }),
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(new Error('تم رفض إذن الموقع الجغرافي. يرجى السماح بالوصول إلى GPS من إعدادات المتصفح.'));
        } else if (err.code === err.TIMEOUT) {
          reject(new Error('انتهت مهلة تحديد الموقع. يرجى المحاولة مرة أخرى في مكان مفتوح.'));
        } else {
          reject(new Error('تعذر تحديد الموقع الجغرافي الحالي'));
        }
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  });
}

export const HrMobileEmployeePortal: React.FC<HrMobileEmployeePortalProps> = ({
  currentUserUuid,
  hrSettings,
  holidays,
  employees = [],
  canLinkEmployees = false,
  actor,
  cardClass,
  inputClass,
  onPrintReport,
  onAttendanceChanged,
  onEmployeeLinked,
  onGoToEmployees,
}) => {
  const [section, setSection] = useState<PortalSection>('punch');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [selectedLinkEmpId, setSelectedLinkEmpId] = useState('');
  const [bundle, setBundle] = useState<EmployeeSelfServiceBundle | null>(null);
  const [serverClock, setServerClock] = useState<{
    attendanceDate: string;
    serverHhmm: string;
    serverTimestamp: string;
    source: string;
  } | null>(null);
  const [deviceKey] = useState(() => getOrCreateBrowserDeviceKey());
  const [customDeviceName, setCustomDeviceName] = useState('');
  const [selectedMonth, setSelectedMonth] = useState(() => cairoTodayStr().slice(0, 7));

  const [reqType, setReqType] = useState<HrAttendanceRequestType>('leave');
  const [leaveType, setLeaveType] = useState(hrSettings.leaveTypes[0] || 'إجازة سنوية');
  const [startDate, setStartDate] = useState(cairoTodayStr());
  const [endDate, setEndDate] = useState(cairoTodayStr());
  const [requestedAmount, setRequestedAmount] = useState('');
  const [repaymentMethod, setRepaymentMethod] = useState<HrAdvanceRepaymentMethod>('payroll_installments');
  const [correctionDate, setCorrectionDate] = useState(cairoTodayStr());
  const [correctionArrival, setCorrectionArrival] = useState('');
  const [correctionDeparture, setCorrectionDeparture] = useState('');
  const [reqReason, setReqReason] = useState('');

  const loadPortal = useCallback(async () => {
    setLoading(true);
    try {
      const [data, clock] = await Promise.all([
        loadMySelfServiceBundle(currentUserUuid || '', hrSettings, holidays),
        fetchAuthoritativeServerClock(),
      ]);
      setBundle(data);
      setServerClock(clock);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر تحميل بوابة الموظف');
    } finally {
      setLoading(false);
    }
  }, [currentUserUuid, hrSettings, holidays]);

  useEffect(() => {
    void loadPortal();
  }, [loadPortal]);

  const employee = bundle?.employee || null;
  const mobileSettings = bundle?.settings || null;
  const myDevice = useMemo(
    () => bundle?.devices.find((d) => d.deviceKey === deviceKey) || null,
    [bundle?.devices, deviceKey],
  );
  const activeAuthenticators = useMemo(
    () => (bundle?.authenticators || []).filter((a) => a.isActive && (!myDevice || !a.deviceId || a.deviceId === myDevice.id)),
    [bundle?.authenticators, myDevice],
  );

  const todayDate = serverClock?.attendanceDate || cairoTodayStr();
  const todayRecord = useMemo(
    () => (bundle?.attendanceRecords || []).find((r) => r.attendanceDate === todayDate) || null,
    [bundle?.attendanceRecords, todayDate],
  );

  const monthlySummary = useMemo(() => {
    if (!employee) return null;
    return computeMonthlyAttendanceSummary(employee, selectedMonth, bundle?.attendanceRecords || [], hrSettings, holidays);
  }, [employee, selectedMonth, bundle?.attendanceRecords, hrSettings, holidays]);

  const monthlyRecords = useMemo(
    () => (bundle?.attendanceRecords || []).filter((r) => r.attendanceDate.startsWith(selectedMonth)).sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate)),
    [bundle?.attendanceRecords, selectedMonth],
  );

  const linkableEmployees = useMemo(
    () => employees.filter((e) => !e.isArchived),
    [employees],
  );

  const handleRegisterDevice = async () => {
    if (!employee || !currentUserUuid) return;
    setBusy(true);
    try {
      const res = await registerEmployeeDeviceAndPasskey({
        employee,
        userId: currentUserUuid,
        deviceKey,
        customDeviceName: customDeviceName.trim() || undefined,
        attemptWebAuthn: true,
      });
      toast.success(
        res.webauthnRegistered
          ? 'تم تسجيل الهاتف ومفتاح التحقق البيومتري (WebAuthn) وبانتظار اعتماد الموارد البشرية'
          : 'تم إرسال طلب تسجيل الهاتف وبانتظار اعتماد الموارد البشرية',
      );
      await loadPortal();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر تسجيل الجهاز');
    } finally {
      setBusy(false);
    }
  };

  const handlePunch = async (eventType: 'check_in' | 'check_out') => {
    if (!employee || !currentUserUuid || !mobileSettings || !bundle) return;
    setBusy(true);
    try {
      let webauthnAssertion: { credentialId: string; challenge: string; authenticatorData?: string; signature?: string; verified?: boolean } | null = null;
      if (mobileSettings.requireWebauthn) {
        const assertion = await verifyEmployeePasskeyAssertion({ authenticators: activeAuthenticators });
        if (!assertion.verified || !assertion.credentialId || !assertion.challenge) {
          toast.error(assertion.error || 'يلزم التحقق البيومتري بالهاتف قبل تسجيل الحضور');
          setBusy(false);
          return;
        }
        webauthnAssertion = {
          credentialId: assertion.credentialId,
          challenge: assertion.challenge,
          authenticatorData: assertion.authenticatorData,
          signature: assertion.signature,
          verified: true,
        };
      }

      let coords: { latitude: number; longitude: number; accuracyMeters: number } | null = null;
      if (mobileSettings.requireGps) {
        coords = await readCurrentGpsPosition();
      } else {
        try {
          coords = await readCurrentGpsPosition();
        } catch {
          coords = null;
        }
      }

      const result = await submitMobileAttendancePunch({
        employee,
        userId: currentUserUuid,
        payload: {
          eventType,
          deviceKey,
          deviceName: myDevice?.deviceName || customDeviceName || 'هاتف ذكي',
          latitude: coords?.latitude ?? null,
          longitude: coords?.longitude ?? null,
          accuracyMeters: coords?.accuracyMeters ?? null,
          webauthnAssertion,
        },
        settings: mobileSettings,
        hrSettings,
        devices: bundle.devices,
        authenticators: bundle.authenticators,
        recentEvents: bundle.events,
        existingAttendanceRecords: bundle.attendanceRecords,
      });

      if (result.accepted) {
        toast.success(result.message);
        onAttendanceChanged?.();
      } else {
        toast.error(result.message);
      }
      await loadPortal();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر تنفيذ عملية الحضور بالهاتف');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employee || !currentUserUuid || !mobileSettings) return;
    setBusy(true);
    try {
      await submitAttendanceRequest({
        employee,
        userId: currentUserUuid,
        requestType: reqType,
        reason: reqReason,
        leaveType: reqType === 'leave' ? leaveType : undefined,
        startDate: reqType === 'leave' ? startDate : undefined,
        endDate: reqType === 'leave' ? endDate : undefined,
        requestedAmount: reqType === 'advance' ? Number(requestedAmount) : undefined,
        repaymentMethod: reqType === 'advance' ? repaymentMethod : undefined,
        attendanceDate: reqType === 'correction' ? correctionDate : undefined,
        requestedArrivalTime: reqType === 'correction' && correctionArrival ? correctionArrival : undefined,
        requestedDepartureTime: reqType === 'correction' && correctionDeparture ? correctionDeparture : undefined,
        settings: mobileSettings,
      });
      toast.success('تم إرسال طلبك بنجاح وبانتظار مراجعة الموارد البشرية');
      setReqReason('');
      setRequestedAmount('');
      await loadPortal();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر إرسال الطلب');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRequest = async (requestId: string) => {
    setBusy(true);
    try {
      await cancelMyPendingRequest(requestId);
      toast.success('تم إلغاء الطلب');
      await loadPortal();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر إلغاء الطلب');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <div className={`${cardClass} p-8 text-center text-sm text-slate-600`}>جاري تحميل بوابة الموظف الشخصية...</div>;
  }

  const handleQuickLinkSelf = async () => {
    if (!canLinkEmployees || !currentUserUuid || !selectedLinkEmpId) return;
    setBusy(true);
    try {
      const linked = await linkUserAccountToEmployee({
        employeeId: selectedLinkEmpId,
        userId: currentUserUuid,
        actor: actor || { userId: currentUserUuid, name: 'إدارة الموارد البشرية' },
      });
      toast.success(`تم ربط حسابك بسجل الموظف (${linked.fullName}) بنجاح`);
      setSelectedLinkEmpId('');
      onEmployeeLinked?.();
      await loadPortal();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'تعذر ربط حساب المستخدم بسجل الموظف');
    } finally {
      setBusy(false);
    }
  };

  if (!employee) {
    return (
      <div className={`${cardClass} p-8 text-center space-y-4`} dir="rtl">
        <Lock className="mx-auto text-[#087F8C]" size={32} />
        <h3 className="text-base font-bold text-[#172B3A]">حسابك غير مرتبط بسجل موظف حالياً</h3>
        <p className="text-sm text-slate-600 max-w-md mx-auto">
          لتفعيل الحضور بالهاتف وعرض حضورك ومفردات راتبك الشخصية، يرجى من إدارة الموارد البشرية ربط حساب المستخدم الخاص بك بسجل الموظف (linked_user_id).
        </p>

        {canLinkEmployees && currentUserUuid && (
          <div className="max-w-md mx-auto pt-3 border-t border-[#DFEAF0] space-y-3 text-right">
            {linkableEmployees.length > 0 ? (
              <>
                <label className="block text-xs font-bold text-[#172B3A]">
                  ربط سريع لحسابك (صلاحية إدارة الموظفين)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <select
                    value={selectedLinkEmpId}
                    onChange={(e) => setSelectedLinkEmpId(e.target.value)}
                    className={`${inputClass} flex-1`}
                  >
                    <option value="">-- اختر سجل الموظف --</option>
                    {linkableEmployees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.fullName} ({emp.employeeCode})
                        {emp.linkedUserId && emp.linkedUserId !== currentUserUuid ? ' — مرتبط بحساب آخر' : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy || !selectedLinkEmpId}
                    onClick={() => void handleQuickLinkSelf()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#087F8C] text-white text-xs font-bold hover:bg-[#066973] disabled:opacity-50 shrink-0"
                  >
                    <CheckCircle2 size={14} />
                    ربط حسابي
                  </button>
                </div>
              </>
            ) : (
              <div className="text-center space-y-2">
                <p className="text-xs text-slate-500">لا توجد سجلات موظفين مسجلة حالياً في النظام.</p>
                {onGoToEmployees && (
                  <button
                    type="button"
                    onClick={onGoToEmployees}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#087F8C] text-white text-xs font-bold hover:bg-[#066973]"
                  >
                    الانتقال لإضافة سجل موظف
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4" dir="rtl">
      <div className={`${cardClass} p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3`}>
        <div>
          <h3 className="text-base font-bold text-[#172B3A] flex items-center gap-2">
            <Smartphone size={18} className="text-[#087F8C]" />
            بوابة الموظف والحضور بالهاتف — {employee.fullName}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {employee.jobTitle} • {employee.department} • كود الموظف: {employee.employeeCode}
            {employee.branchName ? ` • ${employee.branchName}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {serverClock && (
            <div className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] px-3 py-1.5 text-xs text-[#172B3A] flex items-center gap-1.5">
              <Clock size={14} className="text-[#087F8C]" />
              <span>توقيت الخادم:</span>
              <strong className="font-mono">{serverClock.attendanceDate} {serverClock.serverHhmm}</strong>
            </div>
          )}
          <button
            type="button"
            onClick={() => void loadPortal()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DFEAF0] bg-white text-xs font-semibold text-[#172B3A] hover:bg-[#F5FAFC]"
          >
            <RefreshCw size={13} className={busy ? 'animate-spin' : ''} />
            تحديث
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {([
          { id: 'punch', label: 'تسجيل الحضور والانصراف', icon: <Fingerprint size={14} /> },
          { id: 'attendance', label: 'حضوري اليومي والشهري', icon: <CalendarDays size={14} /> },
          { id: 'requests', label: 'طلباتي (إجازة / سلفة / تصحيح)', icon: <Send size={14} /> },
          { id: 'payslips', label: 'مفردات راتبي فقط', icon: <Wallet size={14} /> },
        ] as { id: PortalSection; label: string; icon: React.ReactNode }[]).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSection(t.id)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors border ${
              section === t.id ? 'bg-[#087F8C] text-white border-[#087F8C]' : 'bg-white text-[#172B3A] border-[#DFEAF0] hover:bg-[#F5FAFC]'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      <div className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] px-3 py-2 text-xs text-[#172B3A] flex items-start gap-2">
        <ShieldCheck size={16} className="text-[#087F8C] shrink-0 mt-0.5" />
        <span>
          <strong>حماية الخصوصية:</strong> يتم التحقق عبر WebAuthn / Passkeys المدمج بهاتفك (بصمة الإصبع أو Face ID أو رمز القفل). لا يقوم النظام إطلاقاً بقراءة أو جمع أو تخزين صور البصمة أو الوجه، بل يحفظ فقط المفتاح العام للتحقق.
        </span>
      </div>

      {section === 'punch' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className={`${cardClass} p-4 space-y-4`}>
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-sm text-[#172B3A]">تسجيل الحضور والانصراف بالهاتف</h4>
              <span
                className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                  mobileSettings?.enabled ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'
                }`}
              >
                {mobileSettings?.enabled ? 'مفعّل' : 'غير مفعّل حالياً'}
              </span>
            </div>

            {!mobileSettings?.enabled && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800">
                ميزة الحضور بالهاتف معطّلة افتراضياً لحين قيام إدارة الموارد البشرية بتحديد موقع العمل (GPS) وتفعيلها من تبويب «مراقبة وأجهزة الهاتف».
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] p-3">
                <div className="text-slate-500">حضور اليوم ({todayDate})</div>
                <div className="text-base font-bold text-[#172B3A] mt-1 font-mono">{todayRecord?.actualArrivalTime || '—'}</div>
              </div>
              <div className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] p-3">
                <div className="text-slate-500">انصراف اليوم</div>
                <div className="text-base font-bold text-[#172B3A] mt-1 font-mono">{todayRecord?.actualDepartureTime || '—'}</div>
              </div>
            </div>

            <div className="text-xs text-slate-600 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <MapPin size={13} className="text-[#087F8C]" />
                <span>نطاق الموقع المسموح: <strong>{mobileSettings?.allowedRadiusMeters ?? 100} متر</strong>{mobileSettings?.workplaceName ? ` حول ${mobileSettings.workplaceName}` : ''}</span>
                {mobileSettings?.workplaceMapsUrl && normalizeGoogleMapsUrl(mobileSettings.workplaceMapsUrl) && (
                  <a
                    href={normalizeGoogleMapsUrl(mobileSettings.workplaceMapsUrl)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#087F8C] underline font-semibold"
                  >
                    (عرض على Google Maps)
                  </a>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <Fingerprint size={13} className="text-[#087F8C]" />
                <span>التحقق البيومتري: <strong>{mobileSettings?.requireWebauthn ? 'مطلوب' : 'اختياري'}</strong> • دعم المتصفح: <strong>{isWebAuthnSupported() ? 'مدعوم' : 'غير مدعوم'}</strong></span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                disabled={busy || !mobileSettings?.enabled || Boolean(todayRecord?.actualArrivalTime)}
                onClick={() => void handlePunch('check_in')}
                className="inline-flex items-center justify-center gap-2 py-3 rounded-lg bg-[#087F8C] text-white font-bold text-sm hover:bg-[#066973] disabled:opacity-50"
              >
                <LogIn size={16} />
                تسجيل حضور
              </button>
              <button
                type="button"
                disabled={busy || !mobileSettings?.enabled || !todayRecord?.actualArrivalTime || Boolean(todayRecord?.actualDepartureTime)}
                onClick={() => void handlePunch('check_out')}
                className="inline-flex items-center justify-center gap-2 py-3 rounded-lg bg-[#172B3A] text-white font-bold text-sm hover:bg-[#223d52] disabled:opacity-50"
              >
                <LogOut size={16} />
                تسجيل انصراف
              </button>
            </div>
          </div>

          <div className={`${cardClass} p-4 space-y-4`}>
            <h4 className="font-bold text-sm text-[#172B3A]">حالة هاتفك المعتمد</h4>
            {myDevice ? (
              <div className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#172B3A]">{myDevice.deviceName}</span>
                  <span className="font-bold px-2 py-0.5 rounded-full bg-white border border-[#DFEAF0]">{HR_DEVICE_STATUS_LABELS[myDevice.status]}</span>
                </div>
                <div className="text-slate-600">المنصة: {myDevice.devicePlatform || 'غير محدد'} • مفاتيح Passkey النشطة: {activeAuthenticators.length}</div>
                {myDevice.revocationReason && <div className="text-rose-700">سبب الإيقاف: {myDevice.revocationReason}</div>}
              </div>
            ) : (
              <div className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] p-3 text-xs text-slate-600">
                هذا الهاتف غير مسجل بعد لحسابك. أرسل طلب تسجيل جهاز ليتم اعتماده من إدارة الموارد البشرية.
              </div>
            )}

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-[#172B3A]">اسم الهاتف (اختياري)</label>
              <input
                type="text"
                value={customDeviceName}
                onChange={(e) => setCustomDeviceName(e.target.value)}
                placeholder="مثال: هاتف أحمد الشخصي"
                className={inputClass}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRegisterDevice()}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-lg border border-[#087F8C] text-[#087F8C] font-bold text-xs hover:bg-[#F5FAFC] disabled:opacity-50"
              >
                <Fingerprint size={15} />
                {myDevice ? 'تحديث / إضافة مفتاح Passkey لهذا الهاتف' : 'تسجيل هذا الهاتف وتفعيل Passkey'}
              </button>
            </div>
          </div>
        </div>
      )}

      {section === 'attendance' && (
        <div className={`${cardClass} p-4 space-y-4`}>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <h4 className="font-bold text-sm text-[#172B3A]">ملخص حضوري الشهري</h4>
            <input type="month" value={selectedMonth} onChange={(e) => setSelectedMonth(e.target.value)} className={`${inputClass} sm:w-48`} />
          </div>
          {monthlySummary && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
              {[
                { label: 'أيام الحضور', val: monthlySummary.actualAttendanceDays },
                { label: 'أيام الغياب', val: monthlySummary.absenceDays },
                { label: 'مرات التأخير', val: monthlySummary.lateArrivalCount },
                { label: 'دقائق التأخير', val: monthlySummary.totalLateMinutes },
                { label: 'ساعات الإضافي', val: monthlySummary.overtimeHours },
                { label: 'إجمالي ساعات العمل', val: monthlySummary.totalWorkingHours },
              ].map((s) => (
                <div key={s.label} className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] p-3 text-center">
                  <div className="text-slate-500">{s.label}</div>
                  <div className="text-lg font-bold text-[#172B3A] mt-0.5">{s.val}</div>
                </div>
              ))}
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="bg-[#F5FAFC] border-b border-[#DFEAF0] text-[#172B3A]">
                  <th className="p-2">التاريخ</th>
                  <th className="p-2">الحضور</th>
                  <th className="p-2">الانصراف</th>
                  <th className="p-2">الساعات</th>
                  <th className="p-2">التأخير</th>
                  <th className="p-2">الإضافي</th>
                  <th className="p-2">الحالة</th>
                </tr>
              </thead>
              <tbody>
                {monthlyRecords.length === 0 ? (
                  <tr><td colSpan={7} className="p-4 text-center text-slate-500">لا توجد سجلات حضور لهذا الشهر</td></tr>
                ) : (
                  monthlyRecords.map((r) => (
                    <tr key={r.id} className="border-b border-[#DFEAF0]/70">
                      <td className="p-2 font-mono">{r.attendanceDate}</td>
                      <td className="p-2 font-mono">{r.actualArrivalTime || '—'}</td>
                      <td className="p-2 font-mono">{r.actualDepartureTime || '—'}</td>
                      <td className="p-2">{formatHoursFromMinutes(r.workingMinutes)}</td>
                      <td className="p-2">{r.lateMinutes} د</td>
                      <td className="p-2">{r.overtimeMinutes} د</td>
                      <td className="p-2">{HR_ATTENDANCE_STATUS_LABELS[r.status] || r.status}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === 'requests' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <form onSubmit={handleSubmitRequest} className={`${cardClass} p-4 space-y-3`}>
            <h4 className="font-bold text-sm text-[#172B3A]">تقديم طلب جديد</h4>
            <div>
              <label className="block text-xs font-semibold mb-1">نوع الطلب</label>
              <select value={reqType} onChange={(e) => setReqType(e.target.value as HrAttendanceRequestType)} className={inputClass}>
                <option value="leave">طلب إجازة</option>
                <option value="advance">طلب سلفة</option>
                <option value="correction">طلب تصحيح حضور</option>
              </select>
            </div>
            {reqType === 'leave' && (
              <>
                <div>
                  <label className="block text-xs font-semibold mb-1">نوع الإجازة</label>
                  <select value={leaveType} onChange={(e) => setLeaveType(e.target.value)} className={inputClass}>
                    {hrSettings.leaveTypes.map((lt) => <option key={lt} value={lt}>{lt}</option>)}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-semibold mb-1">من تاريخ</label>
                    <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={inputClass} required />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold mb-1">إلى تاريخ</label>
                    <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className={inputClass} required />
                  </div>
                </div>
              </>
            )}
            {reqType === 'advance' && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold mb-1">المبلغ المطلوب (ج.م)</label>
                  <input type="number" min="1" step="0.01" value={requestedAmount} onChange={(e) => setRequestedAmount(e.target.value)} className={inputClass} required />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">طريقة السداد</label>
                  <select value={repaymentMethod} onChange={(e) => setRepaymentMethod(e.target.value as HrAdvanceRepaymentMethod)} className={inputClass}>
                    <option value="payroll_installments">أقساط من الراتب</option>
                    <option value="full_next_payroll">خصم كامل الشهر القادم</option>
                  </select>
                </div>
              </div>
            )}
            {reqType === 'correction' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-semibold mb-1">التاريخ</label>
                  <input type="date" value={correctionDate} onChange={(e) => setCorrectionDate(e.target.value)} className={inputClass} required />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">وقت الحضور</label>
                  <input type="time" value={correctionArrival} onChange={(e) => setCorrectionArrival(e.target.value)} className={inputClass} />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">وقت الانصراف</label>
                  <input type="time" value={correctionDeparture} onChange={(e) => setCorrectionDeparture(e.target.value)} className={inputClass} />
                </div>
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold mb-1">السبب / التفاصيل</label>
              <textarea rows={3} value={reqReason} onChange={(e) => setReqReason(e.target.value)} className={inputClass} placeholder="اكتب سبب الطلب بوضوح..." required />
            </div>
            <button type="submit" disabled={busy} className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-lg bg-[#087F8C] text-white font-bold text-xs hover:bg-[#066973] disabled:opacity-50">
              <Send size={14} />
              إرسال الطلب للموارد البشرية
            </button>
          </form>

          <div className={`${cardClass} p-4 space-y-3`}>
            <h4 className="font-bold text-sm text-[#172B3A]">متابعة طلباتي</h4>
            {(bundle?.requests || []).length === 0 ? (
              <p className="text-xs text-slate-500 text-center py-6">لا توجد طلبات مسجلة بعد</p>
            ) : (
              <div className="space-y-2 max-h-96 overflow-y-auto">
                {(bundle?.requests || []).map((r) => (
                  <div key={r.id} className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#172B3A]">{HR_ATTENDANCE_REQUEST_TYPE_LABELS[r.requestType]}</span>
                      <span className="font-bold px-2 py-0.5 rounded-full bg-white border border-[#DFEAF0]">{HR_ATTENDANCE_REQUEST_STATUS_LABELS[r.status]}</span>
                    </div>
                    <div className="text-slate-600">{r.reason}</div>
                    {r.decisionNote && <div className="text-[#087F8C]">رد الإدارة: {r.decisionNote}</div>}
                    {r.status === 'pending' && (
                      <button type="button" disabled={busy} onClick={() => void handleCancelRequest(r.id)} className="mt-1 inline-flex items-center gap-1 text-rose-700 hover:underline font-semibold">
                        <XCircle size={13} />
                        إلغاء الطلب
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {section === 'payslips' && (
        <div className={`${cardClass} p-4 space-y-3`}>
          <h4 className="font-bold text-sm text-[#172B3A]">مفردات راتبي الشخصية فقط</h4>
          <p className="text-xs text-slate-500">هذه البيانات خاصة بك وحدك ولا يمكن لأي موظف آخر الاطلاع عليها.</p>
          {(bundle?.payrollItems || []).length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-6">لا توجد كشوف مرتبات معتمدة لحسابك بعد</p>
          ) : (
            <div className="space-y-2.5">
              {(bundle?.payrollItems || []).map((item) => (
                <div key={item.id} className="rounded-lg bg-[#F5FAFC] border border-[#DFEAF0] p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
                  <div className="space-y-0.5">
                    <div className="font-bold text-[#172B3A] flex items-center gap-2">
                      <span>شهر {item.payrollMonth}</span>
                      <span className="inline-flex items-center gap-1 text-emerald-700">
                        <CheckCircle2 size={13} />
                        {item.paymentStatus === 'paid' ? 'مصروف' : item.paymentStatus === 'partial' ? 'صرف جزئي' : 'غير مصروف'}
                      </span>
                    </div>
                    <div className="text-slate-600">
                      الأساسي: {item.basicSalary} ج.م • الإجمالي: {item.grossSalary} ج.م • الاستقطاعات: {item.totalDeductions} ج.م • <strong className="text-[#087F8C]">الصافي: {item.netSalary} ج.م</strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onPrintReport(`مفردات راتب ${item.employeeNameSnapshot} — ${item.payrollMonth}`, buildSalarySlipPrintHtml(item))}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#087F8C] text-white font-bold hover:bg-[#066973]"
                  >
                    <Printer size={13} />
                    طباعة مفردات الراتب
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
