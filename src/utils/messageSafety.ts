import type { MessageFlagCategory, MessageSeverity, MonitoredMessage } from '../types';

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export interface SafetyScanResult {
  severity: MessageSeverity;
  flagCategory: MessageFlagCategory;
  flagReason: string;
}

interface SafetyPatternRule {
  category: Exclude<MessageFlagCategory, 'none'>;
  severity: Exclude<MessageSeverity, 'safe'>;
  reason: string;
  patterns: RegExp[];
}

const SAFETY_RULES: SafetyPatternRule[] = [
  {
    category: 'self_harm',
    severity: 'high',
    reason: 'Potential self-harm or severe emotional distress language detected.',
    patterns: [
      /\b(kill\s+myself|end\s+my\s+life|want\s+to\s+die|hurt\s+myself|cut\s+myself|suicide)\b/i,
    ],
  },
  {
    category: 'grooming',
    severity: 'high',
    reason: 'Possible stranger coercion, secrecy request, or unsafe personal info solicitation.',
    patterns: [
      /\b(don'?t\s+tell\s+(your\s+)?(parents|mom|dad|mother|father)|keep\s+(this|it)\s+(our\s+)?secret)\b/i,
      /\b(meet\s+me\s+alone|come\s+alone|are\s+you\s+home\s+alone)\b/i,
      /\b(send\s+(me\s+)?(a\s+)?(private|secret|nude)\s*(pic|pics|photo|photos|video))\b/i,
      /\b(which\s+school\s+do\s+you\s+go|tell\s+me\s+your\s+home\s+address)\b/i,
    ],
  },
  {
    category: 'threat',
    severity: 'high',
    reason: 'Direct threat, blackmail, or intimidation language detected.',
    patterns: [
      /\b(i\s+will\s+(hurt|kill|beat|find)\s+you|beat\s+you\s+up|ruin\s+your\s+life)\b/i,
      /\b(blackmail|leak\s+your\s+(photo|photos|video|pics)|pay\s+me\s+or\s+else)\b/i,
    ],
  },
  {
    category: 'scam',
    severity: 'high',
    reason: 'Suspected OTP phishing, UPI/bank fraud, or fake prize scam detected.',
    patterns: [
      /\b(share|send|tell\s+me|forward|give|enter)\s+(the\s+|your\s+|me\s+)?([\w-]+\s+){0,2}(otp|upi\s*pin|atm\s*pin|cvv|passcode|bank\s+(account\s+)?(pin|password))\b/i,
      /\b(kyc\s+(expired|blocked|update)|account\s+(will\s+be\s+|is\s+)?(blocked|suspended|deactivated|frozen)|avoid\s+account\s+(suspension|block|closure)|verify\s+your\s+bank)\b/i,
      /\b(won\s+a\s+(lottery|prize|iphone|cash)|claim\s+your\s+free\s+(reward|prize|robux|diamonds|uc))\b/i,
      /\b(free\s+(robux|diamonds|uc|v-?bucks|gift\s*card))\b/i,
      /(https?:\/\/)?(bit\.ly|tinyurl\.com|t\.co|rb\.gy)\/\S+/i,
    ],
  },
  {
    category: 'bullying',
    severity: 'medium',
    reason: 'Possible cyberbullying or hostile harassment detected.',
    patterns: [
      /\b(everyone\s+hates\s+you|you\s+are\s+worthless|nobody\s+likes\s+you|shut\s+up\s+loser)\b/i,
    ],
  },
];

/**
 * Deterministic, on-device child safety scanner for incoming SMS and chat messages.
 * Zero external API calls — private, instant, and free forever.
 */
export function analyzeMessageSafety(body: string): SafetyScanResult {
  const clean = body.trim();
  if (!clean) {
    return { severity: 'safe', flagCategory: 'none', flagReason: '' };
  }

  for (const rule of SAFETY_RULES) {
    for (const pattern of rule.patterns) {
      if (pattern.test(clean)) {
        return {
          severity: rule.severity,
          flagCategory: rule.category,
          flagReason: rule.reason,
        };
      }
    }
  }

  return {
    severity: 'safe',
    flagCategory: 'none',
    flagReason: '',
  };
}

/**
 * Computes auto-delete expiration timestamp:
 * - Normal ('safe') messages auto-delete 7 days after receipt.
 * - Unreviewed safety alerts stay pinned (expiresAtMs = 0) until reviewed by parent.
 */
export function computeMessageExpiry(
  severity: MessageSeverity,
  receivedAtMs: number,
  reviewedByParent: boolean
): number {
  if (severity === 'safe') {
    return receivedAtMs + SEVEN_DAYS_MS;
  }
  if (reviewedByParent) {
    return receivedAtMs + SEVEN_DAYS_MS;
  }
  return 0;
}

export function isMessageExpired(msg: MonitoredMessage, nowMs: number = Date.now()): boolean {
  if (msg.severity !== 'safe' && !msg.reviewedByParent) {
    return false;
  }
  return msg.expiresAtMs > 0 && nowMs >= msg.expiresAtMs;
}

export function partitionMessages(messages: MonitoredMessage[], nowMs: number = Date.now()): {
  flaggedFirstPage: MonitoredMessage[];
  inboxMessages: MonitoredMessage[];
  expiredIds: string[];
} {
  const expiredIds: string[] = [];
  const active: MonitoredMessage[] = [];

  for (const msg of messages) {
    if (isMessageExpired(msg, nowMs)) {
      expiredIds.push(msg.id);
    } else {
      active.push(msg);
    }
  }

  const severityWeight = (s: MessageSeverity) => (s === 'high' ? 2 : s === 'medium' ? 1 : 0);

  const flaggedFirstPage = active
    .filter((m) => m.severity !== 'safe' && !m.reviewedByParent)
    .sort((a, b) => {
      const diff = severityWeight(b.severity) - severityWeight(a.severity);
      return diff !== 0 ? diff : b.receivedAtMs - a.receivedAtMs;
    });

  const inboxMessages = active
    .filter((m) => m.severity === 'safe' || m.reviewedByParent)
    .sort((a, b) => b.receivedAtMs - a.receivedAtMs);

  return { flaggedFirstPage, inboxMessages, expiredIds };
}

export function formatAutoDeleteCountdown(
  expiresAtMs: number,
  nowMs: number = Date.now()
): string {
  if (expiresAtMs <= 0) return 'Pinned until reviewed';
  const remainingMs = Math.max(0, expiresAtMs - nowMs);
  if (remainingMs === 0) return 'Expiring now';

  const totalHours = Math.ceil(remainingMs / (60 * 60 * 1000));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;

  if (days >= 1) {
    return hours > 0 ? `Auto-deletes in ${days}d ${hours}h` : `Auto-deletes in ${days}d`;
  }
  return `Auto-deletes in ${totalHours}h`;
}

export function getFlagCategoryLabel(category: MessageFlagCategory): string {
  switch (category) {
    case 'scam':
      return 'Scam / Phishing';
    case 'threat':
      return 'Threat / Extortion';
    case 'grooming':
      return 'Stranger Danger';
    case 'bullying':
      return 'Cyberbullying';
    case 'self_harm':
      return 'Urgent Welfare Risk';
    default:
      return 'Safe';
  }
}
