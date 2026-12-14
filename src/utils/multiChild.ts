import type { PairingSession, SyncMode } from '../types';

export interface SavedChildSummary {
  id: string;
  childLabel: string;
  parentLabel: string;
  codeHint: string;
  batteryLevel: number;
  tamperLockEnabled: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  mode: SyncMode;
}

const AVATAR_PALETTE = [
  'bg-[#0D6E6E] text-white',
  'bg-[#4338CA] text-white',
  'bg-[#047857] text-white',
  'bg-[#B45309] text-white',
  'bg-[#BE123C] text-white',
  'bg-[#334155] text-white',
] as const;

export function getChildAvatarColor(index: number): string {
  const safeIndex = Math.abs(Math.floor(index)) % AVATAR_PALETTE.length;
  return AVATAR_PALETTE[safeIndex];
}

export function getChildInitials(label: string, fallbackIndex: number = 0): string {
  const cleaned = label.trim().replace(/['’]s\b/gi, '').replace(/[^a-zA-Z0-9\s]/g, ' ');
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return `C${fallbackIndex + 1}`;
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function toSavedChildSummary(session: PairingSession, mode: SyncMode): SavedChildSummary {
  return {
    id: session.id,
    childLabel: session.childLabel || 'Child Device',
    parentLabel: session.parentLabel || 'Parent',
    codeHint: session.codeHint || '00',
    batteryLevel: typeof session.batteryLevel === 'number' ? session.batteryLevel : -1,
    tamperLockEnabled: Boolean(session.tamperLockEnabled),
    createdAtMs: session.createdAtMs || Date.now(),
    updatedAtMs: session.updatedAtMs || Date.now(),
    mode,
  };
}

/**
 * Merges live Firestore/local paired child sessions with cached summaries so switching
 * between Child 1, Child 2, etc. keeps a stable order (Child 1 first, Child 2 second)
 * and never forgets paired children during brief reconnects.
 */
export function mergeParentChildSessions(
  liveSessions: PairingSession[],
  cachedSummaries: SavedChildSummary[],
  mode: SyncMode,
  revokedIds: ReadonlySet<string> = new Set()
): SavedChildSummary[] {
  const byId = new Map<string, SavedChildSummary>();

  for (const cached of cachedSummaries) {
    if (cached.mode === mode && !revokedIds.has(cached.id)) {
      byId.set(cached.id, cached);
    }
  }

  for (const live of liveSessions) {
    if (live.status === 'revoked' || revokedIds.has(live.id)) {
      byId.delete(live.id);
      continue;
    }
    if (live.status === 'paired') {
      byId.set(live.id, toSavedChildSummary(live, mode));
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.createdAtMs !== b.createdAtMs) return a.createdAtMs - b.createdAtMs;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Picks which child session should stay active when one child is removed/revoked
 * or when initializing the parent dashboard. Never drops other paired children.
 */
export function resolveNextActiveChildId(
  children: SavedChildSummary[],
  currentActiveId: string | null,
  removedId?: string
): string | null {
  const remaining = removedId
    ? children.filter((c) => c.id !== removedId)
    : children;

  if (remaining.length === 0) return null;
  if (currentActiveId && currentActiveId !== removedId && remaining.some((c) => c.id === currentActiveId)) {
    return currentActiveId;
  }
  return remaining[0].id;
}
