import type { CallDirection, CallRiskLevel, ChildContact } from '../types';

export interface CallRiskInput {
  phoneNumber: string;
  callerName?: string;
  direction: CallDirection;
  durationSec: number;
  calledAtMs: number;
  contactIndex: Map<string, ChildContact>;
  recentUnknownCallsCount?: number;
}

export interface CallRiskAssessment {
  resolvedCallerName: string;
  isUnknownCaller: boolean;
  riskLevel: CallRiskLevel;
  riskReason: string;
}

export interface ParsedCallRecord {
  phoneNumber: string;
  callerName: string;
  direction: CallDirection;
  durationSec: number;
  calledAtMs: number;
}

/**
 * Normalizes a phone number into its comparable digit tail (last 10 digits)
 * so "+91 98765-43210", "09876543210", and "9876543210" resolve to the same key.
 */
export function normalizePhoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length > 10) {
    return digits.slice(-10);
  }
  return digits;
}

/**
 * Builds an O(1) lookup index mapping normalized phone digits to saved child contacts.
 */
export function buildContactPhoneIndex(contacts: ChildContact[]): Map<string, ChildContact> {
  const index = new Map<string, ChildContact>();
  for (const contact of contacts) {
    const key = normalizePhoneDigits(contact.phone);
    if (key.length >= 4 && !index.has(key)) {
      index.set(key, contact);
    }
  }
  return index;
}

function isLateNightHour(timestampMs: number): boolean {
  const hour = new Date(timestampMs).getHours();
  return hour >= 22 || hour < 6;
}

/**
 * Deterministic unknown-caller risk scoring engine:
 * - Cross-references saved phonebook contacts in O(1).
 * - Flags high risk for late-night unknown calls (10 PM–6 AM), repeated unknown callers (>=3 in 24h),
 *   or long conversations (>=3 min) with unsaved numbers.
 */
export function analyzeCallRisk(input: CallRiskInput): CallRiskAssessment {
  const key = normalizePhoneDigits(input.phoneNumber);
  const matchedContact = key ? input.contactIndex.get(key) : undefined;

  if (matchedContact) {
    return {
      resolvedCallerName: matchedContact.name,
      isUnknownCaller: false,
      riskLevel: 'safe',
      riskReason: `Saved contact (${matchedContact.relation})`,
    };
  }

  const cleanLabel = (input.callerName ?? '').trim();
  const resolvedCallerName = cleanLabel && cleanLabel.toLowerCase() !== 'unknown'
    ? cleanLabel
    : 'Unknown Caller';
  const repeatedCount = input.recentUnknownCallsCount ?? 1;
  const lateNight = isLateNightHour(input.calledAtMs);
  const longUnknownCall = input.durationSec >= 180;

  const reasons: string[] = [];
  if (lateNight) reasons.push('Late-night call (10 PM–6 AM) from unsaved number');
  if (repeatedCount >= 3) reasons.push(`Repeated unknown caller (${repeatedCount} calls in 24h)`);
  if (longUnknownCall) reasons.push(`Long ${formatCallDuration(input.durationSec)} call with unsaved number`);

  if (reasons.length > 0) {
    return {
      resolvedCallerName,
      isUnknownCaller: true,
      riskLevel: 'high',
      riskReason: reasons.join(' • ').slice(0, 200),
    };
  }

  return {
    resolvedCallerName,
    isUnknownCaller: true,
    riskLevel: 'medium',
    riskReason: 'Number not found in saved family phonebook.',
  };
}

function mapAndroidCallType(raw: string): CallDirection {
  const normalized = raw.trim().toLowerCase();
  if (normalized === '1' || normalized === 'incoming' || normalized === 'in') return 'incoming';
  if (normalized === '2' || normalized === 'outgoing' || normalized === 'out') return 'outgoing';
  if (normalized === '3' || normalized === 'missed') return 'missed';
  if (normalized === '5' || normalized === 'rejected' || normalized === 'declined') return 'rejected';
  return 'incoming';
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function getXmlAttr(tag: string, attr: string): string {
  const regex = new RegExp(`\\b${attr}="([^"]*)"`, 'i');
  const match = tag.match(regex);
  return match ? decodeXmlEntities(match[1]) : '';
}

/**
 * Parses bulk call log exports from Android Call Backup XML, CSV, or JSON files.
 */
export function parseBulkCallLogs(content: string, filename = ''): ParsedCallRecord[] {
  const trimmed = content.trim();
  if (!trimmed) return [];

  const lowerName = filename.toLowerCase();
  const records: ParsedCallRecord[] = [];
  const now = Date.now();

  // 1. JSON format
  if (lowerName.endsWith('.json') || trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.calls)
        ? parsed.calls
        : [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const phone = String(item.phoneNumber ?? item.number ?? item.phone ?? '').trim();
        if (!phone) continue;
        const durationSec = Math.max(0, Math.min(86400, Number(item.durationSec ?? item.duration ?? 0) || 0));
        const calledAtMs = Number(item.calledAtMs ?? item.date ?? item.timestamp ?? now) || now;
        records.push({
          phoneNumber: phone.slice(0, 32),
          callerName: String(item.callerName ?? item.name ?? '').trim().slice(0, 80),
          direction: mapAndroidCallType(String(item.direction ?? item.type ?? 'incoming')),
          durationSec: Math.round(durationSec),
          calledAtMs,
        });
      }
      if (records.length > 0) return records;
    } catch {
      // Fall through to XML / CSV parsers
    }
  }

  // 2. Android Call Backup XML (<call number="..." duration="..." date="..." type="..." contact_name="..."/>)
  if (lowerName.endsWith('.xml') || /<call\b/i.test(trimmed)) {
    const matches = trimmed.match(/<call\b[^>]*>/gi) ?? [];
    for (const tag of matches) {
      const phone = getXmlAttr(tag, 'number').trim();
      if (!phone) continue;
      const callerName = getXmlAttr(tag, 'contact_name').trim();
      const durationSec = Math.max(0, Math.min(86400, Number(getXmlAttr(tag, 'duration')) || 0));
      const dateRaw = Number(getXmlAttr(tag, 'date'));
      const calledAtMs = Number.isFinite(dateRaw) && dateRaw > 0 ? dateRaw : now;
      const direction = mapAndroidCallType(getXmlAttr(tag, 'type') || '1');
      records.push({
        phoneNumber: phone.slice(0, 32),
        callerName: callerName === '(Unknown)' ? '' : callerName.slice(0, 80),
        direction,
        durationSec: Math.round(durationSec),
        calledAtMs,
      });
    }
    if (records.length > 0) return records;
  }

  // 3. CSV format: phone,name,direction,duration,timestamp
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].split(',').map((p) => p.trim().replace(/^"|"$/g, ''));
    if (parts.length < 1) continue;
    const first = parts[0];
    if (i === 0 && /phone|number/i.test(first)) continue;
    if (normalizePhoneDigits(first).length < 3) continue;
    const callerName = (parts[1] ?? '').slice(0, 80);
    const direction = mapAndroidCallType(parts[2] ?? 'incoming');
    const durationSec = Math.max(0, Math.min(86400, Number(parts[3] ?? 0) || 0));
    const tsRaw = parts[4] ? Date.parse(parts[4]) || Number(parts[4]) : now - i * 60000;
    const calledAtMs = Number.isFinite(tsRaw) && tsRaw > 0 ? tsRaw : now;
    records.push({
      phoneNumber: first.slice(0, 32),
      callerName,
      direction,
      durationSec: Math.round(durationSec),
      calledAtMs,
    });
  }

  return records;
}

export function formatCallDuration(durationSec: number): string {
  const safe = Math.max(0, Math.round(durationSec));
  if (safe === 0) return '0s';
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins < 60) return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}
