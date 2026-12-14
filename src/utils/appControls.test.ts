import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCoolingOffRemaining,
  formatDurationMinutes,
  getAppAccessStatus,
  getTotalScreenMinutes,
  hashGuardianPin,
  rankAppsByUsage,
  validateGuardianPin,
  verifyGuardianPin,
} from './appControls';
import type { TrackedApp } from '../types';

test('Guardian PIN validation, hashing, and verification protect supervision settings', () => {
  assert.equal(validateGuardianPin('12').valid, false);
  assert.equal(validateGuardianPin('4829').valid, true);

  const hash = hashGuardianPin('4829', 'abcdef1234567890abcdef1234567890');
  assert.match(hash, /^[a-f0-9]{32}$/);
  assert.equal(verifyGuardianPin('4829', 'abcdef1234567890abcdef1234567890', hash), true);
  assert.equal(verifyGuardianPin('9999', 'abcdef1234567890abcdef1234567890', hash), false);
});

test('rankAppsByUsage sorts most-used apps first and evaluates Family Link limits and hiding', () => {
  const base: Omit<TrackedApp, 'id' | 'name' | 'minutesUsedToday' | 'dailyLimitMinutes' | 'isHidden'> = {
    packageName: 'com.example.app',
    category: 'Video',
    isNewlyInstalled: false,
    installedAtMs: 1000,
    createdAtMs: 1000,
    updatedAtMs: 1000,
  };

  const apps: TrackedApp[] = [
    { ...base, id: 'a1', name: 'Khan Academy', minutesUsedToday: 25, dailyLimitMinutes: 0, isHidden: false },
    { ...base, id: 'a2', name: 'YouTube', minutesUsedToday: 95, dailyLimitMinutes: 90, isHidden: false },
    { ...base, id: 'a3', name: 'Battle Royale', minutesUsedToday: 40, dailyLimitMinutes: 60, isHidden: true },
  ];

  const ranked = rankAppsByUsage(apps);
  assert.deepEqual(
    ranked.map((a) => a.name),
    ['YouTube', 'Battle Royale', 'Khan Academy']
  );

  const total = getTotalScreenMinutes(apps);
  assert.equal(total, 160);
  assert.equal(getAppAccessStatus(apps[2], total, 240), 'hidden');
  assert.equal(getAppAccessStatus(apps[1], total, 240), 'app_limit_reached');
  assert.equal(getAppAccessStatus(apps[0], total, 240), 'allowed');
  assert.equal(getAppAccessStatus(apps[0], total, 120), 'daily_cap_reached');
  assert.equal(formatDurationMinutes(95), '1h 35m');
});

test('formatCoolingOffRemaining displays 24-hour cooling-off countdown cleanly', () => {
  const now = 1_700_000_000_000;
  const fourHoursAgo = now - 4 * 60 * 60 * 1000;
  assert.equal(formatCoolingOffRemaining(0, now), null);
  assert.match(formatCoolingOffRemaining(fourHoursAgo, now) ?? '', /20h/);
});
