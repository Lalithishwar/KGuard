import type { SafeZoneConfig } from '../types';

export const BLUEPRINT_LIMITS = {
  parentLabelMax: 60,
  childLabelMax: 60,
  contactNameMax: 80,
  contactPhoneMax: 32,
  contactRelationMax: 40,
  signalMessageMax: 200,
  safeZoneNameMax: 60,
  safeZoneRadiusMin: 50,
  safeZoneRadiusMax: 10000,
  appNameMax: 60,
  appPackageMax: 120,
  messageSenderMax: 80,
  messageHandleMax: 60,
  messageBodyMax: 500,
  messageReasonMax: 200,
  folderNameMax: 80,
  folderPathMax: 160,
  folderSampleFilesMax: 20,
} as const;

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

function randomInt(max: number): number {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0xffffffff / max) * max;
    let value = 0;
    do {
      globalThis.crypto.getRandomValues(buf);
      value = buf[0];
    } while (value >= limit);
    return value % max;
  }
  return Math.floor(Math.random() * max);
}

/**
 * Generates a cryptographically strong 6-digit numeric pairing code (000000–999999).
 */
export function generatePairingCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += String(randomInt(10));
  }
  return code;
}

/**
 * Generates an unambiguous 8-letter uppercase alphabetic passcode (excluding I/O, no hyphens).
 */
export function generatePairingPassword(): string {
  let pass = '';
  for (let i = 0; i < 8; i++) {
    pass += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  }
  return pass;
}

export function normalizeCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

export function normalizePassword(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 16);
}

export function formatCodeDisplay(code: string): string {
  return normalizeCode(code);
}

export function formatPasswordDisplay(password: string): string {
  return normalizePassword(password);
}

/**
 * Pure TypeScript SHA-256 returning 64-char lowercase hex so derivePairingId
 * is synchronous, deterministic, and works identically in Node unit tests and browsers.
 */
function sha256Hex(input: string): string {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  const encoder = new TextEncoder();
  const bytes = encoder.encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));

  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = view.getUint32(i + t * 4, false);
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(7, w[t - 15]) ^ rotr(18, w[t - 15]) ^ (w[t - 15] >>> 3);
      const s1 = rotr(17, w[t - 2]) ^ rotr(19, w[t - 2]) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let t = 0; t < 64; t++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Derives the zero-trust 32-char hex Firestore document ID from a 6-digit code and password.
 * Both code AND password must match exactly to locate the pairing document.
 */
export function derivePairingId(code: string, password: string): string {
  const cleanCode = normalizeCode(code);
  const cleanPass = normalizePassword(password);
  return sha256Hex(`kinguard:v1:${cleanCode}:${cleanPass}`).slice(0, 32);
}

export interface PairingValidationResult {
  valid: boolean;
  codeError: string | null;
  passwordError: string | null;
  cleanCode: string;
  cleanPassword: string;
}

export function validatePairingInput(code: string, password: string): PairingValidationResult {
  const cleanCode = normalizeCode(code);
  const cleanPassword = normalizePassword(password);

  let codeError: string | null = null;
  let passwordError: string | null = null;

  if (cleanCode.length === 0) {
    codeError = 'Enter the 6-digit pairing code shown on the parent device.';
  } else if (cleanCode.length !== 6) {
    codeError = 'Pairing code must be exactly 6 digits.';
  }

  if (cleanPassword.length === 0) {
    passwordError = 'Enter the auto-generated password shown on the parent device.';
  } else if (cleanPassword.length < 6) {
    passwordError = 'Password must be at least 6 characters.';
  }

  return {
    valid: !codeError && !passwordError,
    codeError,
    passwordError,
    cleanCode,
    cleanPassword,
  };
}

export function sanitizeLabel(raw: string, fallback: string, maxLength: number): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLength);
}

export interface SanitizedContactInput {
  valid: boolean;
  error: string | null;
  name: string;
  phone: string;
  relation: string;
}

export function sanitizeContactInput(name: string, phone: string, relation: string): SanitizedContactInput {
  const cleanName = name.trim().replace(/\s+/g, ' ').slice(0, BLUEPRINT_LIMITS.contactNameMax);
  const cleanPhone = phone.trim().replace(/[^\d+\-\s()]/g, '').slice(0, BLUEPRINT_LIMITS.contactPhoneMax);
  const cleanRelation = sanitizeLabel(relation, 'Family', BLUEPRINT_LIMITS.contactRelationMax);

  if (!cleanName) {
    return { valid: false, error: 'Contact name is required.', name: '', phone: cleanPhone, relation: cleanRelation };
  }
  if (cleanPhone.replace(/\D/g, '').length < 3) {
    return { valid: false, error: 'Enter a valid phone number (at least 3 digits).', name: cleanName, phone: cleanPhone, relation: cleanRelation };
  }
  return { valid: true, error: null, name: cleanName, phone: cleanPhone, relation: cleanRelation };
}

export function sanitizeSignalMessage(raw: string, fallback: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return fallback.slice(0, BLUEPRINT_LIMITS.signalMessageMax);
  return trimmed.slice(0, BLUEPRINT_LIMITS.signalMessageMax);
}

/**
 * Computes great-circle distance in meters between two WGS84 coordinates (Haversine formula).
 */
export function haversineDistanceMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function evaluateSafeZone(
  location: { lat: number; lng: number } | null,
  zone: SafeZoneConfig | null
): { inside: boolean; distanceMeters: number } | null {
  if (!location || !zone) return null;
  const distanceMeters = Math.round(
    haversineDistanceMeters(location, { lat: zone.safeZoneLat, lng: zone.safeZoneLng })
  );
  return {
    inside: distanceMeters <= zone.safeZoneRadiusMeters,
    distanceMeters,
  };
}

export function formatCoordinates(lat: number, lng: number): string {
  const latDir = lat >= 0 ? 'N' : 'S';
  const lngDir = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(5)}° ${latDir}, ${Math.abs(lng).toFixed(5)}° ${lngDir}`;
}

export function formatRelativeTime(timestampMs: number, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(timestampMs).toLocaleDateString();
}
