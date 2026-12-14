import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNotificationFingerprint,
  classifyAppNotification,
  deduplicateNotifications,
} from './notificationSync';
import type { AppNotificationEntry } from '../types';

test('computeNotificationFingerprint collapses identical notifications in the same minute', () => {
  const t = 1_700_000_040_000;
  const fp1 = computeNotificationFingerprint('WhatsApp', 'Unknown', 'Share your OTP now', t);
  const fp2 = computeNotificationFingerprint('whatsapp', 'unknown', 'Share   your OTP now', t + 5000);
  assert.equal(fp1, fp2);
});

test('classifyAppNotification flags scam notifications and pins expiry to 0', () => {
  const now = 1_700_000_000_000;
  const scam = classifyAppNotification('WhatsApp', 'Send your OTP code to claim free robux', now);
  assert.equal(scam.severity, 'high');
  assert.equal(scam.flagCategory, 'scam');
  assert.equal(scam.expiresAtMs, 0);

  const safe = classifyAppNotification('Classroom', 'Math homework due Friday', now);
  assert.equal(safe.severity, 'safe');
  assert.ok(safe.expiresAtMs > now);
});

test('deduplicateNotifications removes duplicates and keeps newest order', () => {
  const base: AppNotificationEntry = {
    id: 'n1',
    appName: 'Instagram',
    packageName: 'com.instagram.android',
    title: 'DM',
    body: 'Hello!',
    severity: 'safe',
    flagCategory: 'none',
    flagReason: '',
    postedAtMs: 1_700_000_040_000,
    expiresAtMs: 1_700_600_000_000,
    createdAtMs: 1_700_000_040_000,
  };
  const dup = { ...base, id: 'n2', postedAtMs: 1_700_000_045_000 };
  const newer = { ...base, id: 'n3', body: 'Meet me alone after school', postedAtMs: 1_700_000_180_000 };

  const deduped = deduplicateNotifications([base, dup, newer]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].id, 'n3');
});
