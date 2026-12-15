import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyFileKind,
  formatFileSize,
  getFileKindLabel,
  inferMimeType,
  reassembleChunksToDataUrl,
  splitDataUrlIntoChunks,
} from './fileMedia.ts';

describe('fileMedia helpers', () => {
  it('classifies common Android file extensions and MIME types accurately', () => {
    assert.equal(classifyFileKind('IMG_20261214.jpg', 'image/jpeg'), 'image');
    assert.equal(classifyFileKind('Screenshot_01.PNG', ''), 'image');
    assert.equal(classifyFileKind('Math_Homework.pdf', 'application/pdf'), 'pdf');
    assert.equal(classifyFileKind('VID_2026.mp4', 'video/mp4'), 'video');
    assert.equal(classifyFileKind('VoiceNote.m4a', ''), 'audio');
    assert.equal(classifyFileKind('Notes.docx', ''), 'document');
    assert.equal(classifyFileKind('archive.zip', 'application/zip'), 'other');
  });

  it('infers accurate MIME types for videos, audio, images, and PDFs when browser omits file.type', () => {
    assert.equal(inferMimeType('clip.mp4', ''), 'video/mp4');
    assert.equal(inferMimeType('memo.m4a', 'application/octet-stream'), 'audio/mp4');
    assert.equal(inferMimeType('report.pdf', ''), 'application/pdf');
    assert.equal(inferMimeType('photo.webp', ''), 'image/webp');
    assert.equal(inferMimeType('video.webm', 'video/webm'), 'video/webm');
  });

  it('splits large data URLs into bounded chunks and reassembles them cleanly even out of order', () => {
    const sample = 'data:video/mp4;base64,' + 'ABCDEF0123456789'.repeat(20);
    const chunks = splitDataUrlIntoChunks(sample, 50);
    assert.ok(chunks.length > 3);
    assert.ok(chunks.every((c) => c.length <= 50));

    const shuffled = chunks
      .map((data, chunkIndex) => ({ chunkIndex, data }))
      .reverse();
    assert.equal(reassembleChunksToDataUrl(shuffled), sample);
    assert.equal(reassembleChunksToDataUrl([]), '');
  });

  it('formats file sizes cleanly without NaN or negative numbers', () => {
    assert.equal(formatFileSize(500), '500 B');
    assert.equal(formatFileSize(2048), '2 KB');
    assert.equal(formatFileSize(2.5 * 1024 * 1024), '2.5 MB');
    assert.equal(formatFileSize(Number.NaN), '0 B');
    assert.equal(getFileKindLabel('image'), 'Photo');
    assert.equal(getFileKindLabel('pdf'), 'PDF');
    assert.equal(getFileKindLabel('video'), 'Video');
  });
});
