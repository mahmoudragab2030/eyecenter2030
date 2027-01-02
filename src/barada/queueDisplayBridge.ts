// Browser-side helper for syncing public waiting display data in preview/mock mode
// (when real Supabase env vars are not set and iframe / top-level tabs have isolated localStorage).
// Strictly a no-op when real Supabase is configured or during Vitest unit tests.

export interface QueueDisplayBridgeEntry {
  id: string;
  queue_date: string;
  queue_number: number;
  call_order: number;
  patient_name: string;
  doctor_name: string;
  room_label: string;
  primary_status: string;
  current_stage: string;
  priority_level: string;
  is_called: boolean;
  called_at: string | null;
  call_count: number;
  stage_started_at: string | null;
  updated_at: string | null;
}

export interface QueueDisplayBridgeSettings {
  display_enabled: boolean;
  display_welcome_message: string;
  display_refresh_seconds: number;
  display_page_size: number;
  display_page_interval_seconds: number;
  display_show_doctor: boolean;
  display_show_room: boolean;
  display_show_stage: boolean;
  display_audio_enabled: boolean;
  display_voice_announcement: boolean;
  display_fullscreen_hint: boolean;
  priority_order_enabled: boolean;
  doctor_rooms: Record<string, string>;
}

export interface QueueDisplayBridgeSnapshot {
  entries: QueueDisplayBridgeEntry[];
  settings: QueueDisplayBridgeSettings | null;
  updatedAt: number;
}

const BRIDGE_URL = '/api/public/queue-display-sync';

export function isPreviewMockBridgeEnabled(): boolean {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return false;
  if (import.meta.env?.MODE === 'test') return false;
  if (import.meta.env?.['VITE_SUPABASE_URL']) return false;
  return true;
}

export function sanitizeEntryForBridge(raw: Record<string, unknown>): QueueDisplayBridgeEntry | null {
  const id = String(raw.id ?? '').trim();
  const queueDate = String(raw.queue_date ?? raw.queueDate ?? '').slice(0, 10);
  const queueNumber = Number(raw.queue_number ?? raw.queueNumber ?? 0);
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(queueDate) || !Number.isFinite(queueNumber) || queueNumber <= 0) {
    return null;
  }
  return {
    id,
    queue_date: queueDate,
    queue_number: Math.round(queueNumber),
    call_order: Number.isFinite(Number(raw.call_order ?? raw.callOrder))
      ? Math.round(Number(raw.call_order ?? raw.callOrder))
      : Math.round(queueNumber),
    patient_name: String(raw.patient_name ?? raw.patientName ?? '').trim().slice(0, 140),
    doctor_name: String(raw.doctor_name ?? raw.doctorName ?? '').trim().slice(0, 120),
    room_label: String(raw.room_label ?? raw.roomLabel ?? '').trim().slice(0, 60),
    primary_status: String(raw.primary_status ?? raw.primaryStatus ?? 'تم الحجز').trim().slice(0, 40),
    current_stage: String(raw.current_stage ?? raw.currentStage ?? 'تم الحجز').trim().slice(0, 60),
    priority_level: String(raw.priority_level ?? raw.priorityLevel ?? 'normal').trim().slice(0, 20),
    is_called: Boolean(raw.is_called ?? raw.isCalled),
    called_at: (raw.called_at ?? raw.calledAt) ? String(raw.called_at ?? raw.calledAt).slice(0, 40) : null,
    call_count: Number.isFinite(Number(raw.call_count ?? raw.callCount))
      ? Math.max(0, Math.round(Number(raw.call_count ?? raw.callCount)))
      : 0,
    stage_started_at: (raw.stage_started_at ?? raw.stageStartedAt)
      ? String(raw.stage_started_at ?? raw.stageStartedAt).slice(0, 40)
      : null,
    updated_at: (raw.updated_at ?? raw.updatedAt) ? String(raw.updated_at ?? raw.updatedAt).slice(0, 40) : null,
  };
}

export function sanitizeSettingsForBridge(
  raw: Record<string, unknown> | null | undefined,
): QueueDisplayBridgeSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawRooms = (raw.doctor_rooms ?? raw.doctorRooms) as Record<string, unknown> | undefined;
  const doctorRooms: Record<string, string> = {};
  if (rawRooms && typeof rawRooms === 'object' && !Array.isArray(rawRooms)) {
    for (const [k, v] of Object.entries(rawRooms)) {
      const key = String(k || '').trim().slice(0, 120);
      const val = String(v || '').trim().slice(0, 60);
      if (key && val) doctorRooms[key] = val;
    }
  }
  return {
    display_enabled: (raw.display_enabled ?? raw.displayEnabled) !== false,
    display_welcome_message: String(
      raw.display_welcome_message ??
        raw.displayWelcomeMessage ??
        'أهلاً بكم في مركز برادة للعيون — يرجى الانتظار حتى ظهور رقم دوركم',
    )
      .trim()
      .slice(0, 300),
    display_refresh_seconds: Number(raw.display_refresh_seconds ?? raw.displayRefreshSeconds ?? 10) || 10,
    display_page_size: Number(raw.display_page_size ?? raw.displayPageSize ?? 8) || 8,
    display_page_interval_seconds:
      Number(raw.display_page_interval_seconds ?? raw.displayPageIntervalSeconds ?? 8) || 8,
    display_show_doctor: (raw.display_show_doctor ?? raw.displayShowDoctor) !== false,
    display_show_room: (raw.display_show_room ?? raw.displayShowRoom) !== false,
    display_show_stage: (raw.display_show_stage ?? raw.displayShowStage) !== false,
    display_audio_enabled: (raw.display_audio_enabled ?? raw.displayAudioEnabled) !== false,
    display_voice_announcement: (raw.display_voice_announcement ?? raw.displayVoiceAnnouncement) !== false,
    display_fullscreen_hint: (raw.display_fullscreen_hint ?? raw.displayFullscreenHint) !== false,
    priority_order_enabled: (raw.priority_order_enabled ?? raw.priorityOrderEnabled) !== false,
    doctor_rooms: doctorRooms,
  };
}

let pendingTimer: number | null = null;
let pendingPayload: {
  entries?: QueueDisplayBridgeEntry[];
  settings?: QueueDisplayBridgeSettings | null;
  scopedDate?: string;
  replaceAll?: boolean;
} | null = null;

export function pushQueueDisplayBridgeSnapshot(options: {
  entries?: Array<Record<string, unknown>>;
  settings?: Record<string, unknown> | null;
  scopedDate?: string;
  replaceAll?: boolean;
}): void {
  if (!isPreviewMockBridgeEnabled()) return;

  const cleanEntries = Array.isArray(options.entries)
    ? options.entries
        .map((e) => sanitizeEntryForBridge(e))
        .filter((e): e is QueueDisplayBridgeEntry => e !== null)
    : undefined;
  const cleanSettings =
    options.settings !== undefined ? sanitizeSettingsForBridge(options.settings) : undefined;

  pendingPayload = {
    entries: cleanEntries ?? pendingPayload?.entries,
    settings: cleanSettings !== undefined ? cleanSettings : pendingPayload?.settings,
    scopedDate: options.scopedDate ?? pendingPayload?.scopedDate,
    replaceAll: options.replaceAll ?? pendingPayload?.replaceAll,
  };

  if (pendingTimer !== null) return;
  pendingTimer = window.setTimeout(() => {
    const body = pendingPayload;
    pendingPayload = null;
    pendingTimer = null;
    if (!body) return;
    void fetch(BRIDGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {
      // Silently ignore network errors in offline/preview environments
    });
  }, 60);
}

let lastSnapshotCache: QueueDisplayBridgeSnapshot | null = null;

export async function pullQueueDisplayBridgeSnapshot(
  since?: number,
): Promise<{ snapshot: QueueDisplayBridgeSnapshot | null; unchanged: boolean }> {
  if (!isPreviewMockBridgeEnabled()) return { snapshot: null, unchanged: false };
  try {
    const query = since && since > 0 ? `?since=${encodeURIComponent(String(since))}` : '';
    const res = await fetch(`${BRIDGE_URL}${query}`, { cache: 'no-store' });
    if (!res.ok) return { snapshot: lastSnapshotCache, unchanged: false };
    const data = (await res.json()) as Record<string, unknown>;
    if (data.unchanged === true) {
      return { snapshot: lastSnapshotCache, unchanged: true };
    }
    const entries = Array.isArray(data.entries)
      ? data.entries
          .map((e) => sanitizeEntryForBridge(e as Record<string, unknown>))
          .filter((e): e is QueueDisplayBridgeEntry => e !== null)
      : [];
    const settings = sanitizeSettingsForBridge(data.settings as Record<string, unknown> | null);
    const updatedAt = Number(data.updatedAt || 0);
    lastSnapshotCache = { entries, settings, updatedAt };
    return { snapshot: lastSnapshotCache, unchanged: false };
  } catch {
    return { snapshot: lastSnapshotCache, unchanged: false };
  }
}

export async function checkQueueDisplayBridgeUpdatedAt(since: number): Promise<number | null> {
  if (!isPreviewMockBridgeEnabled()) return null;
  try {
    const res = await fetch(`${BRIDGE_URL}?since=${encodeURIComponent(String(since))}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    const updatedAt = Number(data.updatedAt || 0);
    if (data.unchanged === true) return null;
    return updatedAt > since ? updatedAt : null;
  } catch {
    return null;
  }
}
