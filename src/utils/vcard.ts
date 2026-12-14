import { BLUEPRINT_LIMITS, sanitizeLabel } from './pairing';

export interface ParsedVCardContact {
  name: string;
  phone: string;
  relation: string;
}

export interface SafeFolderInput {
  name: string;
  androidPath?: string;
  fileCount?: number;
  totalSizeMb?: number;
  sampleFiles?: string[];
}

export interface SafeFolderPayload {
  name: string;
  androidPath: string;
  fileCount: number;
  totalSizeMb: number;
  sampleFiles: string[];
}

/**
 * Unfolds RFC 6350 / vCard 2.1-4.0 folded lines (CRLF/LF followed by space or tab).
 */
function unfoldVCardLines(raw: string): string[] {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalized.split('\n');
  const unfolded: string[] = [];

  for (const line of rawLines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += line.slice(1);
    } else {
      unfolded.push(line);
    }
  }
  return unfolded;
}

/**
 * Decodes basic quoted-printable UTF-8 values used by some Android Contacts exports.
 */
function decodeQuotedPrintable(input: string): string {
  const cleaned = input.replace(/=\n/g, '');
  try {
    const bytes: number[] = [];
    for (let i = 0; i < cleaned.length; i++) {
      if (cleaned[i] === '=' && i + 2 < cleaned.length) {
        const hex = cleaned.slice(i + 1, i + 3);
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
          bytes.push(parseInt(hex, 16));
          i += 2;
          continue;
        }
      }
      bytes.push(cleaned.charCodeAt(i));
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
  } catch {
    return cleaned;
  }
}

function cleanVCardValue(header: string, value: string): string {
  let out = value.trim();
  if (/ENCODING=QUOTED-PRINTABLE/i.test(header)) {
    out = decodeQuotedPrintable(out);
  }
  return out
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\n/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses Android Contacts .vcf (vCard 2.1, 3.0, 4.0) exports into deduplicated contact entries.
 * Caps output safely so importing huge phonebooks never freezes or crashes the browser.
 */
export function parseVCardContacts(vcfText: string, maxContacts = 1000): ParsedVCardContact[] {
  if (!vcfText || typeof vcfText !== 'string') return [];

  const lines = unfoldVCardLines(vcfText);
  const results: ParsedVCardContact[] = [];
  const seenPhones = new Set<string>();

  let inCard = false;
  let fnName = '';
  let nName = '';
  let phones: string[] = [];

  const flushCard = () => {
    const chosenName = (fnName || nName).trim().slice(0, BLUEPRINT_LIMITS.contactNameMax);
    if (!chosenName || phones.length === 0) return;

    for (const rawPhone of phones) {
      const cleanedPhone = rawPhone
        .replace(/^tel:/i, '')
        .replace(/[^\d+\-()\s]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, BLUEPRINT_LIMITS.contactPhoneMax);

      const digitsOnly = cleanedPhone.replace(/\D/g, '');
      if (digitsOnly.length < 3) continue;
      if (seenPhones.has(digitsOnly)) continue;

      seenPhones.add(digitsOnly);
      results.push({
        name: chosenName,
        phone: cleanedPhone,
        relation: 'Phonebook',
      });
      // Store primary number per contact first to keep directory crisp
      break;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^BEGIN:VCARD/i.test(trimmed)) {
      inCard = true;
      fnName = '';
      nName = '';
      phones = [];
      continue;
    }

    if (/^END:VCARD/i.test(trimmed)) {
      if (inCard) {
        flushCard();
      }
      inCard = false;
      if (results.length >= maxContacts) break;
      continue;
    }

    if (!inCard) continue;

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;

    const header = trimmed.slice(0, colonIdx).toUpperCase();
    const rawVal = trimmed.slice(colonIdx + 1);
    const propName = header.split(';')[0].replace(/^ITEM\d+\./, '');

    if (propName === 'FN' && !fnName) {
      fnName = cleanVCardValue(header, rawVal);
    } else if (propName === 'N' && !nName) {
      const parts = cleanVCardValue(header, rawVal)
        .split(';')
        .map((p) => p.trim())
        .filter(Boolean);
      // vCard N format is Family;Given;Additional;Prefix;Suffix
      if (parts.length >= 2) {
        nName = `${parts[1]} ${parts[0]}`.trim();
      } else if (parts.length === 1) {
        nName = parts[0];
      }
    } else if (propName === 'TEL') {
      const val = cleanVCardValue(header, rawVal);
      if (val) phones.push(val);
    }
  }

  return results;
}

/**
 * Safely summarizes a list of picked browser Files (from file picker or folder picker)
 * into a bounded, Firestore-rules-compliant folder payload.
 * Never iterates more than MAX_FILES_INSPECTED to prevent Android memory crashes.
 */
export function buildSafeFolderFromFiles(
  files: ArrayLike<{ name?: string; size?: number; webkitRelativePath?: string }>,
  fallbackFolderName = 'Selected Folder'
): SafeFolderPayload {
  const MAX_FILES_INSPECTED = 500;
  const totalCount = Math.max(0, Math.min(100000, Number(files?.length ?? 0) || 0));
  const inspectCount = Math.min(totalCount, MAX_FILES_INSPECTED);

  let detectedName = fallbackFolderName;
  let totalBytes = 0;
  const sampleFiles: string[] = [];

  for (let i = 0; i < inspectCount; i++) {
    const file = files[i];
    if (!file) continue;

    if (i === 0 && typeof file.webkitRelativePath === 'string' && file.webkitRelativePath.includes('/')) {
      const rootDir = file.webkitRelativePath.split('/')[0]?.trim();
      if (rootDir) detectedName = rootDir;
    }

    const sizeNum = typeof file.size === 'number' && Number.isFinite(file.size) && file.size > 0 ? file.size : 0;
    totalBytes += sizeNum;

    if (sampleFiles.length < 12) {
      const rawName = typeof file.name === 'string' && file.name.trim() ? file.name.trim() : `File ${i + 1}`;
      const kb = Math.max(1, Math.round(sizeNum / 1024));
      const sizeStr = kb > 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
      sampleFiles.push(`${rawName.slice(0, 95)} (${sizeStr})`.slice(0, 120));
    }
  }

  // If more than MAX_FILES_INSPECTED files existed, extrapolate approximate total size safely
  const estimatedBytes =
    inspectCount > 0 && totalCount > inspectCount
      ? (totalBytes / inspectCount) * totalCount
      : totalBytes;

  return buildSafeFolderPayload({
    name: detectedName,
    androidPath: `/storage/emulated/0/${detectedName}`,
    fileCount: totalCount,
    totalSizeMb: estimatedBytes / (1024 * 1024),
    sampleFiles,
  });
}

/**
 * Guarantees every folder field strictly obeys Firestore security rules
 * (finite numbers, non-empty bounded strings, valid sampleFiles array).
 */
export function buildSafeFolderPayload(input: SafeFolderInput): SafeFolderPayload {
  const cleanName = sanitizeLabel(input.name, 'Shared Folder', BLUEPRINT_LIMITS.folderNameMax);
  const cleanPath = sanitizeLabel(
    input.androidPath || `/storage/emulated/0/${cleanName}`,
    `/storage/emulated/0/${cleanName}`,
    BLUEPRINT_LIMITS.folderPathMax
  );
  const rawCount = Number(input.fileCount ?? 0);
  const safeCount = Number.isFinite(rawCount)
    ? Math.max(0, Math.min(100000, Math.round(rawCount)))
    : 0;
  const rawSize = Number(input.totalSizeMb ?? 0);
  const safeSize = Number.isFinite(rawSize)
    ? Math.max(0, Math.min(100000, Number(rawSize.toFixed(1))))
    : 0;
  const safeFiles = Array.isArray(input.sampleFiles)
    ? input.sampleFiles
        .map((f) => (typeof f === 'string' ? f.trim().slice(0, 120) : ''))
        .filter(Boolean)
        .slice(0, BLUEPRINT_LIMITS.folderSampleFilesMax)
    : [];

  return {
    name: cleanName,
    androidPath: cleanPath,
    fileCount: safeCount,
    totalSizeMb: safeSize,
    sampleFiles: safeFiles,
  };
}

/**
 * Extracts a clean, human-readable error message from Firestore JSON errors or JS Errors.
 */
export function getFriendlySyncError(err: unknown, fallback = 'Action could not be completed. Please try again.'): string {
  if (!err) return fallback;
  const raw = err instanceof Error ? err.message : String(err);
  if (!raw) return fallback;

  try {
    const parsed = JSON.parse(raw) as { error?: string };
    if (parsed && typeof parsed.error === 'string') {
      const lower = parsed.error.toLowerCase();
      if (lower.includes('permission') || lower.includes('insufficient')) {
        return 'Permission check blocked this action. Make sure the feature toggle is turned ON and both devices are paired.';
      }
      if (lower.includes('offline') || lower.includes('unavailable') || lower.includes('network')) {
        return 'No internet connection right now. Your action will sync once back online.';
      }
      return parsed.error;
    }
  } catch {
    // Not a JSON string
  }

  const lower = raw.toLowerCase();
  if (lower.includes('permission') || lower.includes('insufficient')) {
    return 'Permission check blocked this action. Make sure the feature toggle is turned ON and you are signed in.';
  }
  if (lower.includes('offline') || lower.includes('network') || lower.includes('unavailable')) {
    return 'Network connection interrupted. Please check your internet and try again.';
  }
  return raw.slice(0, 180);
}
