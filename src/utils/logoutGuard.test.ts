import test from 'node:test';
import assert from 'node:assert/strict';
import { hashGuardianPin } from './appControls';
import { resolveLogoutRequirement, verifyLogoutGuardianPin } from './logoutGuard';

test('resolveLogoutRequirement requires Guardian PIN when active session has tamperLockEnabled', () => {
  const pairingId = 'abcdef1234567890abcdef1234567890';
  const expectedPinHash = hashGuardianPin('4829', pairingId);
  const req = resolveLogoutRequirement(
    { id: pairingId, tamperLockEnabled: true, guardianPinHash: expectedPinHash },
    null
  );
  assert.equal(req.mode, 'pin');
  if (req.mode === 'pin') {
    assert.equal(verifyLogoutGuardianPin('4829', req), true);
    assert.equal(verifyLogoutGuardianPin('0000', req), false);
  }
});

test('resolveLogoutRequirement falls back to persisted PIN guard even before session hydrates', () => {
  const pairingId = 'abcdef1234567890abcdef1234567890';
  const expectedPinHash = hashGuardianPin('1357', pairingId);
  const req = resolveLogoutRequirement(null, {
    pairingId,
    guardianPinHash: expectedPinHash,
  });
  assert.equal(req.mode, 'pin');
  if (req.mode === 'pin') {
    assert.equal(verifyLogoutGuardianPin('1357', req), true);
    assert.equal(verifyLogoutGuardianPin('9999', req), false);
  }
});

test('resolveLogoutRequirement requires double confirmation when no PIN is configured', () => {
  const req = resolveLogoutRequirement(
    { id: 'abc', tamperLockEnabled: false, guardianPinHash: '' },
    null
  );
  assert.deepEqual(req, { mode: 'double_confirm' });
});
