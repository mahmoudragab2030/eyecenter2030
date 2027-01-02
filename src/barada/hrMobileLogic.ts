// Pure, reusable logic for GPS geofencing, WebAuthn capability checks, and server-side Cairo time.
import type { HrGpsValidationResult, HrMobileAttendanceSettingsRecord } from './hrMobileTypes';

export const DEFAULT_HR_MOBILE_SETTINGS: HrMobileAttendanceSettingsRecord = {
  id: 1,
  enabled: false,
  requireWebauthn: true,
  requireGps: true,
  enforceSingleDevice: true,
  workplaceName: 'مركز برادة للعيون',
  workplaceMapsUrl: null,
  workplaceLatitude: null,
  workplaceLongitude: null,
  allowedRadiusMeters: 100,
  maxGpsAccuracyMeters: 80,
  locationRetentionDays: 90,
  duplicateWindowSeconds: 120,
  allowLeaveRequests: true,
  allowAdvanceRequests: true,
  allowCorrectionRequests: true,
  updatedAt: new Date(0).toISOString(),
};

export function calculateHaversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

export function validateGpsForAttendance(params: {
  latitude?: number | null;
  longitude?: number | null;
  accuracyMeters?: number | null;
  workplaceLatitude: number | null;
  workplaceLongitude: number | null;
  workplaceMapsUrl?: string | null;
  allowedRadiusMeters: number;
  maxGpsAccuracyMeters: number;
  requireGps: boolean;
}): HrGpsValidationResult {
  const {
    latitude,
    longitude,
    accuracyMeters,
    workplaceLatitude,
    workplaceLongitude,
    workplaceMapsUrl,
    allowedRadiusMeters,
    maxGpsAccuracyMeters,
    requireGps,
  } = params;

  const hasCoords =
    workplaceLatitude !== null &&
    workplaceLongitude !== null &&
    Number.isFinite(workplaceLatitude) &&
    Number.isFinite(workplaceLongitude);
  const hasMapsUrl = Boolean(workplaceMapsUrl && normalizeGoogleMapsUrl(workplaceMapsUrl));

  if (!requireGps) {
    if (
      latitude !== null &&
      latitude !== undefined &&
      longitude !== null &&
      longitude !== undefined &&
      Number.isFinite(latitude) &&
      Number.isFinite(longitude) &&
      hasCoords
    ) {
      return {
        valid: true,
        distanceMeters: calculateHaversineDistanceMeters(
          latitude,
          longitude,
          workplaceLatitude!,
          workplaceLongitude!,
        ),
      };
    }
    return { valid: true, distanceMeters: null };
  }

  if (!hasCoords && !hasMapsUrl) {
    return {
      valid: false,
      distanceMeters: null,
      code: 'WORKPLACE_LOCATION_NOT_CONFIGURED',
      reason: 'لم يتم تحديد رابط Google Maps أو إحداثيات موقع العمل في إعدادات الموارد البشرية بعد',
    };
  }

  if (!hasCoords && hasMapsUrl) {
    // Workplace uses Google Maps link without coordinates: validate employee GPS reading & accuracy
    if (
      latitude === null ||
      latitude === undefined ||
      longitude === null ||
      longitude === undefined ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    ) {
      return {
        valid: false,
        distanceMeters: null,
        code: 'GPS_MISSING',
        reason: 'يجب السماح بالوصول إلى الموقع الجغرافي (GPS) لتسجيل الحضور بالهاتف',
      };
    }
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return {
        valid: false,
        distanceMeters: null,
        code: 'GPS_INVALID_COORDS',
        reason: 'إحداثيات الموقع الجغرافي غير صالحة',
      };
    }
    if (
      accuracyMeters !== null &&
      accuracyMeters !== undefined &&
      Number.isFinite(accuracyMeters) &&
      accuracyMeters > maxGpsAccuracyMeters
    ) {
      return {
        valid: false,
        distanceMeters: null,
        code: 'GPS_LOW_ACCURACY',
        reason: `دقة تحديد الموقع (${Math.round(accuracyMeters)} م) أقل من المطلوب (الحد الأقصى ${maxGpsAccuracyMeters} م). يرجى إعادة المحاولة في مكان مفتوح.`,
      };
    }
    return { valid: true, distanceMeters: null };
  }

  if (
    latitude === null ||
    latitude === undefined ||
    longitude === null ||
    longitude === undefined ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    return {
      valid: false,
      distanceMeters: null,
      code: 'GPS_MISSING',
      reason: 'يجب السماح بالوصول إلى الموقع الجغرافي (GPS) لتسجيل الحضور بالهاتف',
    };
  }

  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return {
      valid: false,
      distanceMeters: null,
      code: 'GPS_INVALID_COORDS',
      reason: 'إحداثيات الموقع الجغرافي غير صالحة',
    };
  }

  if (
    workplaceLatitude === null ||
    workplaceLongitude === null ||
    !Number.isFinite(workplaceLatitude) ||
    !Number.isFinite(workplaceLongitude)
  ) {
    return {
      valid: false,
      distanceMeters: null,
      code: 'WORKPLACE_LOCATION_NOT_CONFIGURED',
      reason: 'لم يتم تحديد رابط Google Maps أو إحداثيات موقع العمل في إعدادات الموارد البشرية بعد',
    };
  }

  if (
    accuracyMeters !== null &&
    accuracyMeters !== undefined &&
    Number.isFinite(accuracyMeters) &&
    accuracyMeters > maxGpsAccuracyMeters
  ) {
    return {
      valid: false,
      distanceMeters: calculateHaversineDistanceMeters(
        latitude,
        longitude,
        workplaceLatitude,
        workplaceLongitude,
      ),
      code: 'GPS_LOW_ACCURACY',
      reason: `دقة تحديد الموقع (${Math.round(accuracyMeters)} م) أقل من المطلوب (الحد الأقصى ${maxGpsAccuracyMeters} م). يرجى إعادة المحاولة في مكان مفتوح.`,
    };
  }

  const distance = calculateHaversineDistanceMeters(
    latitude,
    longitude,
    workplaceLatitude,
    workplaceLongitude,
  );
  if (distance > allowedRadiusMeters) {
    return {
      valid: false,
      distanceMeters: distance,
      code: 'OUTSIDE_GEOFENCE',
      reason: `أنت خارج نطاق موقع العمل المسموح به (المسافة الحالية ${Math.round(distance)} م، الحد المسموح ${allowedRadiusMeters} م)`,
    };
  }

  return { valid: true, distanceMeters: distance };
}

export function cairoServerDateAndHhmm(now: Date = new Date()): {
  attendanceDate: string;
  serverHhmm: string;
  serverTimestamp: string;
} {
  const attendanceDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const h = parts.find((p) => p.type === 'hour')?.value || '09';
  const m = parts.find((p) => p.type === 'minute')?.value || '00';
  return {
    attendanceDate,
    serverHhmm: `${h}:${m}`,
    serverTimestamp: now.toISOString(),
  };
}

export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.credentials?.create === 'function' &&
    typeof navigator.credentials?.get === 'function'
  );
}

export function getOrCreateBrowserDeviceKey(): string {
  const STORAGE_KEY = 'barada_hr_mobile_device_key_v1';
  if (typeof window === 'undefined') return 'server-device-key';
  try {
    const existing = window.localStorage.getItem(STORAGE_KEY);
    if (existing && existing.length >= 12) return existing;
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const created = `dev-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    window.localStorage.setItem(STORAGE_KEY, created);
    return created;
  } catch {
    return `dev-ephemeral-${Math.random().toString(36).slice(2, 14)}`;
  }
}

export function detectDeviceLabel(): { deviceName: string; devicePlatform: string; userAgent: string } {
  if (typeof navigator === 'undefined') {
    return { deviceName: 'جهاز غير معروف', devicePlatform: 'unknown', userAgent: '' };
  }
  const ua = navigator.userAgent || '';
  let devicePlatform = 'Desktop';
  let deviceName = 'متصفح ويب';
  if (/iPhone/i.test(ua)) {
    devicePlatform = 'iOS';
    deviceName = 'iPhone';
  } else if (/iPad/i.test(ua)) {
    devicePlatform = 'iPadOS';
    deviceName = 'iPad';
  } else if (/Android/i.test(ua)) {
    devicePlatform = 'Android';
    const match = ua.match(/Android\s[\d.]+;\s([^;)]+)/i);
    deviceName = match?.[1]?.trim() || 'هاتف Android';
  } else if (/Windows/i.test(ua)) {
    devicePlatform = 'Windows';
    deviceName = 'جهاز Windows';
  } else if (/Mac OS X/i.test(ua)) {
    devicePlatform = 'macOS';
    deviceName = 'جهاز Mac';
  }
  return { deviceName, devicePlatform, userAgent: ua.slice(0, 240) };
}

export function base64UrlEncode(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(str: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const base64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buf = new ArrayBuffer(raw.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i += 1) view[i] = raw.charCodeAt(i);
  return view;
}

export function generateRandomChallenge(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export function expandDateRangeInclusive(startDate: string, endDate: string, maxDays = 62): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return [];
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return [];
  const out: string[] = [];
  const cursor = new Date(start.getTime());
  while (cursor <= end && out.length < maxDays) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

const stripInvisibleChars = (raw: string): string =>
  raw
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ');

const normalizeDigits = (raw: string): string =>
  stripInvisibleChars(raw)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫]/g, '.')
    .replace(/[،]/g, ',');

const isValidLatLon = (lat: number, lon: number): boolean =>
  Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;

const roundCoord = (val: number): number => Math.round(val * 1000000) / 1000000;

const parseDmsPair = (raw: string): { latitude: number; longitude: number } | null => {
  const rx =
    /(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['′]\s*(\d{1,2}(?:\.\d+)?)\s*["″]?\s*([NS])\s*[,\s;]+\s*(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['′]\s*(\d{1,2}(?:\.\d+)?)\s*["″]?\s*([EW])/i;
  const m = raw.match(rx);
  if (!m) return null;
  let lat = Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600;
  let lon = Number(m[5]) + Number(m[6]) / 60 + Number(m[7]) / 3600;
  if (m[4].toUpperCase() === 'S') lat = -lat;
  if (m[8].toUpperCase() === 'W') lon = -lon;
  if (!isValidLatLon(lat, lon)) return null;
  return { latitude: roundCoord(lat), longitude: roundCoord(lon) };
};

const parseDecimalCardinalPair = (raw: string): { latitude: number; longitude: number } | null => {
  const rx =
    /(-?\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])\s*[,\s;]+\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])/i;
  const m = raw.match(rx);
  if (!m) return null;
  let lat = Math.abs(Number(m[1]));
  let lon = Math.abs(Number(m[3]));
  if (m[2].toUpperCase() === 'S') lat = -lat;
  if (m[4].toUpperCase() === 'W') lon = -lon;
  if (!isValidLatLon(lat, lon)) return null;
  return { latitude: roundCoord(lat), longitude: roundCoord(lon) };
};

/**
 * Extracts validated latitude/longitude from direct coordinate text (e.g. "30.0444, 31.2357"),
 * labeled pairs, DMS/cardinal coordinates, geo: URIs, Google Maps embed snippets, or standard
 * Google Maps URLs (@lat,lon, !3dlat!4dlon, !2dlon!3dlat, ?q=, ?ll=, ?center=, ?destination=,
 * ?daddr=, /place/, /search/, /dir/).
 */
export function parseWorkplaceCoordsInput(raw: string): { latitude: number; longitude: number } | null {
  if (!raw) return null;
  const stripped = stripInvisibleChars(raw).replace(/&amp;/gi, '&');
  let decoded = stripped;
  try {
    decoded = decodeURIComponent(stripped);
  } catch {
    decoded = stripped;
  }
  const cleaned = normalizeDigits(decoded).replace(/\+/g, ' ').trim();
  if (!cleaned) return null;

  const dms = parseDmsPair(cleaned);
  if (dms) return dms;

  const cardinal = parseDecimalCardinalPair(cleaned);
  if (cardinal) return cardinal;

  // Google Maps embed pb format encodes longitude (!2d) before latitude (!3d)
  const embedMatch = cleaned.match(/!2d(-?\d+(?:\.\d+)?)!3d(-?\d+(?:\.\d+)?)/);
  if (embedMatch) {
    const lon = Number(embedMatch[1]);
    const lat = Number(embedMatch[2]);
    if (isValidLatLon(lat, lon)) {
      return { latitude: roundCoord(lat), longitude: roundCoord(lon) };
    }
  }

  const patterns: RegExp[] = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /@(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|query|ll|center|destination|daddr|saddr)=(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/i,
    /\/(?:place|search|dir)\/[^/]*?(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/i,
    /^geo:(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/i,
    /(?:lat(?:itude)?|خط\s*العرض)\s*[:=]?\s*(-?\d+(?:\.\d+)?)[,\s;]+(?:lon(?:g(?:itude)?)?|lng|خط\s*الطول)\s*[:=]?\s*(-?\d+(?:\.\d+)?)/i,
    /^\s*\(?(-?\d+(?:\.\d+)?)[,\s;]+(-?\d+(?:\.\d+)?)\)?\s*$/,
    /(-?\d{1,2}\.\d{3,})\s*[,;\s]\s*(-?\d{1,3}\.\d{3,})/,
  ];

  for (const rx of patterns) {
    const match = cleaned.match(rx);
    if (!match) continue;
    const lat = Number(match[1]);
    const lon = Number(match[2]);
    if (isValidLatLon(lat, lon)) {
      return {
        latitude: roundCoord(lat),
        longitude: roundCoord(lon),
      };
    }
  }
  return null;
}

export function isShortGoogleMapsUrl(raw: string): boolean {
  return /(?:maps\.app\.goo\.gl|goo\.gl\/|g\.co\/(?:kgs|maps)|g\.page|share\.google)/i.test(
    stripInvisibleChars(raw).trim(),
  );
}

const normalizeFullWidthUrlChars = (raw: string): string =>
  stripInvisibleChars(raw)
    .replace(/\uFF1A/g, ':')
    .replace(/\uFF0F/g, '/')
    .replace(/\uFF0E/g, '.')
    .replace(/\uFF1F/g, '?')
    .replace(/\uFF1D/g, '=')
    .replace(/\uFF06/g, '&')
    .replace(/\uFF03/g, '#');

const GOOGLE_TLD_PATTERN = '(?:com|[a-z]{2}|(?:com|co|org|net)\\.[a-z]{2})';
const MAPS_GOOGLE_HOST_RX = new RegExp(`^(?:www\\.|m\\.)?maps\\.google\\.${GOOGLE_TLD_PATTERN}$`);
const GOOGLE_HOST_RX = new RegExp(`^(?:www\\.|m\\.)?google\\.${GOOGLE_TLD_PATTERN}$`);

const BARE_MAPS_URL_RX = new RegExp(
  `(?:^|[^a-zA-Z0-9._\\-/@])((?:www\\.|m\\.)?(?:maps\\.app\\.goo\\.gl|goo\\.gl\\/|g\\.co\\/(?:kgs|maps)|g\\.page|share\\.google|business\\.google\\.com|earth\\.google\\.com|maps\\.google\\.${GOOGLE_TLD_PATTERN}|google\\.${GOOGLE_TLD_PATTERN}\\/(?:maps|local))[^\\s<>"'،؛؟»”’]*)`,
  'gi',
);

const LOCAL_SEARCH_PARAM_KEYS = ['kgmid', 'ludocid', 'lqi', 'rlimm', 'placeid', 'ftid', 'ibp'];

const isLocalGoogleSearchUrl = (parsed: URL): boolean => {
  const sp = parsed.searchParams;
  if (LOCAL_SEARCH_PARAM_KEYS.some((k) => sp.has(k))) return true;
  if (sp.get('tbm') === 'lcl' || sp.get('udm') === '1') return true;
  const hash = parsed.hash.toLowerCase();
  return hash.startsWith('#lrd') || hash.startsWith('#lpg') || hash.startsWith('#lpstate');
};

const cleanExtractedUrl = (token: string): string =>
  token.replace(/&amp;/gi, '&').replace(/[.,;:!?)'"\]»”’،؛؟]+$/g, '');

const validateGoogleMapsUrlCandidate = (candidate: string, depth = 0): string | null => {
  if (!candidate || depth > 1) return null;
  let normalized = cleanExtractedUrl(normalizeFullWidthUrlChars(candidate).trim());
  if (!normalized) return null;
  if (!/^https?:\/\//i.test(normalized)) {
    if (
      /^(?:www\.|m\.)?(?:maps\.app\.goo\.gl|goo\.gl\/|g\.co\/(?:kgs|maps)|g\.page|share\.google|business\.google\.com|earth\.google\.com|maps\.google\.|google\.)/i.test(
        normalized,
      )
    ) {
      normalized = `https://${normalized}`;
    } else {
      return null;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();

  if (GOOGLE_HOST_RX.test(host) && path === '/url') {
    const inner = parsed.searchParams.get('q') || parsed.searchParams.get('url');
    return inner ? validateGoogleMapsUrlCandidate(inner, depth + 1) : null;
  }

  const isAllowed =
    host === 'maps.app.goo.gl' ||
    host === 'www.maps.app.goo.gl' ||
    (host === 'goo.gl' && path.length > 1) ||
    (host === 'g.co' && (path === '/maps' || path.startsWith('/maps/') || path.startsWith('/kgs/'))) ||
    host === 'g.page' ||
    host === 'www.g.page' ||
    host === 'share.google' ||
    host === 'business.google.com' ||
    host === 'earth.google.com' ||
    MAPS_GOOGLE_HOST_RX.test(host) ||
    (GOOGLE_HOST_RX.test(host) && (path === '/maps' || path.startsWith('/maps/'))) ||
    (GOOGLE_HOST_RX.test(host) && (path === '/local' || path.startsWith('/local/'))) ||
    (GOOGLE_HOST_RX.test(host) && path === '/search' && isLocalGoogleSearchUrl(parsed));

  if (!isAllowed) return null;
  const result = parsed.toString();
  return result.length <= 8192 ? result : null;
};

/**
 * Validates and normalizes a pasted Google Maps link (including short links like maps.app.goo.gl,
 * goo.gl, g.co/kgs, g.co/maps, g.page, share.google, business.google.com, earth.google.com,
 * Google Search local/place cards, iframe embed snippets, shared mobile text containing a link,
 * and place URLs without coordinates). Strictly allows only http/https Google location hosts.
 */
export function normalizeGoogleMapsUrl(raw: string): string | null {
  if (!raw) return null;
  const cleaned = normalizeFullWidthUrlChars(raw).trim();
  if (!cleaned || cleaned.length > 8192) return null;

  const candidates: string[] = [];

  // 1. HTML iframe embed snippet (e.g. Google Maps "Embed a map")
  const iframeSrcMatch = cleaned.match(/<iframe[^>]*\bsrc\s*=\s*["']([^"']+)["']/i);
  if (iframeSrcMatch?.[1]) {
    candidates.push(iframeSrcMatch[1]);
  }

  // 2. Explicit http(s) URLs embedded anywhere in shared text
  const explicitUrls = cleaned.match(/https?:\/\/[^\s<>"'،؛؟»”’]+/gi);
  if (explicitUrls) {
    candidates.push(...explicitUrls);
  }

  // 3. Bare Google Maps links without scheme (only outside already-extracted http(s) URLs)
  const withoutExplicitUrls = cleaned.replace(/https?:\/\/[^\s<>"'،؛؟»”’]+/gi, ' ');
  BARE_MAPS_URL_RX.lastIndex = 0;
  let bareMatch: RegExpExecArray | null = BARE_MAPS_URL_RX.exec(withoutExplicitUrls);
  while (bareMatch) {
    candidates.push(bareMatch[1]);
    bareMatch = BARE_MAPS_URL_RX.exec(withoutExplicitUrls);
  }

  // 4. Whole trimmed input as final fallback
  candidates.push(cleaned);

  for (const candidate of candidates) {
    const valid = validateGoogleMapsUrlCandidate(candidate);
    if (valid) return valid;
  }

  return null;
}

export function isValidGoogleMapsUrl(raw: string): boolean {
  return normalizeGoogleMapsUrl(raw) !== null;
}



