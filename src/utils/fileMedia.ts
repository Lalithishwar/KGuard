import type { FolderFileKind } from '../types';

export interface UploadableFolderFileInput {
  name: string;
  relativePath: string;
  mimeType: string;
  fileKind: FolderFileKind;
  sizeBytes: number;
  previewDataUrl: string;
  hasPreview: boolean;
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

/**
 * Compresses an image File via offscreen HTMLCanvas to a crisp JPEG data URL
 * strictly bounded below Firestore's field limit (~260 KB max chars).
 */
async function compressImageToDataUrl(file: File, maxDim = 920): Promise<string> {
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

        let quality = 0.72;
        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        while (dataUrl.length > 260_000 && quality > 0.25) {
          quality -= 0.15;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }
        URL.revokeObjectURL(objectUrl);
        resolve(dataUrl.length <= 320_000 ? dataUrl : '');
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
 * Reads small text or PDF files (<= 160 KB) into a data URL so Parents can open & download them directly.
 */
async function readSmallFileAsDataUrl(file: File): Promise<string> {
  if (file.size > 160 * 1024) return '';
  return new Promise<string>((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => {
        const res = typeof reader.result === 'string' ? reader.result : '';
        resolve(res.length <= 320_000 ? res : '');
      };
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    } catch {
      resolve('');
    }
  });
}

/**
 * Builds a Firestore-rules-compliant file payload with optional viewable preview.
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
  const mimeType = (file.type || 'application/octet-stream').trim().slice(0, 80);
  const fileKind = classifyFileKind(rawName, mimeType);
  const sizeBytes = Number.isFinite(file.size) && file.size >= 0 ? Math.min(5_000_000_000, Math.round(file.size)) : 0;

  let previewDataUrl = '';
  if (allowPreviewGeneration) {
    if (fileKind === 'image') {
      previewDataUrl = await compressImageToDataUrl(file);
    } else if ((fileKind === 'pdf' || fileKind === 'document') && sizeBytes > 0 && sizeBytes <= 160 * 1024) {
      previewDataUrl = await readSmallFileAsDataUrl(file);
    }
  }

  return {
    name: rawName,
    relativePath: rawRel,
    mimeType,
    fileKind,
    sizeBytes,
    previewDataUrl,
    hasPreview: previewDataUrl.length > 0,
  };
}
