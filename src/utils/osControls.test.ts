import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseClockMinutes,
  evaluateDowntimeStatus,
  formatLockCountdown,
  evaluateNativeEnforcementState,
} from './osControls';

test('parseClockMinutes parses 24h HH:MM strings safely', () => {
  assert.equal(parseClockMinutes('21:30'), 21 * 60 + 30);
  assert.equal(parseClockMinutes('07:00'), 420);
  assert.equal(parseClockMinutes('25:99'), null);
});

test('evaluateDowntimeStatus detects instant lock and overnight bedtime schedule', () => {
  const midday = new Date(2026, 5, 1, 14, 0, 0).getTime();
  const lateNight = new Date(2026, 5, 1, 22, 30, 0).getTime();
  const earlyMorning = new Date(2026, 5, 2, 5, 15, 0).getTime();

  // Instant lock takes precedence
  const instant = evaluateDowntimeStatus(
    { bedtimeStart: '21:30', bedtimeEnd: '07:00', instantLockUntilMs: midday + 30 * 60_000 },
    midday
  );
  assert.equal(instant.isLocked, true);
  assert.equal(instant.reason, 'instant_lock');
  assert.equal(formatLockCountdown(instant.remainingMs), '30m 00s');

  // Unlocked at midday
  const unlocked = evaluateDowntimeStatus(
    { bedtimeStart: '21:30', bedtimeEnd: '07:00', instantLockUntilMs: 0 },
    midday
  );
  assert.equal(unlocked.isLocked, false);

  // Locked at 22:30 (overnight start)
  const nightLock = evaluateDowntimeStatus(
    { bedtimeStart: '21:30', bedtimeEnd: '07:00', instantLockUntilMs: 0 },
    lateNight
  );
  assert.equal(nightLock.isLocked, true);
  assert.equal(nightLock.reason, 'bedtime');

  // Still locked at 05:15 next morning
  const morningLock = evaluateDowntimeStatus(
    { bedtimeStart: '21:30', bedtimeEnd: '07:00', instantLockUntilMs: 0 },
    earlyMorning
  );
  assert.equal(morningLock.isLocked, true);
  assert.equal(morningLock.reason, 'bedtime');
});

test('evaluateNativeEnforcementState reports honest APK vs PWA capability status', () => {
  const webState = evaluateNativeEnforcementState(false, true);
  assert.equal(webState.every((item) => item.status === 'apk_required'), true);

  const apkState = evaluateNativeEnforcementState(true, true);
  assert.equal(apkState.every((item) => item.status === 'active'), true);
});
