// Preview/mock-mode bridge for syncing the standalone /queue-display tab with PatientQueueHub
// across browser storage partitions (e.g. iframe preview <-> top-level tab).
// Strictly disabled (404) whenever real Supabase credentials are configured.
// Only allowlisted public-display fields are accepted or returned (never phones, codes, or medical notes).
import { createFileRoute } from "@tanstack/react-router";

interface PublicBridgeEntry {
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

interface PublicBridgeSettings {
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

interface BridgeState {
  entries: PublicBridgeEntry[];
  settings: PublicBridgeSettings | null;
  updatedAt: number;
}

const GLOBAL_KEY = "__baradaQueueDisplayBridgeState__";
const MAX_ENTRIES = 500;
const MAX_BODY_BYTES = 512 * 1024;

function getBridgeState(): BridgeState {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_KEY] || typeof g[GLOBAL_KEY] !== "object") {
    g[GLOBAL_KEY] = { entries: [], settings: null, updatedAt: 0 } satisfies BridgeState;
  }
  return g[GLOBAL_KEY] as BridgeState;
}

function isMockModeEnabled(): boolean {
  return !(process.env["SUPABASE_URL"] && process.env["SUPABASE_PUBLISHABLE_KEY"]);
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });

const clampStr = (val: unknown, max = 120): string =>
  typeof val === "string" ? val.trim().slice(0, max) : "";

const clampNum = (val: unknown, fallback: number, min: number, max: number): number => {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
};

function sanitizeEntry(raw: unknown): PublicBridgeEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = clampStr(r.id, 100);
  const queueDate = clampStr(r.queue_date, 10);
  const queueNumber = clampNum(r.queue_number, 0, 0, 999999);
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(queueDate) || queueNumber <= 0) return null;
  return {
    id,
    queue_date: queueDate,
    queue_number: queueNumber,
    call_order: clampNum(r.call_order, queueNumber, 0, 999999),
    patient_name: clampStr(r.patient_name, 140),
    doctor_name: clampStr(r.doctor_name, 120),
    room_label: clampStr(r.room_label, 60),
    primary_status: clampStr(r.primary_status, 40) || "تم الحجز",
    current_stage: clampStr(r.current_stage, 60) || "تم الحجز",
    priority_level: clampStr(r.priority_level, 20) || "normal",
    is_called: Boolean(r.is_called),
    called_at: r.called_at ? clampStr(String(r.called_at), 40) || null : null,
    call_count: clampNum(r.call_count, 0, 0, 999),
    stage_started_at: r.stage_started_at ? clampStr(String(r.stage_started_at), 40) || null : null,
    updated_at: r.updated_at ? clampStr(String(r.updated_at), 40) || null : null,
  };
}

function sanitizeDoctorRooms(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 100) break;
    const key = clampStr(k, 120);
    const val = clampStr(v, 60);
    if (key && val) {
      out[key] = val;
      count += 1;
    }
  }
  return out;
}

function sanitizeSettings(raw: unknown): PublicBridgeSettings | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return {
    display_enabled: r.display_enabled !== false,
    display_welcome_message:
      clampStr(r.display_welcome_message, 300) ||
      "أهلاً بكم في مركز برادة للعيون — يرجى الانتظار حتى ظهور رقم دوركم",
    display_refresh_seconds: clampNum(r.display_refresh_seconds, 10, 5, 120),
    display_page_size: clampNum(r.display_page_size, 8, 2, 20),
    display_page_interval_seconds: clampNum(r.display_page_interval_seconds, 8, 3, 60),
    display_show_doctor: r.display_show_doctor !== false,
    display_show_room: r.display_show_room !== false,
    display_show_stage: r.display_show_stage !== false,
    display_audio_enabled: r.display_audio_enabled !== false,
    display_voice_announcement: r.display_voice_announcement !== false,
    display_fullscreen_hint: r.display_fullscreen_hint !== false,
    priority_order_enabled: r.priority_order_enabled !== false,
    doctor_rooms: sanitizeDoctorRooms(r.doctor_rooms),
  };
}

export const Route = createFileRoute("/api/public/queue-display-sync")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isMockModeEnabled()) return json({ error: "Not available" }, 404);
        const state = getBridgeState();
        const url = new URL(request.url);
        const sinceRaw = url.searchParams.get("since");
        const since = sinceRaw ? Number(sinceRaw) : 0;
        if (Number.isFinite(since) && since > 0 && state.updatedAt > 0 && since >= state.updatedAt) {
          return json({ unchanged: true, updatedAt: state.updatedAt });
        }
        return json({
          entries: state.entries,
          settings: state.settings,
          updatedAt: state.updatedAt,
        });
      },
      POST: async ({ request }) => {
        if (!isMockModeEnabled()) return json({ error: "Not available" }, 404);
        try {
          const contentLen = Number(request.headers.get("content-length") || 0);
          if (contentLen > MAX_BODY_BYTES) {
            return json({ error: "Payload too large" }, 413);
          }
          const text = await request.text();
          if (text.length > MAX_BODY_BYTES) {
            return json({ error: "Payload too large" }, 413);
          }
          const parsed = JSON.parse(text) as Record<string, unknown>;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return json({ error: "Invalid payload" }, 400);
          }

          const state = getBridgeState();
          let changed = false;

          if (Array.isArray(parsed.entries)) {
            const sanitizedEntries: PublicBridgeEntry[] = [];
            for (const item of parsed.entries.slice(0, MAX_ENTRIES)) {
              const clean = sanitizeEntry(item);
              if (clean) sanitizedEntries.push(clean);
            }
            const nextMap = new Map<string, PublicBridgeEntry>();
            if (parsed.replaceAll === true) {
              for (const entry of sanitizedEntries) nextMap.set(entry.id, entry);
            } else {
              for (const existing of state.entries) nextMap.set(existing.id, existing);
              const scopedDates = new Set(sanitizedEntries.map((e) => e.queue_date));
              if (typeof parsed.scopedDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(parsed.scopedDate)) {
                scopedDates.add(parsed.scopedDate);
              }
              if (scopedDates.size > 0) {
                for (const [k, v] of nextMap.entries()) {
                  if (scopedDates.has(v.queue_date)) nextMap.delete(k);
                }
              }
              for (const entry of sanitizedEntries) nextMap.set(entry.id, entry);
            }
            state.entries = Array.from(nextMap.values()).slice(0, MAX_ENTRIES);
            changed = true;
          }

          if (parsed.settings !== undefined) {
            const cleanSettings = sanitizeSettings(parsed.settings);
            if (cleanSettings) {
              state.settings = cleanSettings;
              changed = true;
            }
          }

          if (changed) {
            state.updatedAt = Date.now();
          }

          return json({ ok: true, updatedAt: state.updatedAt, count: state.entries.length });
        } catch {
          return json({ error: "Invalid JSON payload" }, 400);
        }
      },
    },
  },
});
