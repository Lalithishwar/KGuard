import type { AppNotificationEntry, MessageFlagCategory, MessageSeverity } from '../types';
import { analyzeMessageSafety, SEVEN_DAYS_MS } from './messageSafety';

export interface NotificationClassification {
  severity: MessageSeverity;
  flagCategory: MessageFlagCategory;
  flagReason: string;
  expiresAtMs: number;
}

/**
 * Deterministic 60-second bucket fingerprint to prevent duplicate Android
 * NotificationListenerService callbacks from spamming Firestore writes.
 */
export function computeNotificationFingerprint(
  appName: string,
  title: string,
  body: string,
  postedAtMs: number
): string {
  const minuteBucket = Math.floor(postedAtMs / 60000);
  const cleanApp = appName.trim().toLowerCase().slice(0, 40);
  const cleanTitle = title.trim().toLowerCase().slice(0, 60);
  const cleanBody = body.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
  return `${cleanApp}|${cleanTitle}|${cleanBody}|${minuteBucket}`;
}

/**
 * Classifies an incoming Android app notification using the on-device safety scanner.
 * Safe notifications auto-expire in 7 days; flagged alerts remain pinned (expiresAtMs = 0).
 */
export function classifyAppNotification(
  title: string,
  body: string,
  postedAtMs: number = Date.now()
): NotificationClassification {
  const combined = `${title.trim()} ${body.trim()}`.trim();
  const scan = analyzeMessageSafety(combined);
  return {
    severity: scan.severity,
    flagCategory: scan.flagCategory,
    flagReason: scan.flagReason,
    expiresAtMs: scan.severity === 'safe' ? postedAtMs + SEVEN_DAYS_MS : 0,
  };
}

/**
 * Deduplicates notifications by fingerprint and sorts newest-first.
 */
export function deduplicateNotifications(
  entries: AppNotificationEntry[]
): AppNotificationEntry[] {
  const seen = new Set<string>();
  const sorted = [...entries].sort((a, b) => b.postedAtMs - a.postedAtMs);
  const unique: AppNotificationEntry[] = [];

  for (const item of sorted) {
    const fp = computeNotificationFingerprint(item.appName, item.title, item.body, item.postedAtMs);
    if (!seen.has(fp)) {
      seen.add(fp);
      unique.push(item);
    }
  }
  return unique;
}
