import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BellRing,
  ChevronLeft,
  ChevronRight,
  Clock,
  Maximize2,
  Minimize2,
  RefreshCw,
  Stethoscope,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import {
  DEFAULT_DISPLAY_WELCOME_MESSAGE,
  buildArabicTurnAnnouncementText,
  buildTurnAnnouncementKey,
  fetchPublicQueueDisplay,
} from './patientQueueService';
import {
  checkQueueDisplayBridgeUpdatedAt,
  isPreviewMockBridgeEnabled,
} from './queueDisplayBridge';
import type { PublicQueueDisplayItem, PublicQueueDisplayPayload } from './patientQueueTypes';

const DEFAULT_REFRESH_SECONDS = 10;
const DEFAULT_PAGE_SIZE = 8;
const DEFAULT_PAGE_INTERVAL_SECONDS = 8;

type ConnectionState = 'online' | 'reconnecting' | 'offline';

function playNotificationChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const playTone = (freq: number, start: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.02);
    };

    playTone(587.33, now, 0.28); // D5
    playTone(880.0, now + 0.22, 0.42); // A5
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 900);
  } catch {
    // Gracefully ignore autoplay or Web Audio restrictions
  }
}

function speakArabicAnnouncement(text: string): void {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'ar-EG';
    utterance.rate = 0.92;
    utterance.pitch = 1.0;
    const voices = window.speechSynthesis.getVoices();
    const arabicVoice = voices.find((v) => v.lang?.toLowerCase().startsWith('ar'));
    if (arabicVoice) utterance.voice = arabicVoice;
    window.speechSynthesis.speak(utterance);
  } catch {
    // Gracefully ignore speech synthesis restrictions
  }
}

export const PublicQueueDisplay: React.FC = () => {
  const [payload, setPayload] = useState<PublicQueueDisplayPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [connectionState, setConnectionState] = useState<ConnectionState>('online');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [now, setNow] = useState<Date>(() => new Date());

  const [offset, setOffset] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const lastAnnouncedKeyRef = useRef<string | null>(null);
  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;

  const pageSize = payload?.settings.pageSize ?? DEFAULT_PAGE_SIZE;
  const refreshSeconds = payload?.settings.refreshSeconds ?? DEFAULT_REFRESH_SECONDS;
  const pageIntervalSeconds =
    payload?.settings.pageIntervalSeconds ?? DEFAULT_PAGE_INTERVAL_SECONDS;
  const totalUpcoming = payload?.pagination.totalUpcoming ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalUpcoming / pageSize));
  const currentPage = Math.min(totalPages, Math.floor(offset / pageSize) + 1);

  const triggerAnnouncement = useCallback(
    (item: PublicQueueDisplayItem, audioEnabled: boolean, voiceEnabled: boolean, showRoom: boolean, force = false) => {
      if (isMutedRef.current && !force) return;
      if (audioEnabled || force) {
        playNotificationChime();
      }
      if (voiceEnabled || force) {
        const text = buildArabicTurnAnnouncementText(item, showRoom);
        window.setTimeout(() => speakArabicAnnouncement(text), audioEnabled || force ? 380 : 0);
      }
    },
    [],
  );

  const loadSnapshot = useCallback(
    async (requestedOffset: number, requestedLimit: number) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnectionState('offline');
        setFetchError('انقطع الاتصال بالإنترنت — يتم عرض آخر تحديث محفوظ');
        setLoading(false);
        return;
      }

      try {
        const data = await fetchPublicQueueDisplay({
          limit: requestedLimit,
          offset: requestedOffset,
        });

        // If offset fell past available rows after completions, reset cleanly to page 1
        if (requestedOffset > 0 && requestedOffset >= data.pagination.totalUpcoming) {
          setOffset(0);
          return;
        }

        setPayload(data);
        setLastSyncedAt(data.serverTime || new Date().toISOString());
        setConnectionState('online');
        setFetchError(null);

        const latestCalled = data.currentCalled[0];
        const isActiveCall = Boolean(
          latestCalled &&
            (latestCalled.publicStage === 'جاري النداء' ||
              (!data.settings.showStage && latestCalled.calledAt)),
        );
        const key = isActiveCall ? buildTurnAnnouncementKey(latestCalled) : null;
        if (key && latestCalled) {
          if (lastAnnouncedKeyRef.current === null) {
            // Seed ref on initial load without unexpected noise burst
            lastAnnouncedKeyRef.current = key;
          } else if (lastAnnouncedKeyRef.current !== key) {
            lastAnnouncedKeyRef.current = key;
            if (data.displayEnabled && (data.settings.audioEnabled || data.settings.voiceAnnouncement)) {
              triggerAnnouncement(
                latestCalled,
                data.settings.audioEnabled,
                data.settings.voiceAnnouncement,
                data.settings.showRoom,
              );
            }
          }
        }
      } catch (err: any) {
        setConnectionState((prev) => (prev === 'offline' ? 'offline' : 'reconnecting'));
        setFetchError(err?.message || 'تعذر الاتصال بالخادم — جاري إعادة المحاولة');
      } finally {
        setLoading(false);
      }
    },
    [triggerAnnouncement],
  );

  // Initial & offset-driven fetch
  useEffect(() => {
    void loadSnapshot(offset, pageSize);
  }, [loadSnapshot, offset, pageSize]);

  // Periodic polling based on DB settings refresh rate
  useEffect(() => {
    const id = window.setInterval(() => {
      void loadSnapshot(offset, pageSize);
    }, Math.max(5, refreshSeconds) * 1000);
    return () => window.clearInterval(id);
  }, [loadSnapshot, offset, pageSize, refreshSeconds]);

  // Fast change detection against the preview/mock server bridge across partitioned tabs
  const lastBridgeCheckRef = useRef<number>(0);
  useEffect(() => {
    if (!isPreviewMockBridgeEnabled()) return;
    const id = window.setInterval(async () => {
      const nextAt = await checkQueueDisplayBridgeUpdatedAt(lastBridgeCheckRef.current);
      if (nextAt !== null) {
        lastBridgeCheckRef.current = nextAt;
        void loadSnapshot(offset, pageSize);
      }
    }, 2000);
    return () => window.clearInterval(id);
  }, [loadSnapshot, offset, pageSize]);

  // Auto-rotation across upcoming pages when totalUpcoming > pageSize
  useEffect(() => {
    if (totalUpcoming <= pageSize) {
      if (offset !== 0) setOffset(0);
      return;
    }
    const id = window.setInterval(() => {
      setOffset((prev) => {
        const next = prev + pageSize;
        return next >= totalUpcoming ? 0 : next;
      });
    }, Math.max(3, pageIntervalSeconds) * 1000);
    return () => window.clearInterval(id);
  }, [totalUpcoming, pageSize, pageIntervalSeconds, offset]);

  // Live clock (Cairo time)
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Browser online/offline, realtime channel, BroadcastChannel & fullscreen listeners
  useEffect(() => {
    const handleOnline = () => {
      setConnectionState('reconnecting');
      void loadSnapshot(offset, pageSize);
    };
    const handleOffline = () => {
      setConnectionState('offline');
      setFetchError('انقطع الاتصال بالإنترنت — يتم عرض آخر تحديث محفوظ');
    };
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'barada_mock_db_v1' || e.key === null) {
        void loadSnapshot(offset, pageSize);
      }
    };
    const handleRealtimeRefresh = () => {
      void loadSnapshot(offset, pageSize);
    };

    const channel = supabase
      .channel(`public-queue-display-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'patient_queue_entries' }, () => {
        void loadSnapshot(offset, pageSize);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'patient_queue_settings' }, () => {
        void loadSnapshot(offset, pageSize);
      })
      .subscribe();

    let broadcastChannel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        broadcastChannel = new BroadcastChannel('barada-queue-display');
        broadcastChannel.onmessage = () => {
          void loadSnapshot(offset, pageSize);
        };
      } catch {
        broadcastChannel = null;
      }
    }

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('storage', handleStorage);
    window.addEventListener('barada-realtime-refresh', handleRealtimeRefresh);
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('barada-realtime-refresh', handleRealtimeRefresh);
      document.removeEventListener('fullscreenchange', handleFsChange);
      if (broadcastChannel) {
        try {
          broadcastChannel.close();
        } catch {
          // ignore
        }
      }
      void supabase.removeChannel(channel);
    };
  }, [loadSnapshot, offset, pageSize]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be blocked inside restricted embeds
    }
  };

  const handleReplay = () => {
    const latestCalled = payload?.currentCalled[0];
    if (!latestCalled) return;
    triggerAnnouncement(latestCalled, true, true, payload?.settings.showRoom ?? true, true);
  };

  const cairoDateStr = now.toLocaleDateString('ar-EG', {
    timeZone: 'Africa/Cairo',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const cairoTimeStr = now.toLocaleTimeString('ar-EG', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const lastSyncTimeLabel = lastSyncedAt
    ? new Date(lastSyncedAt).toLocaleTimeString('ar-EG', {
        timeZone: 'Africa/Cairo',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null;

  const settings = payload?.settings;
  const welcomeMessage = settings?.welcomeMessage || DEFAULT_DISPLAY_WELCOME_MESSAGE;
  const showDoctor = settings?.showDoctor !== false;
  const showRoom = settings?.showRoom !== false;
  const showStage = settings?.showStage !== false;
  const showFullscreenHint = settings?.fullscreenHint !== false;
  const primaryCalled = payload?.currentCalled[0] ?? null;
  const secondaryCalled = payload?.currentCalled.slice(1) ?? [];

  return (
    <div
      dir="rtl"
      className="min-h-screen bg-[#0B1F35] text-[#F5FAFC] flex flex-col select-none"
    >
      {/* Top Bar */}
      <header className="bg-[#102C48] border-b border-white/10 px-5 sm:px-8 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-[#087F8C] flex items-center justify-center shadow-lg">
            <Clock size={26} className="text-white" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black tracking-tight text-white">
              مركز برادة للعيون
            </h1>
            <p className="text-xs sm:text-sm font-bold text-[#25B8C7]">
              شاشة عرض انتظار المرضى
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 sm:gap-5">
          <div className="text-left sm:text-end">
            <div className="text-xl sm:text-2xl font-black text-white fv-num leading-tight">
              {cairoTimeStr}
            </div>
            <div className="text-xs font-semibold text-white/75">{cairoDateStr}</div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsMuted((m) => !m)}
              className={`p-2.5 rounded-xl border transition-colors ${
                isMuted
                  ? 'bg-rose-500/20 border-rose-400/40 text-rose-200'
                  : 'bg-white/10 border-white/15 text-white hover:bg-white/20'
              }`}
              title={isMuted ? 'تشغيل الصوت' : 'كتم الصوت'}
              aria-label={isMuted ? 'تشغيل الصوت' : 'كتم الصوت'}
            >
              {isMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>

            <button
              type="button"
              onClick={handleReplay}
              disabled={!primaryCalled}
              className="p-2.5 rounded-xl bg-white/10 border border-white/15 text-white hover:bg-white/20 disabled:opacity-40 transition-colors"
              title="إعادة نداء الدور الحالي"
              aria-label="إعادة نداء الدور الحالي"
            >
              <BellRing size={18} />
            </button>

            <button
              type="button"
              onClick={() => void loadSnapshot(offset, pageSize)}
              className="p-2.5 rounded-xl bg-white/10 border border-white/15 text-white hover:bg-white/20 transition-colors"
              title="تحديث الآن"
              aria-label="تحديث الآن"
            >
              <RefreshCw size={18} />
            </button>

            {showFullscreenHint && (
              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                className="p-2.5 rounded-xl bg-[#087F8C] hover:bg-[#25B8C7] text-white transition-colors flex items-center gap-1.5 text-xs font-bold"
                title={isFullscreen ? 'إنهاء ملء الشاشة' : 'عرض بملء الشاشة'}
                aria-label={isFullscreen ? 'إنهاء ملء الشاشة' : 'عرض بملء الشاشة'}
              >
                {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
                <span className="hidden md:inline">
                  {isFullscreen ? 'تصغير' : 'ملء الشاشة'}
                </span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Connection Status Banner (when offline/reconnecting — retains last valid snapshot) */}
      {(connectionState !== 'online' || fetchError) && (
        <div
          role="status"
          className="bg-amber-500/20 border-b border-amber-400/40 px-6 py-2.5 flex flex-wrap items-center justify-center gap-2 text-xs sm:text-sm font-bold text-amber-100"
        >
          <WifiOff size={16} className="text-amber-300 shrink-0" />
          <span>
            {fetchError || 'انقطع الاتصال مؤقتاً — جاري إعادة المحاولة'}
            {lastSyncTimeLabel ? ` (آخر تحديث ناجح: ${lastSyncTimeLabel})` : ''}
          </span>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 p-5 sm:p-8 flex flex-col gap-6 max-w-[1600px] w-full mx-auto">
        {loading && !payload ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center py-20">
            <RefreshCw size={40} className="animate-spin text-[#25B8C7]" />
            <p className="text-xl font-bold text-white/90">جاري تحميل بيانات الانتظار...</p>
          </div>
        ) : payload && !payload.displayEnabled ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center py-20 bg-[#102C48] rounded-3xl border border-white/10 p-10">
            <Clock size={48} className="text-[#25B8C7]" />
            <h2 className="text-2xl sm:text-3xl font-black text-white">
              شاشة عرض الانتظار متوقفة مؤقتاً
            </h2>
            <p className="text-sm sm:text-base font-semibold text-white/75 max-w-md">
              يرجى التوجه إلى مكتب الاستقبال للمساعدة أو الانتظار حتى إعادة تفعيل الشاشة.
            </p>
          </div>
        ) : (
          <>
            {/* Independent Aggregate Stats */}
            <section className="grid grid-cols-3 gap-4">
              <div className="bg-[#102C48] border border-white/10 rounded-2xl p-4 sm:p-5 flex items-center justify-between">
                <div>
                  <div className="text-xs sm:text-sm font-bold text-white/70">في الانتظار</div>
                  <div className="text-3xl sm:text-5xl font-black text-[#25B8C7] mt-1 fv-num">
                    {payload?.stats.waitingCount ?? 0}
                  </div>
                </div>
                <Users size={34} className="text-[#25B8C7]/60 hidden sm:block" />
              </div>
              <div className="bg-[#102C48] border border-white/10 rounded-2xl p-4 sm:p-5 flex items-center justify-between">
                <div>
                  <div className="text-xs sm:text-sm font-bold text-white/70">داخل الكشف / الفحص</div>
                  <div className="text-3xl sm:text-5xl font-black text-amber-300 mt-1 fv-num">
                    {payload?.stats.inProgressCount ?? 0}
                  </div>
                </div>
                <Stethoscope size={34} className="text-amber-300/60 hidden sm:block" />
              </div>
              <div className="bg-[#102C48] border border-white/10 rounded-2xl p-4 sm:p-5 flex items-center justify-between">
                <div>
                  <div className="text-xs sm:text-sm font-bold text-white/70">تمت زيارتهم اليوم</div>
                  <div className="text-3xl sm:text-5xl font-black text-emerald-300 mt-1 fv-num">
                    {payload?.stats.completedCount ?? 0}
                  </div>
                </div>
                <Clock size={34} className="text-emerald-300/60 hidden sm:block" />
              </div>
            </section>

            {/* Primary Grid: Current Called & Upcoming List */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 flex-1 min-h-0">
              {/* Current Called Turn */}
              <section className="lg:col-span-5 bg-gradient-to-br from-[#087F8C] to-[#0B3C5D] rounded-3xl border border-[#25B8C7]/40 p-6 sm:p-8 flex flex-col justify-between shadow-2xl">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-white/15 text-white text-sm font-black">
                    <BellRing size={17} /> الدور الحالي
                  </span>
                  {primaryCalled?.isPriority && (
                    <span className="px-3 py-1 rounded-full bg-amber-400 text-[#0B1F35] text-xs font-black">
                      أولوية
                    </span>
                  )}
                </div>

                {primaryCalled ? (
                  <div className="my-8 text-center space-y-4">
                    <div
                      data-testid="current-called-number"
                      className="text-8xl sm:text-9xl font-black text-white fv-num leading-none drop-shadow-lg"
                    >
                      #{primaryCalled.queueNumber}
                    </div>
                    {primaryCalled.patientName && (
                      <div
                        data-testid="current-called-name"
                        className="text-2xl sm:text-3xl font-black text-white tracking-tight truncate px-2"
                      >
                        {primaryCalled.patientName}
                      </div>
                    )}
                    <div className="space-y-2">
                      {showRoom && primaryCalled.roomLabel && (
                        <div className="inline-block px-5 py-2 rounded-2xl bg-white text-[#0B1F35] text-xl sm:text-2xl font-black shadow-md">
                          {primaryCalled.roomLabel}
                        </div>
                      )}
                      {showDoctor && primaryCalled.doctorName && (
                        <div className="text-lg sm:text-xl font-bold text-white/95">
                          {primaryCalled.doctorName}
                        </div>
                      )}
                      {showStage && primaryCalled.publicStage && (
                        <div className="text-sm font-bold text-cyan-100">
                          {primaryCalled.publicStage}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="my-12 text-center space-y-2">
                    <div className="text-5xl font-black text-white/40 fv-num">—</div>
                    <p className="text-lg font-bold text-white/80">
                      لا يوجد نداء حالياً — يرجى الانتظار
                    </p>
                  </div>
                )}

                {secondaryCalled.length > 0 && (
                  <div className="pt-4 border-t border-white/20 space-y-2">
                    <div className="text-xs font-bold text-white/75">أدوار تمت مناداتها مؤخراً</div>
                    <div className="flex flex-wrap gap-2">
                      {secondaryCalled.map((item) => (
                        <div
                          key={`${item.queueNumber}-${item.calledAt || ''}`}
                          className="px-3.5 py-2 rounded-xl bg-white/15 border border-white/20 flex items-center gap-2 text-sm font-black"
                        >
                          <span className="fv-num">#{item.queueNumber}</span>
                          {item.patientName && (
                            <span className="text-xs sm:text-sm font-bold text-white truncate max-w-[160px]">
                              {item.patientName}
                            </span>
                          )}
                          {showRoom && item.roomLabel && (
                            <span className="text-xs font-bold text-cyan-100">
                              ({item.roomLabel})
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              {/* Upcoming Paginated Turns */}
              <section className="lg:col-span-7 bg-[#102C48] rounded-3xl border border-white/10 p-6 flex flex-col justify-between">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-white/10 mb-4">
                    <h2 className="text-lg sm:text-xl font-black text-white">
                      الأدوار القادمة
                    </h2>
                    <div className="flex items-center gap-2">
                      {totalPages > 1 && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setOffset((prev) =>
                                prev - pageSize < 0 ? (totalPages - 1) * pageSize : prev - pageSize,
                              )
                            }
                            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white"
                            aria-label="الصفحة السابقة"
                          >
                            <ChevronRight size={16} />
                          </button>
                          <span className="text-xs font-bold text-white/80 fv-num px-1">
                            صفحة {currentPage} من {totalPages}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setOffset((prev) =>
                                prev + pageSize >= totalUpcoming ? 0 : prev + pageSize,
                              )
                            }
                            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white"
                            aria-label="الصفحة التالية"
                          >
                            <ChevronLeft size={16} />
                          </button>
                        </>
                      )}
                      <span className="px-3 py-1 rounded-full bg-[#087F8C]/25 border border-[#25B8C7]/40 text-[#25B8C7] text-xs font-black fv-num">
                        الإجمالي: {totalUpcoming}
                      </span>
                    </div>
                  </div>

                  {!payload || payload.upcoming.length === 0 ? (
                    <div className="py-16 text-center text-white/70 text-lg font-bold">
                      لا توجد أدوار أخرى في الانتظار حالياً
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {payload.upcoming.map((item) => (
                        <div
                          key={item.queueNumber}
                          className="bg-[#0B1F35]/70 border border-white/10 rounded-2xl p-4 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <div className="w-16 h-14 rounded-xl bg-[#087F8C] text-white flex items-center justify-center text-2xl font-black fv-num shrink-0">
                              #{item.queueNumber}
                            </div>
                            <div className="min-w-0 space-y-0.5">
                              {item.patientName && (
                                <div className="text-sm sm:text-base font-black text-white truncate">
                                  {item.patientName}
                                </div>
                              )}
                              {showDoctor && item.doctorName && (
                                <div
                                  className={`truncate ${
                                    item.patientName
                                      ? 'text-xs font-bold text-white/85'
                                      : 'text-sm sm:text-base font-bold text-white'
                                  }`}
                                >
                                  {item.doctorName}
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-white/70">
                                {showRoom && item.roomLabel && (
                                  <span className="text-[#25B8C7] font-bold">
                                    {item.roomLabel}
                                  </span>
                                )}
                                {showStage && item.publicStage && (
                                  <span>{item.publicStage}</span>
                                )}
                              </div>
                            </div>
                          </div>

                          {item.isPriority && (
                            <span className="px-2.5 py-1 rounded-full bg-amber-400/20 border border-amber-300/40 text-amber-200 text-[11px] font-black shrink-0">
                              أولوية
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Live / Last Sync subtle footer inside upcoming card */}
                <div className="mt-5 pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs text-white/60 font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    {connectionState === 'online' ? (
                      <>
                        <Wifi size={14} className="text-emerald-400" /> متصل • تحديث تلقائي كل{' '}
                        <span className="fv-num">{refreshSeconds}</span> ثانية
                      </>
                    ) : (
                      <>
                        <WifiOff size={14} className="text-amber-300" /> آخر تحديث محفوظ
                      </>
                    )}
                  </span>
                  {lastSyncTimeLabel && (
                    <span className="fv-num">آخر مزامنة: {lastSyncTimeLabel}</span>
                  )}
                </div>
              </section>
            </div>
          </>
        )}
      </main>

      {/* Bottom Welcome Banner */}
      <footer className="bg-[#102C48] border-t border-white/10 px-6 py-3.5 text-center">
        <p className="text-sm sm:text-base font-bold text-[#F5FAFC]">{welcomeMessage}</p>
      </footer>
    </div>
  );
};

export default PublicQueueDisplay;
