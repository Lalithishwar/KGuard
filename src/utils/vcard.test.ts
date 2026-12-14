import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSafeFolderFromFiles,
  buildSafeFolderPayload,
  getFriendlySyncError,
  parseVCardContacts,
} from './vcard.ts';

describe('parseVCardContacts (Android .vcf phonebook import)', () => {
  it('parses standard Android Contacts vCard 3.0 entries and deduplicates phones', () => {
    const sampleVcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'N:Sharma;Priya;;;',
      'FN:Mom (Priya Sharma)',
      'TEL;TYPE=CELL:+91 98100 11223',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Duplicate Mom',
      'TEL;TYPE=WORK:+919810011223',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:2.1',
      'N:Verma;Coach;;;',
      'TEL;CELL:098111-22334',
      'END:VCARD',
    ].join('\r\n');

    const contacts = parseVCardContacts(sampleVcf);
    assert.equal(contacts.length, 2);
    assert.equal(contacts[0].name, 'Mom (Priya Sharma)');
    assert.equal(contacts[0].phone, '+91 98100 11223');
    assert.equal(contacts[1].name, 'Coach Verma');
    assert.equal(contacts[1].phone, '098111-22334');
  });

  it('handles folded lines, tel: URIs, and skips cards without valid phone numbers', () => {
    const sampleVcf = [
      'BEGIN:VCARD',
      'VERSION:4.0',
      'FN:School Bus ',
      ' Driver Ramesh',
      'TEL;VALUE=uri:tel:+91-98765-43210',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Email Only Person',
      'EMAIL:test@example.com',
      'END:VCARD',
    ].join('\n');

    const contacts = parseVCardContacts(sampleVcf);
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].name, 'School Bus Driver Ramesh');
    assert.equal(contacts[0].phone, '+91-98765-43210');
  });

  it('caps imported contacts safely to maxContacts', () => {
    const cards = Array.from({ length: 15 }, (_, i) =>
      `BEGIN:VCARD\nFN:Person ${i}\nTEL:+91 90000 000${String(i).padStart(2, '0')}\nEND:VCARD`
    ).join('\n');

    const contacts = parseVCardContacts(cards, 5);
    assert.equal(contacts.length, 5);
  });
});

describe('buildSafeFolderFromFiles & buildSafeFolderPayload', () => {
  it('handles NaN / undefined sizes and large file lists safely without crashing', () => {
    const fakeFiles = Array.from({ length: 400 }, (_, i) => ({
      name: `homework_${i}.pdf`,
      size: i % 5 === 0 ? Number.NaN : 1024 * 500,
      webkitRelativePath: `SchoolNotes/homework_${i}.pdf`,
    }));

    const payload = buildSafeFolderFromFiles(fakeFiles, 'Fallback');
    assert.equal(payload.name, 'SchoolNotes');
    assert.equal(payload.androidPath, '/storage/emulated/0/SchoolNotes');
    assert.equal(payload.fileCount, 400);
    assert.equal(Number.isFinite(payload.totalSizeMb), true);
    assert.ok(payload.totalSizeMb > 0);
    assert.equal(payload.sampleFiles.length, 12);
  });

  it('clamps out-of-range numbers and overly long strings for Firestore rules compliance', () => {
    const payload = buildSafeFolderPayload({
      name: 'A'.repeat(200),
      androidPath: '/storage/emulated/0/' + 'B'.repeat(300),
      fileCount: Number.POSITIVE_INFINITY,
      totalSizeMb: Number.NaN,
      sampleFiles: Array.from({ length: 30 }, (_, i) => `file_${i}_${'x'.repeat(200)}`),
    });

    assert.equal(payload.name.length, 80);
    assert.equal(payload.androidPath.length, 160);
    assert.equal(payload.fileCount, 0);
    assert.equal(payload.totalSizeMb, 0);
    assert.equal(payload.sampleFiles.length, 20);
    assert.ok(payload.sampleFiles.every((s) => s.length <= 120));
  });
});

describe('getFriendlySyncError', () => {
  it('converts raw Firestore JSON errors into readable user messages', () => {
    const jsonErr = new Error(
      JSON.stringify({
        error: 'Missing or insufficient permissions.',
        operationType: 'create',
        path: 'pairings/abc/folders/fld_1',
      })
    );
    const msg = getFriendlySyncError(jsonErr);
    assert.ok(msg.toLowerCase().includes('permission'));
    assert.ok(!msg.includes('operationType'));
  });
});
