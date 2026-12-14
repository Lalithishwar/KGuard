import type { TrackedApp } from '../types';
import { derivePairingId } from './pairing';

export const COOLING_OFF_MS = 24 * 60 * 60 * 1000;

export type AppAccessState = 'hidden' | 'app_limit_reached' | 'daily_cap_reached' | 'allowed';

export function normalizeGuardianPin(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

export function validateGuardianPin(raw: string): { valid: boolean; error: string | null; cleanPin: string } {
  const cleanPin = normalizeGuardianPin(raw);
  if (cleanPin.length < 4 || cleanPin.length > 6) {
    return {
      valid: false,
      error: 'Guardian PIN must be 4 to 6 digits.',
      cleanPin,
    };
  }
  return { valid: true, error: null, cleanPin };
}

/**
 * Derives a deterministic 32-char lowercase hex hash for the parent Guardian PIN
 * so raw PINs are never stored in Firestore or localStorage.
 */
export function hashGuardianPin(pin: string, pairingId: string): string {
  const cleanPin = normalizeGuardianPin(pin);
  return derivePairingId(cleanPin.padEnd(6, '0'), `PIN${pairingId.slice(0, 8)}`);
}

export function verifyGuardianPin(pin: string, pairingId: string, expectedHash: string): boolean {
  if (!expectedHash) return false;
  const { valid, cleanPin } = validateGuardianPin(pin);
  if (!valid) return false;
  return hashGuardianPin(cleanPin, pairingId) === expectedHash;
}

export function rankAppsByUsage(apps: TrackedApp[]): TrackedApp[] {
  return [...apps].sort((a, b) => {
    if (b.minutesUsedToday !== a.minutesUsedToday) {
      return b.minutesUsedToday - a.minutesUsedToday;
    }
    return a.name.localeCompare(b.name);
  });
}

export function getTotalScreenMinutes(apps: TrackedApp[]): number {
  return apps.reduce((sum, app) => sum + Math.max(0, app.minutesUsedToday), 0);
}

export function getAppAccessStatus(
  app: TrackedApp,
  totalScreenMinutes: number,
  dailyScreenLimitMinutes: number
): AppAccessState {
  if (app.isHidden) return 'hidden';
  if (app.dailyLimitMinutes > 0 && app.minutesUsedToday >= app.dailyLimitMinutes) {
    return 'app_limit_reached';
  }
  if (dailyScreenLimitMinutes > 0 && totalScreenMinutes >= dailyScreenLimitMinutes) {
    return 'daily_cap_reached';
  }
  return 'allowed';
}

export function formatDurationMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  if (hrs === 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

export function formatCoolingOffRemaining(
  stopRequestAtMs: number,
  nowMs: number = Date.now()
): string | null {
  if (!stopRequestAtMs || stopRequestAtMs <= 0) return null;
  const unlockAt = stopRequestAtMs + COOLING_OFF_MS;
  const remainingMs = unlockAt - nowMs;
  if (remainingMs <= 0) return '24-hour cooling-off completed';
  const hrs = Math.floor(remainingMs / (60 * 60 * 1000));
  const mins = Math.ceil((remainingMs % (60 * 60 * 1000)) / (60 * 1000));
  return `${hrs}h ${mins}m remaining`;
}
