import type { MessageFlagCategory, MessageSeverity, MessageSource } from '../types';
import { analyzeMessageSafety } from './messageSafety';

export interface ParsedBulkMessage {
  id: string;
  senderName: string;
  senderHandle: string;
  appSource: MessageSource;
  body: string;
  severity: MessageSeverity;
  flagCategory: MessageFlagCategory;
  flagReason: string;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#10;/g, ' ')
    .replace(/&#13;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractXmlAttr(tag: string, attrName: string): string {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i');
  const m = tag.match(re);
  return m ? decodeXmlEntities(m[1]) : '';
}

function buildEntry(
  index: number,
  senderName: string,
  senderHandle: string,
  appSource: MessageSource,
  body: string
): ParsedBulkMessage | null {
  const cleanBody = body.replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!cleanBody) return null;
  // Ignore WhatsApp system encryption notices
  if (/messages and calls are end-to-end encrypted/i.test(cleanBody)) return null;

  const cleanSender = (senderName || senderHandle || 'Unknown Contact').trim().slice(0, 80);
  const cleanHandle = (senderHandle || cleanSender || 'Unknown').trim().slice(0, 60);
  const scan = analyzeMessageSafety(cleanBody);

  return {
    id: `imp_msg_${index}`,
    senderName: cleanSender,
    senderHandle: cleanHandle,
    appSource,
    body: cleanBody,
    severity: scan.severity,
    flagCategory: scan.flagCategory,
    flagReason: scan.flagReason,
  };
}

/**
 * Parses bulk messages from:
 * 1) Android "SMS Backup & Restore" XML files (<sms address="..." contact_name="..." body="..." />)
 * 2) WhatsApp exported chat .txt files (12/14/26, 10:32 AM - Sender: Message)
 * 3) JSON arrays ([{ senderName/sender, body/text, appSource }])
 * 4) Plain text / pasted lines ("Sender: message" or raw lines)
 */
export function parseBulkMessages(
  rawText: string,
  defaultSource: MessageSource = 'SMS',
  maxMessages = 250
): ParsedBulkMessage[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const results: ParsedBulkMessage[] = [];

  // 1. JSON array format
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.messages)
        ? parsed.messages
        : [];
      for (let i = 0; i < arr.length && results.length < maxMessages; i++) {
        const item = arr[i] as Record<string, unknown>;
        const body = String(item.body ?? item.text ?? item.message ?? '').trim();
        const sender = String(item.senderName ?? item.sender ?? item.from ?? 'Unknown Contact').trim();
        const handle = String(item.senderHandle ?? item.phone ?? item.address ?? sender).trim();
        const srcRaw = String(item.appSource ?? item.source ?? defaultSource);
        const appSource: MessageSource =
          srcRaw === 'SMS' ||
          srcRaw === 'WhatsApp' ||
          srcRaw === 'Instagram' ||
          srcRaw === 'Telegram' ||
          srcRaw === 'Discord' ||
          srcRaw === 'Other'
            ? srcRaw
            : defaultSource;
        const entry = buildEntry(results.length, sender, handle, appSource, body);
        if (entry) results.push(entry);
      }
      if (results.length > 0) return results;
    } catch {
      // Fall through to XML/text parsers
    }
  }

  // 2. Android SMS Backup & Restore XML (<sms ... />)
  if (trimmed.includes('<sms ')) {
    const smsMatches = trimmed.match(/<sms\s+[^>]+>/gi) ?? [];
    for (let i = 0; i < smsMatches.length && results.length < maxMessages; i++) {
      const tag = smsMatches[i];
      const body = extractXmlAttr(tag, 'body');
      const address = extractXmlAttr(tag, 'address');
      const contactName = extractXmlAttr(tag, 'contact_name');
      const sender = contactName && contactName !== '(Unknown)' ? contactName : address || 'SMS Sender';
      const entry = buildEntry(results.length, sender, address || sender, 'SMS', body);
      if (entry) results.push(entry);
    }
    if (results.length > 0) return results;
  }

  // 3. WhatsApp chat export (.txt) & plain "Sender: Message" lines
  const lines = trimmed.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  // Matches: "12/14/26, 10:32 AM - Sender: body" or "[14/12/2026, 10:32:15] Sender: body"
  const waLineRegex =
    /^(?:\[?\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[APMapm]{2})?\]?\s*(?:-|\u2013)?\s*)([^:]{1,60}):\s+(.+)$/;
  const simpleSenderRegex = /^([^:]{2,50}):\s+(.+)$/;

  for (let i = 0; i < lines.length && results.length < maxMessages; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const waMatch = line.match(waLineRegex);
    if (waMatch) {
      const sender = waMatch[1].trim();
      const body = waMatch[2].trim();
      const entry = buildEntry(results.length, sender, sender, 'WhatsApp', body);
      if (entry) results.push(entry);
      continue;
    }

    const simpleMatch = line.match(simpleSenderRegex);
    if (simpleMatch) {
      const sender = simpleMatch[1].trim();
      const body = simpleMatch[2].trim();
      const entry = buildEntry(results.length, sender, sender, defaultSource, body);
      if (entry) results.push(entry);
      continue;
    }

    const fallbackEntry = buildEntry(results.length, 'Imported Message', 'Imported', defaultSource, line);
    if (fallbackEntry) results.push(fallbackEntry);
  }

  return results;
}
