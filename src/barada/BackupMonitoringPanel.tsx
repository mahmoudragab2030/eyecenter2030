import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  FileCheck2,
  HardDrive,
  History,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { withMinSpin } from '@/lib/refreshSpin';
import {
  DATA_RESTORED_EVENT,
  downloadEncryptedBackup,
  getBackupMonitoringSummary,
  verifyBackupFile,
} from './backupClient';
import {
  BACKUP_RETENTION_POLICY,
  COVERED_FIREBASE_COLLECTIONS,
  COVERED_STORAGE_BUCKETS,
  EXCLUDED_TABLES,
  formatBackupBytes,
  type BackupMonitoringSummary,
  type BackupValidationReport,
} from './backupIntegrity';

interface BackupMonitoringPanelProps {
  cardClass: string;
  inputClass: string;
  backupFileName: string;
}

const BACKUP_TYPE_LABELS: Record<string, string> = {
  daily: 'يومية',
  weekly: 'أسبوعية',
  monthly: 'شهرية',
  manual: 'يدوية',
  'pre-migration': 'قبل الترحيل',
  'pre-restore': 'قبل الاستعادة',
  firebase: 'Firebase',
};

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  success: { label: 'ناجحة', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  verified: { label: 'تم التحقق', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  warning: { label: 'تحذير', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  pending: { label: 'قيد الانتظار', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  failed: { label: 'فاشلة', cls: 'bg-red-50 text-red-700 border-red-200' },
};

function renderBadge(status?: string | null) {
  const key = status && STATUS_BADGE[status] ? status : 'pending';
  const cfg = STATUS_BADGE[key];
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-lg text-[11px] font-bold border ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}

export const BackupMonitoringPanel: React.FC<BackupMonitoringPanelProps> = ({
  cardClass,
  inputClass,
  backupFileName,
}) => {
  const [summary, setSummary] = useState<BackupMonitoringSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [encryptPassphrase, setEncryptPassphrase] = useState('');
  const [encryptBusy, setEncryptBusy] = useState(false);
  const [encryptFeedback, setEncryptFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [verifyPassphrase, setVerifyPassphrase] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyReport, setVerifyReport] = useState<BackupValidationReport | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const loadSummary = useCallback(async (manualSpin = false) => {
    setLoading(true);
    setError(null);
    try {
      const work = () => getBackupMonitoringSummary();
      const res = manualSpin ? await withMinSpin(work) : await work();
      if (!res.ok) {
        setError(res.error);
      } else {
        setSummary(res.data);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل حالة النسخ الاحتياطية.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
    const onRestored = () => { void loadSummary(); };
    window.addEventListener(DATA_RESTORED_EVENT, onRestored);
    return () => window.removeEventListener(DATA_RESTORED_EVENT, onRestored);
  }, [loadSummary]);

  const handleEncryptedExport = async () => {
    setEncryptFeedback(null);
    if (encryptPassphrase.trim().length < 12) {
      setEncryptFeedback({
        type: 'error',
        message: 'يرجى إدخال كلمة مرور لا تقل عن 12 حرفاً لتشفير النسخة الاحتياطية.',
      });
      return;
    }
    setEncryptBusy(true);
    try {
      const res = await downloadEncryptedBackup(backupFileName, encryptPassphrase);
      if (!res.ok) {
        setEncryptFeedback({ type: 'error', message: res.error });
        return;
      }
      setEncryptPassphrase('');
      setEncryptFeedback({
        type: 'success',
        message: `تم تنزيل النسخة المشفّرة "${res.fileName}" (AES-256-GCM • SHA-256: ${res.checksum.slice(0, 12)}...).`,
      });
      void loadSummary();
    } finally {
      setEncryptBusy(false);
    }
  };

  const handleVerifyFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setVerifyBusy(true);
    setVerifyReport(null);
    setVerifyError(null);
    try {
      const res = await verifyBackupFile(file, verifyPassphrase || undefined);
      setVerifyReport(res.report);
      if (res.error) setVerifyError(res.error);
    } finally {
      setVerifyBusy(false);
    }
  };

  const lastOk = summary?.last_successful_backup ?? null;
  const retention = summary?.retention_policy ?? BACKUP_RETENTION_POLICY;

  return (
    <div className="space-y-8">
      <div className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-[#EBF8FA] text-[#087F8C] flex items-center justify-center border border-[#DFEAF0]">
              <ShieldCheck size={24} />
            </div>
            <div>
              <h3 className="text-xl font-black text-[#172B3A]">مراقبة النسخ الاحتياطية والأمان</h3>
              <p className="text-xs text-[#718394] font-medium">
                حالة النسخ التلقائية، التحقق من السلامة (SHA-256)، التشفير (AES-256-GCM)، وسجل الاستعادة.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadSummary(true)}
            disabled={loading}
            className="bg-[#F5FAFC] border border-[#DFEAF0] text-[#172B3A] px-4 py-2.5 rounded-xl font-bold text-xs hover:bg-white transition-all flex items-center gap-2 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw size={15} className={`text-[#087F8C] ${loading ? 'animate-spin' : ''}`} /> تحديث الحالة
          </button>
        </div>

        {error && (
          <div className="mb-5 p-4 rounded-2xl text-xs font-bold flex items-center gap-2 border bg-red-50 text-red-700 border-red-200">
            <AlertTriangle size={16} /> <span>{error}</span>
          </div>
        )}

        {summary && summary.failed_last_7_days > 0 && (
          <div className="mb-5 p-4 rounded-2xl text-xs font-bold flex items-center gap-2 border bg-red-50 text-red-700 border-red-200">
            <AlertTriangle size={16} />
            <span>
              تنبيه: يوجد <strong className="fv-num">{summary.failed_last_7_days}</strong> عملية نسخ احتياطي فاشلة خلال آخر 7 أيام. يرجى مراجعة السجل أدناه.
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <div className="bg-[#F5FAFC] p-4 rounded-2xl border border-[#DFEAF0]">
            <p className="text-[11px] font-bold text-[#718394] mb-1 flex items-center gap-1.5">
              <CheckCircle2 size={14} className="text-emerald-600" /> آخر نسخة ناجحة
            </p>
            <p className="text-xs font-black text-[#172B3A] fv-num">
              {lastOk?.completed_at || lastOk?.started_at
                ? new Date(lastOk.completed_at || lastOk.started_at).toLocaleString('ar-EG')
                : 'لا توجد بعد'}
            </p>
            {lastOk && (
              <p className="text-[10px] text-[#718394] mt-1 font-bold">
                النوع: {BACKUP_TYPE_LABELS[lastOk.backup_type] || lastOk.backup_type} • الحجم: {formatBackupBytes(lastOk.size_bytes)}
              </p>
            )}
          </div>

          <div className="bg-[#F5FAFC] p-4 rounded-2xl border border-[#DFEAF0]">
            <p className="text-[11px] font-bold text-[#718394] mb-1 flex items-center gap-1.5">
              <Clock size={14} className="text-[#087F8C]" /> النسخة التلقائية القادمة
            </p>
            <p className="text-xs font-black text-[#172B3A] fv-num">
              {summary?.next_scheduled_backup
                ? new Date(summary.next_scheduled_backup).toLocaleString('ar-EG')
                : 'يومياً 02:30 ص (القاهرة)'}
            </p>
            <p className="text-[10px] text-[#718394] mt-1 font-bold">
              الاحتفاظ: {retention.dailyDays}ي يومي • {retention.weeklyDays}ي أسبوعي • {retention.monthlyDays}ي شهري
            </p>
          </div>

          <div className="bg-[#F5FAFC] p-4 rounded-2xl border border-[#DFEAF0]">
            <p className="text-[11px] font-bold text-[#718394] mb-1 flex items-center gap-1.5">
              <Database size={14} className="text-[#1769AA]" /> إصدار المخطط والجداول
            </p>
            <p className="text-xs font-black text-[#172B3A] truncate fv-mono" title={summary?.current_schema_version || ''}>
              {summary?.current_schema_version || 'غير محدد'}
            </p>
            <p className="text-[10px] text-[#718394] mt-1 font-bold fv-num">
              ملفات التخزين المرصودة: {summary?.storage_objects_count ?? 0} • السلال: {COVERED_STORAGE_BUCKETS.length}
            </p>
          </div>

          <div className="bg-[#F5FAFC] p-4 rounded-2xl border border-[#DFEAF0]">
            <p className="text-[11px] font-bold text-[#718394] mb-1 flex items-center gap-1.5">
              <HardDrive size={14} className="text-[#087F8C]" /> الوجهة والتحقق
            </p>
            <p className="text-xs font-black text-[#172B3A] truncate">
              {lastOk?.destination || 'GitHub Actions / Google Drive'}
            </p>
            <div className="mt-1">{renderBadge(lastOk?.validation_status || 'pending')}</div>
          </div>
        </div>

        {/* Encrypted Export + Backup File Integrity Verifier */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
          <div className="bg-[#F5FAFC] p-5 rounded-2xl border border-[#DFEAF0] space-y-3">
            <h4 className="text-sm font-black text-[#172B3A] flex items-center gap-2">
              <Lock size={16} className="text-[#087F8C]" /> تصدير نسخة مشفّرة (AES-256-GCM)
            </h4>
            <p className="text-[11px] text-[#718394] leading-relaxed">
              تشفير كامل لملف النسخة داخل المتصفح قبل تنزيله. احتفظ بكلمة المرور في مكان آمن منفصل — لا يمكن الاستعادة بدونها.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="password"
                value={encryptPassphrase}
                onChange={(e) => setEncryptPassphrase(e.target.value)}
                placeholder="كلمة مرور التشفير (12 حرفاً على الأقل)"
                className={`${inputClass} flex-1 min-w-[180px] text-xs py-2`}
                autoComplete="new-password"
              />
              <button
                type="button"
                onClick={() => void handleEncryptedExport()}
                disabled={encryptBusy}
                className="fv-btn-primary text-white px-4 py-2 rounded-xl font-bold text-xs cursor-pointer disabled:opacity-60"
              >
                {encryptBusy ? 'جاري التشفير...' : 'تصدير مشفّر'}
              </button>
            </div>
            {encryptFeedback && (
              <p className={`text-[11px] font-bold ${encryptFeedback.type === 'success' ? 'text-emerald-700' : 'text-red-600'}`}>
                {encryptFeedback.message}
              </p>
            )}
          </div>

          <div className="bg-[#F5FAFC] p-5 rounded-2xl border border-[#DFEAF0] space-y-3">
            <h4 className="text-sm font-black text-[#172B3A] flex items-center gap-2">
              <FileCheck2 size={16} className="text-[#087F8C]" /> التحقق من سلامة ملف نسخة احتياطية
            </h4>
            <p className="text-[11px] text-[#718394] leading-relaxed">
              افحص الصيغة، بصمة SHA-256، عدد السجلات، والجداول الأساسية دون تعديل قاعدة البيانات.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="password"
                value={verifyPassphrase}
                onChange={(e) => setVerifyPassphrase(e.target.value)}
                placeholder="كلمة المرور (فقط للملفات المشفّرة)"
                className={`${inputClass} flex-1 min-w-[180px] text-xs py-2`}
                autoComplete="off"
              />
              <label className="bg-white border border-[#DFEAF0] text-[#087F8C] hover:border-[#087F8C] px-4 py-2 rounded-xl font-bold text-xs cursor-pointer inline-flex items-center gap-1.5">
                {verifyBusy ? 'جاري الفحص...' : 'اختيار ملف للفحص'}
                <input type="file" accept=".json" className="hidden" onChange={handleVerifyFile} disabled={verifyBusy} />
              </label>
            </div>
            {verifyError && <p className="text-[11px] font-bold text-red-600">{verifyError}</p>}
            {verifyReport && (
              <div className="text-[11px] bg-white p-3 rounded-xl border border-[#DFEAF0] space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#172B3A]">نتيجة الفحص:</span>
                  {renderBadge(verifyReport.status)}
                </div>
                <p className="text-[#718394] fv-num">
                  الجداول: {verifyReport.tableCount} • السجلات: {verifyReport.totalRows} • ملفات التخزين: {verifyReport.storageObjectsCount}
                </p>
                {verifyReport.errors.map((err, i) => (
                  <p key={i} className="text-red-600 font-bold">• {err}</p>
                ))}
                {verifyReport.warnings.map((warn, i) => (
                  <p key={i} className="text-amber-700 font-bold">• {warn}</p>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Coverage Matrix (Storage Buckets, Firebase, Excluded Secrets) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
          <div className="bg-[#F5FAFC] p-4 rounded-2xl border border-[#DFEAF0]">
            <h5 className="text-xs font-black text-[#172B3A] mb-2">
              سلال التخزين المشمولة ({COVERED_STORAGE_BUCKETS.length})
            </h5>
            <ul className="space-y-1 text-[11px] text-[#718394]">
              {COVERED_STORAGE_BUCKETS.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">{b.label}</span>
                  <span className="fv-mono text-[10px] text-[#087F8C]">{b.id}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="bg-[#F5FAFC] p-4 rounded-2xl border border-[#DFEAF0]">
            <h5 className="text-xs font-black text-[#172B3A] mb-2">
              تغطية Firebase المستقلة
            </h5>
            <ul className="space-y-1 text-[11px] text-[#718394]">
              {COVERED_FIREBASE_COLLECTIONS.map((c) => (
                <li key={c.path}>
                  <span className="fv-mono text-[10px] text-[#1769AA]">{c.path}</span> — {c.description}
                </li>
              ))}
              <li className="pt-1 font-bold text-[#172B3A]">• Firebase Auth users (تصدير مستقل ومشفّر)</li>
            </ul>
          </div>

          <div className="bg-amber-50/70 p-4 rounded-2xl border border-amber-200/80">
            <h5 className="text-xs font-black text-[#172B3A] mb-2">
              جداول مستبعدة أمنياً ({EXCLUDED_TABLES.length})
            </h5>
            {(summary?.excluded_tables ?? EXCLUDED_TABLES).map((ex) => (
              <div key={ex.table} className="text-[11px] text-[#718394] leading-relaxed">
                <p className="font-bold text-amber-800 fv-mono">{ex.table}</p>
                <p>{ex.reason}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Backup & Restore History */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-[#DFEAF0] rounded-2xl overflow-hidden bg-white">
            <div className="px-4 py-3 bg-[#F5FAFC] border-b border-[#DFEAF0] flex items-center justify-between">
              <h4 className="text-xs font-black text-[#172B3A] flex items-center gap-1.5">
                <History size={14} className="text-[#087F8C]" /> سجل النسخ الاحتياطية
              </h4>
              <span className="text-[10px] font-bold text-[#718394] fv-num">
                {summary?.recent_backups.length ?? 0}
              </span>
            </div>
            {!summary || summary.recent_backups.length === 0 ? (
              <p className="p-5 text-center text-xs font-bold text-[#718394]">
                لا توجد عمليات نسخ مسجّلة بعد.
              </p>
            ) : (
              <div className="divide-y divide-[#DFEAF0] max-h-64 overflow-y-auto">
                {summary.recent_backups.map((b) => (
                  <div key={b.id} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-[#172B3A] truncate">
                        {BACKUP_TYPE_LABELS[b.backup_type] || b.backup_type} • {b.destination}
                      </p>
                      <p className="text-[10px] text-[#718394] fv-num">
                        {new Date(b.started_at).toLocaleString('ar-EG')} • {formatBackupBytes(b.size_bytes)}
                        {typeof b.total_rows === 'number' ? ` • ${b.total_rows} سجل` : ''}
                      </p>
                    </div>
                    {renderBadge(b.status)}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border border-[#DFEAF0] rounded-2xl overflow-hidden bg-white">
            <div className="px-4 py-3 bg-[#F5FAFC] border-b border-[#DFEAF0] flex items-center justify-between">
              <h4 className="text-xs font-black text-[#172B3A] flex items-center gap-1.5">
                <History size={14} className="text-[#1769AA]" /> سجل عمليات الاستعادة
              </h4>
              <span className="text-[10px] font-bold text-[#718394] fv-num">
                {summary?.recent_restores.length ?? 0}
              </span>
            </div>
            {!summary || summary.recent_restores.length === 0 ? (
              <p className="p-5 text-center text-xs font-bold text-[#718394]">
                لا توجد عمليات استعادة مسجّلة بعد.
              </p>
            ) : (
              <div className="divide-y divide-[#DFEAF0] max-h-64 overflow-y-auto">
                {summary.recent_restores.map((r) => (
                  <div key={r.id} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-[#172B3A] truncate fv-num">
                        استعادة من {r.backup_exported_at ? new Date(r.backup_exported_at).toLocaleString('ar-EG') : 'غير محدد'}
                      </p>
                      <p className="text-[10px] text-[#718394] fv-num">
                        {new Date(r.started_at).toLocaleString('ar-EG')}
                        {r.pre_restore_backup_id ? ' • مع لقطة أمان مسبقة' : ''}
                      </p>
                    </div>
                    {renderBadge(r.status)}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
