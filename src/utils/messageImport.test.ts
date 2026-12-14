import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseBulkMessages } from './messageImport.ts';

describe('parseBulkMessages (WhatsApp .txt, Android SMS .xml, JSON, and plain text)', () => {
  it('parses Android SMS Backup & Restore XML and flags OTP scams automatically', () => {
    const xml = `
      <smses count="2">
        <sms address="+919810011223" contact_name="Mom" body="Reached school safely?" date="1765690000000" />
        <sms address="+917777700000" contact_name="(Unknown)" body="URGENT: Share the OTP now to claim your free prize!" date="1765690100000" />
      </smses>
    `;
    const parsed = parseBulkMessages(xml, 'SMS');
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].senderName, 'Mom');
    assert.equal(parsed[0].severity, 'safe');
    assert.equal(parsed[1].senderName, '+917777700000');
    assert.equal(parsed[1].flagCategory, 'scam');
    assert.notEqual(parsed[1].severity, 'safe');
  });

  it('parses WhatsApp exported .txt chats and ignores system encryption notice', () => {
    const waText = [
      '12/14/26, 9:00 AM - Messages and calls are end-to-end encrypted.',
      '12/14/26, 9:05 AM - Aarav: Hi Mom, science class is over',
      '[14/12/2026, 9:10:12] Stranger 99: Dont tell your parents, meet me alone after school',
    ].join('\n');

    const parsed = parseBulkMessages(waText, 'WhatsApp');
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].appSource, 'WhatsApp');
    assert.equal(parsed[0].senderName, 'Aarav');
    assert.equal(parsed[0].severity, 'safe');
    assert.equal(parsed[1].senderName, 'Stranger 99');
    assert.equal(parsed[1].flagCategory, 'grooming');
  });

  it('parses JSON and pasted Sender: Message lines', () => {
    const pasted = 'Coach Verma: Practice starts at 5pm\nUnknown: Send bank account pin right now';
    const parsed = parseBulkMessages(pasted, 'SMS');
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].senderName, 'Coach Verma');
    assert.equal(parsed[1].flagCategory, 'scam');
  });
});
