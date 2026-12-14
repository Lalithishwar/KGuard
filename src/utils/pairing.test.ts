import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generatePairingCode,
  generatePairingPassword,
  derivePairingId,
  validatePairingInput,
  sanitizeContactInput,
  haversineDistanceMeters,
  evaluateSafeZone,
  formatCodeDisplay,
  formatPasswordDisplay,
} from './pairing';

test('generatePairingCode produces valid 6-digit numeric strings', () => {
  for (let i = 0; i < 20; i++) {
    const code = generatePairingCode();
    assert.match(code, /^[0-9]{6}$/);
  }
});

test('generatePairingPassword produces 8-letter unambiguous uppercase alphabetic passcodes without hyphens', () => {
  for (let i = 0; i < 20; i++) {
    const pass = generatePairingPassword();
    assert.match(pass, /^[A-Z]{8}$/);
    assert.doesNotMatch(pass, /[01IO-]/);
  }
});

test('derivePairingId is deterministic, normalizes hyphens/spaces/case, and isolates wrong passwords', () => {
  const id1 = derivePairingId('482916', 'K7P9M2Q4');
  const id2 = derivePairingId('482 916', 'k7p9-m2q4');
  const idWrong = derivePairingId('482916', 'K7P9M2Q5');

  assert.match(id1, /^[a-f0-9]{32}$/);
  assert.equal(id1, id2);
  assert.notEqual(id1, idWrong);
});

test('validatePairingInput rejects empty and malformed inputs with clear errors', () => {
  const empty = validatePairingInput('', '');
  assert.equal(empty.valid, false);
  assert.ok(empty.codeError);
  assert.ok(empty.passwordError);

  const shortCode = validatePairingInput('12345', 'K7P9M2Q4');
  assert.equal(shortCode.valid, false);
  assert.ok(shortCode.codeError);
  assert.equal(shortCode.passwordError, null);

  const valid = validatePairingInput('584 291', 'k7p9-m2q4');
  assert.equal(valid.valid, true);
  assert.equal(valid.cleanCode, '584291');
  assert.equal(valid.cleanPassword, 'K7P9M2Q4');
});

test('sanitizeContactInput enforces required fields and length caps', () => {
  assert.equal(sanitizeContactInput('', '9876543210', 'Family').valid, false);
  assert.equal(sanitizeContactInput('Mom', '12', 'Family').valid, false);

  const ok = sanitizeContactInput('  Mom (Home)  ', '+91 98765-43210', 'Family');
  assert.equal(ok.valid, true);
  assert.equal(ok.name, 'Mom (Home)');
  assert.equal(ok.phone, '+91 98765-43210');
});

test('haversineDistanceMeters and evaluateSafeZone compute geofence accurately', () => {
  const home = { lat: 28.6139, lng: 77.209 };
  const nearby = { lat: 28.6145, lng: 77.209 }; // ~67 meters north
  const far = { lat: 28.63, lng: 77.22 }; // ~2 km away

  const nearDist = haversineDistanceMeters(home, nearby);
  assert.ok(nearDist > 50 && nearDist < 90);

  const zone = {
    safeZoneName: 'Home',
    safeZoneLat: home.lat,
    safeZoneLng: home.lng,
    safeZoneRadiusMeters: 250,
  };

  assert.equal(evaluateSafeZone(nearby, zone)?.inside, true);
  assert.equal(evaluateSafeZone(far, zone)?.inside, false);
});

test('formatting helpers format code and password cleanly without hyphens or spaces', () => {
  assert.equal(formatCodeDisplay('482916'), '482916');
  assert.equal(formatPasswordDisplay('KPMQVXWR'), 'KPMQVXWR');
  assert.equal(formatPasswordDisplay('kpmq-vxwr'), 'KPMQVXWR');
});
