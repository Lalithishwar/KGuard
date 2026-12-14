import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyFileKind, formatFileSize, getFileKindLabel } from './fileMedia.ts';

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

  it('formats file sizes cleanly without NaN or negative numbers', () => {
    assert.equal(formatFileSize(500), '500 B');
    assert.equal(formatFileSize(2048), '2 KB');
    assert.equal(formatFileSize(2.5 * 1024 * 1024), '2.5 MB');
    assert.equal(formatFileSize(Number.NaN), '0 B');
    assert.equal(getFileKindLabel('image'), 'Photo');
    assert.equal(getFileKindLabel('pdf'), 'PDF');
  });
});
