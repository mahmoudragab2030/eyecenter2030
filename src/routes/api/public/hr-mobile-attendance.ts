// Server-side authoritative clock, WebAuthn challenge issuer, and GPS geofence verifier
// for HR Mobile Biometric Attendance.
import { createFileRoute } from "@tanstack/react-router";
import { randomBytes } from "node:crypto";
import { cairoServerDateAndHhmm, validateGpsForAttendance } from "@/barada/hrMobileLogic";

const MAX_BODY_BYTES = 32 * 1024;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });

function hasSupabaseServerConfig(): boolean {
  return Boolean(process.env["SUPABASE_URL"] && process.env["SUPABASE_PUBLISHABLE_KEY"]);
}

async function verifySupabaseBearerUser(request: Request): Promise<{ id: string } | null> {
  const supabaseUrl = process.env["SUPABASE_URL"];
  const publishableKey = process.env["SUPABASE_PUBLISHABLE_KEY"];
  if (!supabaseUrl || !publishableKey) return null;

  const authHeader = request.headers.get("authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token || token.length < 20) return null;

  try {
    const res = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { id?: unknown };
    return typeof data?.id === "string" && data.id ? { id: data.id } : null;
  } catch {
    return null;
  }
}

function toFiniteNumberOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export const Route = createFileRoute("/api/public/hr-mobile-attendance")({
  server: {
    handlers: {
      GET: async () => {
        const clock = cairoServerDateAndHhmm(new Date());
        return json({ ok: true, ...clock, source: "server" });
      },
      POST: async ({ request }) => {
        try {
          const contentLen = Number(request.headers.get("content-length") || 0);
          if (contentLen > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);

          let verifiedUserId: string | null = null;
          if (hasSupabaseServerConfig()) {
            const user = await verifySupabaseBearerUser(request);
            if (!user) return json({ error: "Authentication required" }, 401);
            verifiedUserId = user.id;
          }

          const rawText = await request.text();
          if (rawText.length > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);
          const body = JSON.parse(rawText || "{}") as Record<string, unknown>;
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return json({ error: "Invalid payload" }, 400);
          }

          const action = typeof body.action === "string" ? body.action.trim() : "";
          const clock = cairoServerDateAndHhmm(new Date());

          if (action === "issue-challenge") {
            const challenge = randomBytes(32)
              .toString("base64")
              .replace(/\+/g, "-")
              .replace(/\//g, "_")
              .replace(/=+$/, "");
            return json({
              ok: true,
              challenge,
              expiresAt: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
              ...clock,
              userId: verifiedUserId,
            });
          }

          if (action === "verify-punch") {
            const eventType =
              body.eventType === "check_out"
                ? "check_out"
                : body.eventType === "check_in"
                  ? "check_in"
                  : null;
            if (!eventType) return json({ error: "Invalid eventType" }, 400);
            const deviceKey = typeof body.deviceKey === "string" ? body.deviceKey.trim().slice(0, 160) : "";
            if (deviceKey.length < 8) return json({ error: "Invalid deviceKey" }, 400);

            const gpsResult = validateGpsForAttendance({
              latitude: toFiniteNumberOrNull(body.latitude),
              longitude: toFiniteNumberOrNull(body.longitude),
              accuracyMeters: toFiniteNumberOrNull(body.accuracyMeters),
              workplaceLatitude: toFiniteNumberOrNull(body.workplaceLatitude),
              workplaceLongitude: toFiniteNumberOrNull(body.workplaceLongitude),
              workplaceMapsUrl: typeof body.workplaceMapsUrl === "string" ? body.workplaceMapsUrl : null,
              allowedRadiusMeters: Math.max(20, Math.min(5000, toFiniteNumberOrNull(body.allowedRadiusMeters) ?? 100)),
              maxGpsAccuracyMeters: Math.max(10, Math.min(500, toFiniteNumberOrNull(body.maxGpsAccuracyMeters) ?? 80)),
              requireGps: body.requireGps !== false,
            });

            return json({ ok: true, eventType, ...clock, source: "server", userId: verifiedUserId, gps: gpsResult });
          }

          return json({ error: "Unsupported action" }, 400);
        } catch {
          return json({ error: "Invalid JSON payload" }, 400);
        }
      },
    },
  },
});
