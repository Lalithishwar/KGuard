import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getChildAvatarColor,
  getChildInitials,
  mergeParentChildSessions,
  resolveNextActiveChildId,
  type SavedChildSummary,
} from './multiChild';
import type { PairingSession } from '../types';

function makeSession(overrides: Partial<PairingSession>): PairingSession {
  return {
    id: 'pair-1',
    parentUid: 'parent-1',
    parentLabel: "Mom's Phone",
    childUid: 'child-1',
    childLabel: "Aarav's Android",
    codeHint: '16',
    status: 'paired',
    allowLocation: true,
    allowContacts: true,
    allowRing: true,
    allowCheckIn: true,
    allowAppUsage: true,
    allowMessages: true,
    allowFolders: true,
    tamperLockEnabled: true,
    guardianPinHash: '',
    dailyScreenLimitMinutes: 120,
    bedtimeStart: '21:30',
    bedtimeEnd: '06:30',
    stopRequestAtMs: 0,
    batteryLevel: 85,
    createdAtMs: 1000,
    updatedAtMs: 2000,
    ...overrides,
  };
}

test('getChildInitials and getChildAvatarColor build crisp Google-account style avatars', () => {
  assert.equal(getChildInitials("Aarav's Android"), 'AA');
  assert.equal(getChildInitials("Diya's Phone"), 'DP');
  assert.equal(getChildInitials('Rohan'), 'RO');
  assert.equal(getChildInitials('', 1), 'C2');
  assert.notEqual(getChildAvatarColor(0), getChildAvatarColor(1));
  assert.equal(getChildAvatarColor(0), getChildAvatarColor(6));
});

test('mergeParentChildSessions keeps stable Child 1 -> Child 2 order and strips revoked sessions', () => {
  const cached: SavedChildSummary[] = [
    {
      id: 'pair-1',
      childLabel: "Aarav's Android",
      parentLabel: "Mom's Phone",
      codeHint: '16',
      batteryLevel: 80,
      tamperLockEnabled: true,
      createdAtMs: 1000,
      updatedAtMs: 1500,
      mode: 'cloud',
    },
    {
      id: 'pair-old-local',
      childLabel: 'Local Demo',
      parentLabel: 'Mom',
      codeHint: '99',
      batteryLevel: 50,
      tamperLockEnabled: false,
      createdAtMs: 500,
      updatedAtMs: 600,
      mode: 'local',
    },
  ];

  const live: PairingSession[] = [
    makeSession({ id: 'pair-2', childLabel: "Diya's Phone", createdAtMs: 2000, batteryLevel: 64 }),
    makeSession({ id: 'pair-1', childLabel: "Aarav's Android", createdAtMs: 1000, batteryLevel: 92 }),
    makeSession({ id: 'pair-waiting', status: 'waiting', childLabel: '', createdAtMs: 3000 }),
  ];

  const merged = mergeParentChildSessions(live, cached, 'cloud');
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'pair-1');
  assert.equal(merged[0].batteryLevel, 92);
  assert.equal(merged[1].id, 'pair-2');
  assert.equal(merged[1].childLabel, "Diya's Phone");

  // Revoking Child 2 keeps Child 1 completely intact
  const afterRevoke = mergeParentChildSessions(
    [
      makeSession({ id: 'pair-1', createdAtMs: 1000 }),
      makeSession({ id: 'pair-2', status: 'revoked', createdAtMs: 2000 }),
    ],
    merged,
    'cloud'
  );
  assert.equal(afterRevoke.length, 1);
  assert.equal(afterRevoke[0].id, 'pair-1');
});

test('resolveNextActiveChildId preserves active child on switch and falls back cleanly on revoke', () => {
  const children: SavedChildSummary[] = [
    {
      id: 'c1',
      childLabel: 'Child 1',
      parentLabel: 'Mom',
      codeHint: '11',
      batteryLevel: 80,
      tamperLockEnabled: true,
      createdAtMs: 1000,
      updatedAtMs: 1000,
      mode: 'cloud',
    },
    {
      id: 'c2',
      childLabel: 'Child 2',
      parentLabel: 'Mom',
      codeHint: '22',
      batteryLevel: 70,
      tamperLockEnabled: false,
      createdAtMs: 2000,
      updatedAtMs: 2000,
      mode: 'cloud',
    },
  ];

  assert.equal(resolveNextActiveChildId(children, 'c2'), 'c2');
  assert.equal(resolveNextActiveChildId(children, 'c2', 'c2'), 'c1');
  assert.equal(resolveNextActiveChildId(children, 'c1', 'c2'), 'c1');
  assert.equal(resolveNextActiveChildId([children[0]], 'c1', 'c1'), null);
});
