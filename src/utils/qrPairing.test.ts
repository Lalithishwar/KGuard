import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPairingQrPayload,
  parsePairingQrPayload,
  sanitizeCodeFieldTyping,
  sanitizePasswordFieldTyping,
} from './qrPairing';

test('buildPairingQrPayload and parsePairingQrPayload round-trip URLs cleanly', () => {
  const url = buildPairingQrPayload('https://kinguard.example.app/', '482 916', 'XLY3-5BJK', 'cloud');
  assert.equal(url, 'https://kinguard.example.app/?role=child&code=482916&pass=XLY35BJK&mode=cloud');

  const parsed = parsePairingQrPayload(url);
  assert.deepEqual(parsed, {
    code: '482916',
    password: 'XLY35BJK',
    mode: 'cloud',
  });
});

test('parsePairingQrPayload supports JSON, Copy-Both text, and hyphenated passwords', () => {
  assert.deepEqual(
    parsePairingQrPayload('{"code":"123456","password":"XLY3-5BJK","mode":"local"}'),
    { code: '123456', password: 'XLY35BJK', mode: 'local' }
  );

  assert.deepEqual(
    parsePairingQrPayload('KinGuard Pairing Code: 482 916 | Password: XLY3-5BJK'),
    { code: '482916', password: 'XLY35BJK' }
  );

  assert.deepEqual(parsePairingQrPayload('482916:XLY3-5BJK'), {
    code: '482916',
    password: 'XLY35BJK',
  });

  assert.equal(parsePairingQrPayload('not a pairing code'), null);
});

test('sanitizePasswordFieldTyping and sanitizeCodeFieldTyping strip hyphens and spaces cleanly', () => {
  assert.equal(sanitizePasswordFieldTyping('xly3-5bjk'), 'XLY35BJK');
  assert.equal(sanitizePasswordFieldTyping('kpmq vxwr'), 'KPMQVXWR');
  assert.equal(sanitizeCodeFieldTyping('482-916'), '482916');
  assert.equal(sanitizeCodeFieldTyping('482 916'), '482916');
});
