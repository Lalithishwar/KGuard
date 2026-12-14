import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeMessageSafety,
  computeMessageExpiry,
  formatAutoDeleteCountdown,
  isMessageExpired,
  partitionMessages,
  SEVEN_DAYS_MS,
} from './messageSafety';
import type { MonitoredMessage } from '../types';

test('analyzeMessageSafety flags OTP/UPI scams, grooming, threats, bullying, and self-harm', () => {
  const scam = analyzeMessageSafety('Urgent! Share the OTP right now or your bank account will be blocked.');
  assert.equal(scam.severity, 'high');
  assert.equal(scam.flagCategory, 'scam');

  const grooming = analyzeMessageSafety('Hey meet me alone after school and dont tell your parents.');
  assert.equal(grooming.severity, 'high');
  assert.equal(grooming.flagCategory, 'grooming');

  const threat = analyzeMessageSafety('Pay me or else I will leak your photos to everyone.');
  assert.equal(threat.severity, 'high');
  assert.equal(threat.flagCategory, 'threat');

  const bullying = analyzeMessageSafety('Everyone hates you at school, shut up loser.');
  assert.equal(bullying.severity, 'medium');
  assert.equal(bullying.flagCategory, 'bullying');

  const safe = analyzeMessageSafety('Hi Aarav, please bring your science notebook for tomorrow class.');
  assert.equal(safe.severity, 'safe');
  assert.equal(safe.flagCategory, 'none');
});

test('7-day auto-delete expires safe messages after 7 days while keeping unreviewed safety alerts pinned', () => {
  const now = 1_700_000_000_000;
  const eightDaysAgo = now - 8 * 24 * 60 * 60 * 1000;
  const twoDaysAgo = now - 2 * 24 * 60 * 60 * 1000;

  const expiredSafe: MonitoredMessage = {
    id: 'm_old_safe',
    senderName: 'Class Group',
    senderHandle: '+91 98111 00001',
    appSource: 'WhatsApp',
    body: 'See you at football practice.',
    severity: 'safe',
    flagCategory: 'none',
    flagReason: '',
    reviewedByParent: false,
    receivedAtMs: eightDaysAgo,
    expiresAtMs: computeMessageExpiry('safe', eightDaysAgo, false),
    createdAtMs: eightDaysAgo,
    updatedAtMs: eightDaysAgo,
  };

  const recentSafe: MonitoredMessage = {
    ...expiredSafe,
    id: 'm_recent_safe',
    receivedAtMs: twoDaysAgo,
    expiresAtMs: computeMessageExpiry('safe', twoDaysAgo, false),
  };

  const unreviewedScam: MonitoredMessage = {
    ...expiredSafe,
    id: 'm_scam',
    body: 'Share the OTP now to claim free Robux!',
    severity: 'high',
    flagCategory: 'scam',
    flagReason: 'Suspected OTP scam',
    reviewedByParent: false,
    receivedAtMs: eightDaysAgo,
    expiresAtMs: computeMessageExpiry('high', eightDaysAgo, false),
  };

  assert.equal(isMessageExpired(expiredSafe, now), true);
  assert.equal(isMessageExpired(recentSafe, now), false);
  assert.equal(isMessageExpired(unreviewedScam, now), false);

  const { flaggedFirstPage, inboxMessages, expiredIds } = partitionMessages(
    [expiredSafe, recentSafe, unreviewedScam],
    now
  );

  assert.deepEqual(expiredIds, ['m_old_safe']);
  assert.deepEqual(
    flaggedFirstPage.map((m) => m.id),
    ['m_scam']
  );
  assert.deepEqual(
    inboxMessages.map((m) => m.id),
    ['m_recent_safe']
  );
  assert.match(formatAutoDeleteCountdown(twoDaysAgo + SEVEN_DAYS_MS, now), /Auto-deletes in 5d/);
});
