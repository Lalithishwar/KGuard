import type { SyncMode } from '../types';
import { normalizeCode, normalizePassword } from './pairing';

export interface ParsedQrPairing {
  code: string;
  password: string;
  mode?: SyncMode;
}

/**
 * Builds a scannable URL payload encoded into the Parent's pairing QR code.
 * Scanning with either the built-in KinGuard scanner OR Android's native camera
 * opens Child Mode with the 6-digit code & password pre-filled.
 */
export function buildPairingQrPayload(
  origin: string,
  code: string,
  password: string,
  mode: SyncMode
): string {
  const cleanCode = normalizeCode(code);
  const cleanPass = normalizePassword(password);
  const base = origin.replace(/\/+$/, '');
  const params = new URLSearchParams({
    role: 'child',
    code: cleanCode,
    pass: cleanPass,
    mode,
  });
  return `${base}/?${params.toString()}`;
}

/**
 * Parses a QR scan result, pairing URL, JSON string, or "Copy Both" text
 * into a normalized 6-digit code, password, and optional sync mode.
 */
export function parsePairingQrPayload(raw: string): ParsedQrPairing | null {
  const text = raw.trim();
  if (!text) return null;

  // 1. Try URL query parameters (?role=child&code=...&pass=...&mode=...)
  if (/^https?:\/\//i.test(text) || text.includes('code=') || text.includes('pass=')) {
    try {
      const url = /^https?:\/\//i.test(text)
        ? new URL(text)
        : new URL(text.startsWith('?') ? `https://kinguard.local/${text}` : `https://kinguard.local/?${text}`);
      const rawCode = url.searchParams.get('code') ?? url.searchParams.get('pairCode') ?? '';
      const rawPass = url.searchParams.get('pass') ?? url.searchParams.get('password') ?? url.searchParams.get('pairPass') ?? '';
      const rawMode = url.searchParams.get('mode');
      const code = normalizeCode(rawCode);
      const password = normalizePassword(rawPass);
      if (code.length === 6 && password.length >= 6) {
        return {
          code,
          password,
          mode: rawMode === 'cloud' || rawMode === 'local' ? rawMode : undefined,
        };
      }
    } catch {
      // Fall through to other formats
    }
  }

  // 2. Try JSON payload ({"code":"482916","password":"XLY35BJK","mode":"cloud"})
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const code = normalizeCode(String(parsed.code ?? ''));
      const password = normalizePassword(String(parsed.password ?? parsed.pass ?? ''));
      const rawMode = parsed.mode;
      if (code.length === 6 && password.length >= 6) {
        return {
          code,
          password,
          mode: rawMode === 'cloud' || rawMode === 'local' ? rawMode : undefined,
        };
      }
    } catch {
      // Fall through
    }
  }

  // 3. Try "KinGuard Pairing Code: 482916 | Password: XLY3-5BJK"
  const labeledMatch = text.match(/code[:\s#-]*([0-9\s-]{6,9}).*?pass(?:word)?[:\s#-]*([a-zA-Z0-9\s-]{6,18})/i);
  if (labeledMatch) {
    const code = normalizeCode(labeledMatch[1]);
    const password = normalizePassword(labeledMatch[2]);
    if (code.length === 6 && password.length >= 6) {
      return { code, password };
    }
  }

  // 4. Try compact "482916:XLY3-5BJK" or "482916 XLY35BJK"
  const pairMatch = text.match(/^([0-9]{3}[\s-]?[0-9]{3})[\s:|,/]+([a-zA-Z0-9-]{6,16})$/);
  if (pairMatch) {
    const code = normalizeCode(pairMatch[1]);
    const password = normalizePassword(pairMatch[2]);
    if (code.length === 6 && password.length >= 6) {
      return { code, password };
    }
  }

  return null;
}

/**
 * Sanitizes user typing in the child passcode box — uppercase letters/digits only, no hyphens or spaces.
 */
export function sanitizePasswordFieldTyping(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 16);
}

/**
 * Sanitizes user typing in the child 6-digit code box — digits only, no hyphens or spaces.
 */
export function sanitizeCodeFieldTyping(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}
