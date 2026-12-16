import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const rulesText = fs.readFileSync(rulesPath, 'utf8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));

test('firestore.rules enforces default-deny catch-all and rules_version 2', () => {
  assert.match(rulesText, /rules_version\s*=\s*'2';/);
  assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test('firestore.rules validates all 14 blueprint collections and Master Gate helpers', () => {
  const expectedCollections = [
    'match /pairings/{pairingId}',
    'match /telemetry/{telemetryId}',
    'match /routePoints/{pointId}',
    'match /contacts/{contactId}',
    'match /callLogs/{callId}',
    'match /notifications/{notifId}',
    'match /streams/{streamId}',
    'match /streamMedia/{mediaId}',
    'match /signals/{signalId}',
    'match /apps/{appId}',
    'match /messages/{messageId}',
    'match /folders/{folderId}',
    'match /files/{fileId}',
    'match /chunks/{chunkId}',
  ];
  for (const col of expectedCollections) {
    assert.ok(rulesText.includes(col), `Missing match block: ${col}`);
  }
  assert.ok(rulesText.includes('isValidSharedFileChunk'), 'Missing SharedFileChunk validator');
  assert.ok(rulesText.includes('isValidStreamMediaPacket'), 'Missing StreamMediaPacket validator');
  assert.ok(rulesText.includes('location_request'), 'Missing location_request signal rule');
  assert.ok(rulesText.includes('unknown_caller'), 'Missing unknown_caller signal rule');
  assert.ok(rulesText.includes('stream_request'), 'Missing stream_request signal rule');
  assert.ok(rulesText.includes('calls_sync_request'), 'Missing calls_sync_request signal rule');
  assert.equal(Object.keys(blueprint.firestore).length, 14);
});

test('Dirty Dozen invariants: email_verified, terminal state lock, affectedKeys, request.time, array bounds, and Master Gate permissions', () => {
  assert.match(rulesText, /request\.auth\.token\.email_verified\s*==\s*true/);
  assert.match(rulesText, /existing\(\)\.status\s*!=\s*'revoked'/);
  assert.match(rulesText, /affectedKeys\(\)\.hasOnly\(/);
  assert.match(rulesText, /incoming\(\)\.createdAt\s*==\s*request\.time/);
  assert.match(rulesText, /incoming\(\)\.updatedAt\s*==\s*request\.time/);
  assert.match(rulesText, /allowLocation\s*==\s*true/);
  assert.match(rulesText, /allowContacts\s*==\s*true/);
  assert.match(rulesText, /allowRing\s*==\s*true/);
  assert.match(rulesText, /allowCheckIn\s*==\s*true/);
  assert.match(rulesText, /allowAppUsage\s*==\s*true/);
  assert.match(rulesText, /allowMessages\s*==\s*true/);
  assert.match(rulesText, /allowFolders\s*==\s*true/);
  assert.match(rulesText, /data\.sampleFiles\.size\(\)\s*<=\s*20/);
  assert.match(rulesText, /data\.parentIceCandidates\.size\(\)\s*<=\s*40/);
  assert.match(rulesText, /data\.childIceCandidates\.size\(\)\s*<=\s*40/);
  assert.doesNotMatch(rulesText, /allow list:\s*if\s*isSignedIn\(\)\s*;/);
});
