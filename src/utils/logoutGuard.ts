import type { PairingSession } from '../types';
import { verifyGuardianPin } from './appControls';

const LOGOUT_PIN_GUARD_KEY = 'kinguard_logout_pin_guard_v1';

export interface PersistedLogoutPinGuard {
  pairingId: string;
  guardianPinHash: string;
}

export type LogoutRequirement =
  | {
      mode: 'pin';
      pairingId: string;
      expectedPinHash: string;
    }
  | {
      mode: 'double_confirm';
    };

export function saveLogoutPinGuard(
  pairingId: string,
  tamperLockEnabled: boolean,
  guardianPinHash: string
): void {
  if (typeof window === 'undefined') return;
  try {
    if (tamperLockEnabled && guardianPinHash && pairingId) {
      const payload: PersistedLogoutPinGuard = {
        pairingId,
        guardianPinHash,
      };
      window.localStorage.setItem(LOGOUT_PIN_GUARD_KEY, JSON.stringify(payload));
    } else if (!tamperLockEnabled) {
      window.localStorage.removeItem(LOGOUT_PIN_GUARD_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function readLogoutPinGuard(): PersistedLogoutPinGuard | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LOGOUT_PIN_GUARD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedLogoutPinGuard>;
    if (
      typeof parsed.pairingId === 'string' &&
      parsed.pairingId.length > 0 &&
      typeof parsed.guardianPinHash === 'string' &&
      parsed.guardianPinHash.length > 0
    ) {
      return {
        pairingId: parsed.pairingId,
        guardianPinHash: parsed.guardianPinHash,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearLogoutPinGuard(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LOGOUT_PIN_GUARD_KEY);
  } catch {
    // ignore
  }
}

export function resolveLogoutRequirement(
  session: Pick<PairingSession, 'id' | 'tamperLockEnabled' | 'guardianPinHash'> | null,
  persistedGuard: PersistedLogoutPinGuard | null
): LogoutRequirement {
  if (session?.tamperLockEnabled && session.guardianPinHash) {
    return {
      mode: 'pin',
      pairingId: session.id,
      expectedPinHash: session.guardianPinHash,
    };
  }
  if (persistedGuard && persistedGuard.pairingId && persistedGuard.guardianPinHash) {
    return {
      mode: 'pin',
      pairingId: persistedGuard.pairingId,
      expectedPinHash: persistedGuard.guardianPinHash,
    };
  }
  return { mode: 'double_confirm' };
}

export function verifyLogoutGuardianPin(
  pin: string,
  requirement: Extract<LogoutRequirement, { mode: 'pin' }>
): boolean {
  return verifyGuardianPin(pin, requirement.pairingId, requirement.expectedPinHash);
}
