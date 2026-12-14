import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePhoneDigits,
  buildContactPhoneIndex,
  analyzeCallRisk,
  parseBulkCallLogs,
  formatCallDuration,
} from './callSafety';
import type { ChildContact } from '../types';

const sampleContacts: ChildContact[] = [
  {
    id: 'c1',
    name: 'Mom',
    phone: '+91 98765-43210',
    relation: 'Parent',
    addedByUid: 'u1',
    createdAtMs: 1,
    updatedAtMs: 1,
  },
];

test('normalizePhoneDigits and buildContactPhoneIndex match formatted international numbers', () => {
  assert.equal(normalizePhoneDigits('+91 98765-43210'), '9876543210');
  assert.equal(normalizePhoneDigits('09876543210'), '9876543210');

  const idx = buildContactPhoneIndex(sampleContacts);
  assert.equal(idx.get('9876543210')?.name, 'Mom');
});

test('analyzeCallRisk differentiates saved contacts, medium unknown calls, and high-risk unknown callers', () => {
  const idx = buildContactPhoneIndex(sampleContacts);
  const noon = new Date(2026, 5, 1, 14, 0, 0).getTime();
  const midnight = new Date(2026, 5, 1, 23, 30, 0).getTime();

  const known = analyzeCallRisk({
    phoneNumber: '9876543210',
    direction: 'incoming',
    durationSec: 400,
    calledAtMs: midnight,
    contactIndex: idx,
  });
  assert.equal(known.isUnknownCaller, false);
  assert.equal(known.riskLevel, 'safe');
  assert.equal(known.resolvedCallerName, 'Mom');

  const mediumUnknown = analyzeCallRisk({
    phoneNumber: '+91 81234 56789',
    direction: 'missed',
    durationSec: 0,
    calledAtMs: noon,
    contactIndex: idx,
    recentUnknownCallsCount: 1,
  });
  assert.equal(mediumUnknown.isUnknownCaller, true);
  assert.equal(mediumUnknown.riskLevel, 'medium');

  const highRiskLateRepeat = analyzeCallRisk({
    phoneNumber: '+91 70000 11111',
    direction: 'incoming',
    durationSec: 240,
    calledAtMs: midnight,
    contactIndex: idx,
    recentUnknownCallsCount: 4,
  });
  assert.equal(highRiskLateRepeat.isUnknownCaller, true);
  assert.equal(highRiskLateRepeat.riskLevel, 'high');
  assert.match(highRiskLateRepeat.riskReason, /Late-night/i);
  assert.match(highRiskLateRepeat.riskReason, /Repeated/i);
  assert.equal(formatCallDuration(240), '4m');
});

test('parseBulkCallLogs parses Android XML, CSV, and JSON call exports', () => {
  const xml = `<calls count="2">
    <call number="+919876543210" duration="95" date="1700000000000" type="1" contact_name="Mom" />
    <call number="+917777788888" duration="0" date="1700000100000" type="3" contact_name="(Unknown)" />
  </calls>`;
  const xmlParsed = parseBulkCallLogs(xml, 'calls-backup.xml');
  assert.equal(xmlParsed.length, 2);
  assert.equal(xmlParsed[0].callerName, 'Mom');
  assert.equal(xmlParsed[1].direction, 'missed');
  assert.equal(xmlParsed[1].callerName, '');

  const csv = `phone,name,direction,duration,timestamp\n+919999900000,Coach,outgoing,180,2026-06-01T10:00:00Z`;
  const csvParsed = parseBulkCallLogs(csv, 'calls.csv');
  assert.equal(csvParsed.length, 1);
  assert.equal(csvParsed[0].direction, 'outgoing');
  assert.equal(csvParsed[0].durationSec, 180);
});
