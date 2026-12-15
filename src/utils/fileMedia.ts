import type { FolderFileKind } from '../types';

export const CHUNK_CHAR_SIZE = 560_000;
export const MAX_INLINE_DATA_URL_CHARS = 650_000;
export const MAX_INLINE_BINARY_BYTES = 450 * 1024;
export const MAX_CHUNKED_FILE_BYTES = 14 * 1024 * 1024; // 14 MB per playable video / audio / PDF
export const MAX_CHUNKS_PER_FILE = 35;

export interface UploadableFolderFileInput {
  name: string;
  relativePath: string;
  mimeType: string;
  fileKind: FolderFileKind;
  sizeBytes: number;
  previewDataUrl: string;
  hasPreview: boolean;
  chunkCount?: number;
  contentChunks?: string[];
}

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'webm', 'avi', '3gp', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus']);
const DOC_EXTS = new Set(['doc', 'docx', 'txt', 'rtf', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'md', 'json', 'xml']);

export function getExtension(fileName: string): string {
  const clean = (fileName || '').trim().toLowerCase();
  const idx = clean.lastIndexOf('.');
  if (idx === -1 || idx === clean.length - 1) return '';
  return clean.slice(idx + 1);
}

export function classifyFileKind(name: string, mimeType = ''): FolderFileKind {
  const mime = (mimeType || '').toLowerCase();
  const ext = getExtension(name);

  if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mime.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video';
  if (mime.startsWith('audio/') || AUDIO_EXTS.has(ext)) return 'audio';
  if (
    mime.startsWith('text/') ||
    mime.includes('word') ||
    mime.includes('sheet') ||
    mime.includes('presentation') ||
    DOC_EXTS.has(ext)
  ) {
    return 'document';
  }
  return 'other';
}

export function inferMimeType(name: string, rawMime = ''): string {
  const trimmed = (rawMime || '').trim();
  if (trimmed && trimmed !== 'application/octet-stream') return trimmed.slice(0, 80);
  const ext = getExtension(name);
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'pdf':
      return 'application/pdf';
    case 'mp4':
    case 'm4v':
      return 'video/mp4';
    case 'webm':
      return 'video/webm';
    case 'mov':
      return 'video/quicktime';
    case '3gp':
      return 'video/3gpp';
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
    case 'aac':
      return 'audio/mp4';
    case 'wav':
      return 'audio/wav';
    case 'ogg':
    case 'opus':
      return 'audio/ogg';
    case 'txt':
    case 'md':
    case 'csv':
      return 'text/plain';
    case 'json':
      return 'application/json';
    default:
      return trimmed || 'application/octet-stream';
  }
}

export function formatFileSize(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return `${Math.round(safe)} B`;
  const kb = safe / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function getFileKindLabel(kind: FolderFileKind): string {
  switch (kind) {
    case 'image':
      return 'Photo';
    case 'pdf':
      return 'PDF';
    case 'video':
      return 'Video';
    case 'audio':
      return 'Audio';
    case 'document':
      return 'Document';
    default:
      return 'File';
  }
}

export function splitDataUrlIntoChunks(dataUrl: string, chunkSize = CHUNK_CHAR_SIZE): string[] {
  if (!dataUrl || chunkSize <= 0) return [];
  const chunks: string[] = [];
  for (let offset = 0; offset < dataUrl.length; offset += chunkSize) {
    chunks.push(dataUrl.slice(offset, offset + chunkSize));
  }
  return chunks.slice(0, MAX_CHUNKS_PER_FILE);
}

export function reassembleChunksToDataUrl(
  chunks: Array<{ chunkIndex: number; data: string }>
): string {
  if (!Array.isArray(chunks) || chunks.length === 0) return '';
  return [...chunks]
    .sort((a, b) => a.chunkIndex - b.chunkIndex)
    .map((c) => c.data || '')
    .join('');
}

/**
 * Converts a base64/URL-encoded data URL into a real Blob URL so Android WebView
 * can play <video>/<audio>, render PDFs in <iframe>, and trigger native downloads reliably.
 */
export function dataUrlToBlobUrl(
  dataUrl: string,
  fallbackMime = 'application/octet-stream'
): { blobUrl: string; mimeType: string } | null {
  if (typeof URL === 'undefined' || typeof Blob === 'undefined') return null;
  if (!dataUrl || !dataUrl.startsWith('data:')) return null;
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(5, commaIdx);
    const payload = dataUrl.slice(commaIdx + 1);
    const isBase64 = header.includes(';base64');
    const mimeMatch = header.split(';')[0]?.trim();
    const mimeType = mimeMatch || fallbackMime;

    if (isBase64) {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: mimeType });
      return { blobUrl: URL.createObjectURL(blob), mimeType };
    }

    const decoded = decodeURIComponent(payload);
    const blob = new Blob([decoded], { type: mimeType });
    return { blobUrl: URL.createObjectURL(blob), mimeType };
  } catch {
    return null;
  }
}

/**
 * Compresses an image File via offscreen HTMLCanvas to a crisp HD JPEG data URL
 * comfortably below Firestore's 750 KB rule limit.
 */
async function compressImageToDataUrl(file: File, maxDim = 1280): Promise<string> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return '';
  return new Promise<string>((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const ratio = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const width = Math.max(1, Math.round((img.width || 1) * ratio));
        const height = Math.max(1, Math.round((img.height || 1) * ratio));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve('');
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);

        let quality = 0.8;
        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        while (dataUrl.length > 520_000 && quality > 0.25) {
          quality -= 0.14;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }
        URL.revokeObjectURL(objectUrl);
        resolve(dataUrl.length <= MAX_INLINE_DATA_URL_CHARS ? dataUrl : '');
      } catch {
        URL.revokeObjectURL(objectUrl);
        resolve('');
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve('');
    };
    img.src = objectUrl;
  });
}

/**
 * Captures a crisp video poster thumbnail frame from an MP4/WebM/MOV File so Parent
 * sees the real video preview right inside the folder list even for large videos.
 */
async function captureVideoThumbnailDataUrl(file: File): Promise<string> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return '';
  return new Promise<string>((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    let settled = false;

    const finish = (result: string) => {
      if (settled) return;
      settled = true;
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // Ignore
      }
      URL.revokeObjectURL(objectUrl);
      resolve(result);
    };

    const timeout = window.setTimeout(() => finish(''), 4500);

    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    video.onloadeddata = () => {
      try {
        const targetTime = Number.isFinite(video.duration) && video.duration > 1 ? 0.5 : 0;
        if (targetTime > 0 && video.currentTime < 0.1) {
          video.currentTime = targetTime;
        } else {
          drawFrame();
        }
      } catch {
        drawFrame();
      }
    };

    const drawFrame = () => {
      try {
        const vw = video.videoWidth || 480;
        const vh = video.videoHeight || 270;
        const scale = Math.min(1, 560 / Math.max(vw, vh));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vw * scale));
        canvas.height = Math.max(1, Math.round(vh * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          window.clearTimeout(timeout);
          finish('');
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
        window.clearTimeout(timeout);
        finish(dataUrl.length <= 240_000 ? dataUrl : '');
      } catch {
        window.clearTimeout(timeout);
        finish('');
      }
    };

    video.onseeked = drawFrame;
    video.onerror = () => {
      window.clearTimeout(timeout);
      finish('');
    };
    video.src = objectUrl;
  });
}

/**
 * Reads any File up to `maxBytes` as a full data URL (base64).
 */
async function readFileAsDataUrl(file: File, maxBytes: number): Promise<string> {
  if (file.size <= 0 || file.size > maxBytes) return '';
  return new Promise<string>((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => {
        resolve(typeof reader.result === 'string' ? reader.result : '');
      };
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    } catch {
      resolve('');
    }
  });
}

/**
 * Builds a Firestore-rules-compliant file payload with viewable/playable media:
 * - Photos: HD compressed inline JPEG
 * - Videos (<= 14 MB): real video frame thumbnail + playable chunked video
 * - Audio (<= 14 MB): inline (<= 450 KB) or chunked playable audio
 * - PDFs & Docs (<= 12 MB): inline (<= 450 KB) or chunked openable/downloadable file
 */
export async function prepareUploadableFileEntry(
  file: File,
  index: number,
  allowPreviewGeneration: boolean
): Promise<UploadableFolderFileInput> {
  const rawName = (file.name || `File_${index + 1}`).trim().slice(0, 140) || `File_${index + 1}`;
  const rawRel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || rawName)
    .trim()
    .slice(0, 240);
  const mimeType = inferMimeType(rawName, file.type);
  const fileKind = classifyFileKind(rawName, mimeType);
  const sizeBytes =
    Number.isFinite(file.size) && file.size >= 0
      ? Math.min(5_000_000_000, Math.round(file.size))
      : 0;

  let previewDataUrl = '';
  let contentChunks: string[] = [];

  if (allowPreviewGeneration && sizeBytes > 0) {
    if (fileKind === 'image') {
      previewDataUrl = await compressImageToDataUrl(file);
    } else if (fileKind === 'video') {
      // Always capture a real frame poster so Parent sees what the video is
      previewDataUrl = await captureVideoThumbnailDataUrl(file);
      if (sizeBytes <= MAX_CHUNKED_FILE_BYTES) {
        const fullDataUrl = await readFileAsDataUrl(file, MAX_CHUNKED_FILE_BYTES);
        if (fullDataUrl) {
          contentChunks = splitDataUrlIntoChunks(fullDataUrl);
        }
      }
    } else if (fileKind === 'audio') {
      if (sizeBytes <= MAX_INLINE_BINARY_BYTES) {
        const inlineUrl = await readFileAsDataUrl(file, MAX_INLINE_BINARY_BYTES);
        if (inlineUrl.length <= MAX_INLINE_DATA_URL_CHARS) {
          previewDataUrl = inlineUrl;
        }
      } else if (sizeBytes <= MAX_CHUNKED_FILE_BYTES) {
        const fullDataUrl = await readFileAsDataUrl(file, MAX_CHUNKED_FILE_BYTES);
        if (fullDataUrl) {
          contentChunks = splitDataUrlIntoChunks(fullDataUrl);
        }
      }
    } else if (fileKind === 'pdf' || fileKind === 'document') {
      if (sizeBytes <= MAX_INLINE_BINARY_BYTES) {
        const inlineUrl = await readFileAsDataUrl(file, MAX_INLINE_BINARY_BYTES);
        if (inlineUrl.length <= MAX_INLINE_DATA_URL_CHARS) {
          previewDataUrl = inlineUrl;
        }
      } else if (sizeBytes <= 12 * 1024 * 1024) {
        const fullDataUrl = await readFileAsDataUrl(file, 12 * 1024 * 1024);
        if (fullDataUrl) {
          contentChunks = splitDataUrlIntoChunks(fullDataUrl);
        }
      }
    }
  }

  const chunkCount = contentChunks.length;
  return {
    name: rawName,
    relativePath: rawRel,
    mimeType,
    fileKind,
    sizeBytes,
    previewDataUrl,
    hasPreview: previewDataUrl.length > 0 || chunkCount > 0,
    chunkCount,
    contentChunks,
  };
}
