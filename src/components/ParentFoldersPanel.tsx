import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  File,
  FileAudio,
  FileText,
  Film,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  Play,
  Search,
  ShieldOff,
  X,
} from 'lucide-react';
import type { FolderFileKind, PairingSession, SharedFolder, SharedFolderFile } from '../types';
import { formatRelativeTime } from '../utils/pairing';
import {
  classifyFileKind,
  dataUrlToBlobUrl,
  formatFileSize,
  getFileKindLabel,
} from '../utils/fileMedia';

interface ParentFoldersPanelProps {
  session: PairingSession;
  folders: SharedFolder[];
  subscribeFolderFiles?: (
    folderId: string,
    onUpdate: (files: SharedFolderFile[]) => void
  ) => () => void;
  loadFolderFileContent?: (folderId: string, file: SharedFolderFile) => Promise<string>;
}

type KindFilter = 'all' | 'image' | 'docs' | 'video' | 'other';

function FileKindIcon({ kind, className = 'w-4 h-4' }: { kind: FolderFileKind; className?: string }) {
  switch (kind) {
    case 'image':
      return <ImageIcon className={`${className} text-[#0D6E6E]`} />;
    case 'pdf':
      return <FileText className={`${className} text-red-600`} />;
    case 'video':
      return <Film className={`${className} text-indigo-600`} />;
    case 'audio':
      return <FileAudio className={`${className} text-amber-600`} />;
    case 'document':
      return <FileText className={`${className} text-blue-600`} />;
    default:
      return <File className={`${className} text-[#6B7280]`} />;
  }
}

function decodeTextDataUrl(dataUrl: string): string | null {
  try {
    if (!dataUrl.startsWith('data:text/') && !dataUrl.startsWith('data:application/json')) return null;
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const meta = dataUrl.slice(0, commaIdx);
    const payload = dataUrl.slice(commaIdx + 1);
    if (meta.includes(';base64')) {
      return atob(payload);
    }
    return decodeURIComponent(payload);
  } catch {
    return null;
  }
}

export const ParentFoldersPanel: React.FC<ParentFoldersPanelProps> = ({
  session,
  folders,
  subscribeFolderFiles,
  loadFolderFileContent,
}) => {
  const [expandedId, setExpandedId] = useState<string | null>(folders[0]?.id ?? null);
  const [folderFiles, setFolderFiles] = useState<SharedFolderFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [visibleLimit, setVisibleLimit] = useState(40);

  const [viewingFile, setViewingFile] = useState<SharedFolderFile | null>(null);
  const [loadedDataUrl, setLoadedDataUrl] = useState<string>('');
  const [resolvedBlobUrl, setResolvedBlobUrl] = useState<string>('');
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [mediaLoadError, setMediaLoadError] = useState<string | null>(null);

  // Keep expandedId valid if folders list changes
  useEffect(() => {
    if (folders.length === 0) {
      setExpandedId(null);
      return;
    }
    if (!expandedId || !folders.some((f) => f.id === expandedId)) {
      setExpandedId(folders[0].id);
    }
  }, [folders, expandedId]);

  // Subscribe to real files inside the currently expanded folder
  useEffect(() => {
    setSearchQuery('');
    setKindFilter('all');
    setVisibleLimit(40);
    if (!expandedId || !subscribeFolderFiles || !session.allowFolders) {
      setFolderFiles([]);
      setLoadingFiles(false);
      return;
    }
    setLoadingFiles(true);
    const unsub = subscribeFolderFiles(expandedId, (nextFiles) => {
      setFolderFiles(nextFiles);
      setLoadingFiles(false);
    });
    return () => {
      unsub();
    };
  }, [expandedId, subscribeFolderFiles, session.allowFolders]);

  // Fetch chunked content on demand & create real Blob URL for Android WebView video/audio/PDF playback
  useEffect(() => {
    let cancelled = false;
    let activeBlobToRevoke = '';

    setLoadedDataUrl('');
    setResolvedBlobUrl('');
    setMediaLoadError(null);

    if (!viewingFile) {
      setLoadingMedia(false);
      return;
    }

    const resolveContent = async () => {
      const targetFolderId = viewingFile.folderId || expandedId || '';
      const hasChunks = (viewingFile.chunkCount ?? 0) > 0;
      let rawDataUrl = viewingFile.previewDataUrl || '';

      if (hasChunks && loadFolderFileContent && targetFolderId) {
        setLoadingMedia(true);
        try {
          rawDataUrl = await loadFolderFileContent(targetFolderId, viewingFile);
        } catch (err) {
          if (!cancelled) {
            setMediaLoadError(
              err instanceof Error ? err.message : 'Unable to load file chunks from cloud.'
            );
          }
          setLoadingMedia(false);
          return;
        }
      }

      if (cancelled) return;
      setLoadedDataUrl(rawDataUrl);

      if (rawDataUrl) {
        const blobResult = dataUrlToBlobUrl(rawDataUrl, viewingFile.mimeType);
        if (blobResult?.blobUrl) {
          activeBlobToRevoke = blobResult.blobUrl;
          setResolvedBlobUrl(blobResult.blobUrl);
        }
      }
      setLoadingMedia(false);
    };

    void resolveContent();

    return () => {
      cancelled = true;
      if (activeBlobToRevoke) {
        try {
          URL.revokeObjectURL(activeBlobToRevoke);
        } catch {
          // Ignore
        }
      }
    };
  }, [viewingFile, expandedId, loadFolderFileContent]);

  const activeFolder = useMemo(
    () => folders.find((f) => f.id === expandedId) ?? null,
    [folders, expandedId]
  );

  // Fallback to legacy sampleFiles only when no subcollection files exist yet
  const effectiveFiles: SharedFolderFile[] = useMemo(() => {
    if (folderFiles.length > 0) return folderFiles;
    if (!activeFolder || !activeFolder.sampleFiles.length) return [];
    return activeFolder.sampleFiles.map((raw, idx) => {
      const cleanName = raw.replace(/\s*\([^)]*\)\s*$/, '').trim() || raw;
      return {
        id: `legacy_${idx}`,
        folderId: activeFolder.id,
        name: cleanName,
        relativePath: `${activeFolder.name}/${cleanName}`,
        mimeType: 'application/octet-stream',
        fileKind: classifyFileKind(cleanName),
        sizeBytes: 0,
        previewDataUrl: '',
        hasPreview: false,
        chunkCount: 0,
        createdAtMs: activeFolder.updatedAtMs,
      };
    });
  }, [folderFiles, activeFolder]);

  const counts = useMemo(() => {
    let image = 0;
    let docs = 0;
    let video = 0;
    let other = 0;
    for (const f of effectiveFiles) {
      if (f.fileKind === 'image') image++;
      else if (f.fileKind === 'pdf' || f.fileKind === 'document') docs++;
      else if (f.fileKind === 'video') video++;
      else other++;
    }
    return { all: effectiveFiles.length, image, docs, video, other };
  }, [effectiveFiles]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return effectiveFiles.filter((f) => {
      const matchKind =
        kindFilter === 'all' ||
        (kindFilter === 'image' && f.fileKind === 'image') ||
        (kindFilter === 'docs' && (f.fileKind === 'pdf' || f.fileKind === 'document')) ||
        (kindFilter === 'video' && f.fileKind === 'video') ||
        (kindFilter === 'other' && (f.fileKind === 'audio' || f.fileKind === 'other'));
      const matchSearch =
        !q ||
        f.name.toLowerCase().includes(q) ||
        f.relativePath.toLowerCase().includes(q) ||
        getFileKindLabel(f.fileKind).toLowerCase().includes(q);
      return matchKind && matchSearch;
    });
  }, [effectiveFiles, kindFilter, searchQuery]);

  const previewablePhotos = useMemo(
    () => filteredFiles.filter((f) => f.fileKind === 'image' && f.hasPreview && f.previewDataUrl),
    [filteredFiles]
  );

  const displayedListFiles = useMemo(
    () => filteredFiles.slice(0, visibleLimit),
    [filteredFiles, visibleLimit]
  );

  const viewingTextPreview = useMemo(() => {
    const src = loadedDataUrl || viewingFile?.previewDataUrl || '';
    if (!src) return null;
    return decodeTextDataUrl(src);
  }, [loadedDataUrl, viewingFile]);

  const isPlayableOrOpenable = (file: SharedFolderFile): boolean => {
    return Boolean(file.hasPreview && (file.previewDataUrl || (file.chunkCount ?? 0) > 0));
  };

  if (!session.allowFolders) {
    return (
      <section className="bg-white border border-[#E5E9F0] rounded-2xl p-8 text-center space-y-3">
        <div className="w-12 h-12 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] text-[#6B7280] mx-auto flex items-center justify-center">
          <ShieldOff className="w-6 h-6" />
        </div>
        <h2 className="text-base font-semibold text-[#111827]">
          Folder sharing is turned off on {session.childLabel}
        </h2>
        <p className="text-sm text-[#4B5563] max-w-md mx-auto">
          Under Android Storage Access Framework (Play Protect rules), the child explicitly selects
          which mobile folders (such as Downloads, Screenshots, or School Notes) to share.
        </p>
      </section>
    );
  }

  const effectiveMediaSrc = resolvedBlobUrl || loadedDataUrl || viewingFile?.previewDataUrl || '';
  const isVideoFile = viewingFile?.fileKind === 'video';
  const hasPlayableVideo = Boolean(
    isVideoFile &&
      ((viewingFile?.chunkCount ?? 0) > 0 ||
        (loadedDataUrl && loadedDataUrl.startsWith('data:video/')))
  );
  const isAudioFile = viewingFile?.fileKind === 'audio';
  const isPdfFile = viewingFile?.fileKind === 'pdf';

  return (
    <section className="bg-white border border-[#E5E9F0] rounded-2xl p-4 sm:p-6 space-y-5 min-w-0 overflow-hidden">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-[#111827]">
            Shared Android Folders ({folders.length})
          </h2>
          <p className="text-xs text-[#4B5563] leading-relaxed">
            Browse every file shared by {session.childLabel}. Tap any photo, video, audio recording,
            or PDF to play, view full-screen, or save directly to your phone.
          </p>
        </div>
      </div>

      {folders.length === 0 ? (
        <div className="py-10 text-center space-y-2 border-t border-[#E5E9F0]">
          <FolderOpen className="w-6 h-6 text-[#9CA3AF] mx-auto" />
          <p className="text-sm font-medium text-[#111827]">No folders shared yet</p>
          <p className="text-xs text-[#6B7280] max-w-sm mx-auto">
            On your child&rsquo;s KinGuard dashboard, tap <strong>Share Folder</strong> to upload
            photos, playable videos, audio recordings, and PDFs.
          </p>
        </div>
      ) : (
        <div className="space-y-3 border-t border-[#E5E9F0] pt-4">
          {folders.map((folder) => {
            const expanded = expandedId === folder.id;
            return (
              <div
                key={folder.id}
                className={`rounded-2xl border transition-colors ${
                  expanded ? 'border-[#0D6E6E]/40 bg-[#FAFBFD]' : 'border-[#E5E9F0] bg-white'
                }`}
              >
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpandedId(expanded ? null : folder.id)}
                  className="w-full p-4 flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-[#F2FAFA] text-[#0D6E6E] flex items-center justify-center shrink-0">
                      <FolderOpen className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm sm:text-base font-semibold text-[#111827] break-words">
                        {folder.name}
                      </div>
                      <div className="text-xs text-[#6B7280] font-mono break-all mt-0.5">
                        {folder.androidPath}
                      </div>
                      <div className="text-xs text-[#4B5563] mt-1 font-mono tabular-nums">
                        {folder.fileCount} files · {folder.totalSizeMb} MB · Synced{' '}
                        {formatRelativeTime(folder.updatedAtMs)}
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 p-1.5 rounded-lg text-[#4B5563]">
                    {expanded ? (
                      <ChevronDown className="w-5 h-5" />
                    ) : (
                      <ChevronRight className="w-5 h-5" />
                    )}
                  </div>
                </button>

                {expanded && (
                  <div className="px-4 pb-4 pt-1 border-t border-[#E5E9F0] space-y-4">
                    {/* Folder Toolbar: Search + File Type Filter Chips */}
                    <div className="pt-3 space-y-3">
                      <div className="flex flex-col sm:flex-row gap-2.5">
                        <div className="relative flex-1">
                          <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="search"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            aria-label={`Search files in ${folder.name}`}
                            placeholder={`Search ${effectiveFiles.length} files in ${folder.name}…`}
                            className="w-full min-h-[42px] pl-9 pr-3 py-2 rounded-xl border border-[#D1D5DB] bg-white text-sm text-[#111827]"
                          />
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-[#4B5563] bg-white border border-[#E5E9F0] rounded-xl px-3 py-2 shrink-0">
                          <HardDrive className="w-3.5 h-3.5 text-[#0D6E6E]" />
                          <span className="font-mono tabular-nums font-medium">
                            {filteredFiles.length} shown /{' '}
                            {Math.max(folder.fileCount, effectiveFiles.length)} total
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                        {[
                          { id: 'all' as const, label: `All (${counts.all})` },
                          { id: 'image' as const, label: `Photos (${counts.image})` },
                          { id: 'docs' as const, label: `PDFs & Docs (${counts.docs})` },
                          { id: 'video' as const, label: `Videos (${counts.video})` },
                          { id: 'other' as const, label: `Audio & Other (${counts.other})` },
                        ].map((chip) => (
                          <button
                            key={chip.id}
                            type="button"
                            onClick={() => setKindFilter(chip.id)}
                            className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                              kindFilter === chip.id
                                ? 'bg-[#0D6E6E] text-white'
                                : 'bg-white border border-[#D1D5DB] text-[#374151] hover:bg-[#F3F4F6]'
                            }`}
                          >
                            {chip.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {loadingFiles ? (
                      <div className="py-8 text-center text-xs text-[#6B7280]">
                        Loading files in {folder.name}…
                      </div>
                    ) : effectiveFiles.length === 0 ? (
                      <div className="py-6 text-center space-y-1.5 bg-white rounded-xl border border-[#E5E9F0] p-4">
                        <p className="text-sm font-medium text-[#111827]">
                          No files synced in this folder yet
                        </p>
                        <p className="text-xs text-[#6B7280]">
                          On the child device, tap{' '}
                          <strong>Share Folder → Select Files from Phone</strong> to upload viewable
                          photos, playable videos, audio, and PDFs.
                        </p>
                      </div>
                    ) : filteredFiles.length === 0 ? (
                      <div className="py-6 text-center text-xs text-[#6B7280] bg-white rounded-xl border border-[#E5E9F0]">
                        No files match your filter or search.
                      </div>
                    ) : (
                      <>
                        {/* Clickable Photo Gallery Grid for Viewable Images */}
                        {previewablePhotos.length > 0 && (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold text-[#111827] inline-flex items-center gap-1.5">
                                <ImageIcon className="w-3.5 h-3.5 text-[#0D6E6E]" />
                                Viewable Photos ({previewablePhotos.length}) — Tap to Open
                              </span>
                            </div>
                            <div
                              data-testid="folder-photo-grid"
                              className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5"
                            >
                              {previewablePhotos.slice(0, 36).map((photo) => (
                                <button
                                  key={photo.id}
                                  type="button"
                                  onClick={() => setViewingFile(photo)}
                                  aria-label={`Open photo ${photo.name}`}
                                  className="group relative rounded-xl overflow-hidden border border-[#E5E9F0] bg-white hover:border-[#0D6E6E] text-left transition-all cursor-pointer"
                                >
                                  <div className="aspect-[4/3] bg-[#F3F4F6] overflow-hidden">
                                    <img
                                      src={photo.previewDataUrl}
                                      alt={photo.name}
                                      loading="lazy"
                                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform"
                                    />
                                  </div>
                                  <div className="p-2 space-y-0.5">
                                    <div className="text-xs font-medium text-[#111827] line-clamp-2 break-words leading-snug">
                                      {photo.name}
                                    </div>
                                    <div className="text-[10px] text-[#6B7280] font-mono tabular-nums">
                                      {photo.sizeBytes > 0 ? formatFileSize(photo.sizeBytes) : 'Photo'}
                                    </div>
                                  </div>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Full Readable File List */}
                        <div className="space-y-2">
                          <div className="text-xs font-semibold text-[#374151]">
                            All Files ({filteredFiles.length})
                          </div>
                          <ul
                            data-testid="folder-files-list"
                            className="divide-y divide-[#E5E9F0] bg-white rounded-xl border border-[#E5E9F0] overflow-hidden"
                          >
                            {displayedListFiles.map((file) => {
                              const canOpen = isPlayableOrOpenable(file);
                              const hasThumb =
                                Boolean(file.previewDataUrl) &&
                                (file.fileKind === 'image' ||
                                  (file.fileKind === 'video' &&
                                    file.previewDataUrl.startsWith('data:image/')));

                              return (
                                <li
                                  key={file.id}
                                  className="p-3.5 flex items-start justify-between gap-3 hover:bg-[#F9FAFB] transition-colors"
                                >
                                  <div className="flex items-start gap-3 min-w-0 flex-1">
                                    {hasThumb ? (
                                      <button
                                        type="button"
                                        onClick={() => setViewingFile(file)}
                                        aria-label={`Open ${file.name}`}
                                        className="relative w-12 h-12 rounded-lg overflow-hidden border border-[#E5E9F0] shrink-0 bg-[#111827] cursor-pointer"
                                      >
                                        <img
                                          src={file.previewDataUrl}
                                          alt={file.name}
                                          className="w-full h-full object-cover"
                                        />
                                        {file.fileKind === 'video' && (
                                          <span className="absolute inset-0 bg-black/35 flex items-center justify-center text-white">
                                            <Play className="w-4 h-4 fill-current" />
                                          </span>
                                        )}
                                      </button>
                                    ) : (
                                      <div className="w-10 h-10 rounded-lg bg-[#F7F8FA] border border-[#E5E9F0] flex items-center justify-center shrink-0">
                                        <FileKindIcon kind={file.fileKind} className="w-4 h-4" />
                                      </div>
                                    )}

                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="text-sm font-medium text-[#111827] break-words leading-snug">
                                        {file.name}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#6B7280]">
                                        <span className="font-semibold text-[#374151]">
                                          {getFileKindLabel(file.fileKind)}
                                        </span>
                                        {file.sizeBytes > 0 && (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span className="font-mono tabular-nums">
                                              {formatFileSize(file.sizeBytes)}
                                            </span>
                                          </>
                                        )}
                                        {file.relativePath && file.relativePath !== file.name && (
                                          <>
                                            <span aria-hidden="true">·</span>
                                            <span className="font-mono break-all">
                                              {file.relativePath}
                                            </span>
                                          </>
                                        )}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="shrink-0 flex items-center gap-1.5">
                                    {canOpen ? (
                                      <button
                                        type="button"
                                        onClick={() => setViewingFile(file)}
                                        className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                                      >
                                        {file.fileKind === 'video' || file.fileKind === 'audio' ? (
                                          <>
                                            <Play className="w-3.5 h-3.5 fill-current" />
                                            Play
                                          </>
                                        ) : file.fileKind === 'pdf' ? (
                                          <>
                                            <FileText className="w-3.5 h-3.5" />
                                            Open PDF
                                          </>
                                        ) : (
                                          <>
                                            <Eye className="w-3.5 h-3.5" />
                                            Open
                                          </>
                                        )}
                                      </button>
                                    ) : (
                                      <span
                                        title="Re-share this folder on the child phone to upload playable media (videos/audio up to 14 MB, PDFs up to 12 MB)"
                                        className="text-[11px] font-medium text-[#6B7280] bg-[#F3F4F6] px-2.5 py-1 rounded-lg whitespace-nowrap"
                                      >
                                        {file.sizeBytes > 14 * 1024 * 1024 ? 'Over 14 MB' : 'Re-share to View'}
                                      </span>
                                    )}
                                  </div>
                                </li>
                              );
                            })}
                          </ul>

                          {filteredFiles.length > visibleLimit && (
                            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                              <button
                                type="button"
                                onClick={() => setVisibleLimit((prev) => prev + 60)}
                                className="min-h-[40px] px-4 py-2 rounded-xl border border-[#D1D5DB] bg-white text-xs font-semibold text-[#111827] hover:bg-[#F3F4F6] cursor-pointer"
                              >
                                Load More ({filteredFiles.length - visibleLimit} remaining)
                              </button>
                              <button
                                type="button"
                                onClick={() => setVisibleLimit(filteredFiles.length)}
                                className="min-h-[40px] px-4 py-2 rounded-xl border border-[#0D6E6E]/30 bg-[#F2FAFA] text-xs font-semibold text-[#0D6E6E] hover:bg-[#E6F4F4] cursor-pointer"
                              >
                                Show All {filteredFiles.length} Files
                              </button>
                            </div>
                          )}

                          {effectiveFiles.some((f) => !isPlayableOrOpenable(f)) && (
                            <p className="text-[11px] text-[#6B7280] pt-1">
                              Files synced before today show <strong>Re-share to View</strong>.
                              Re-share the folder once on {session.childLabel} to enable full
                              in-app Video playback, Audio player, HD Photos, and PDF opening (up to
                              14 MB per file).
                            </p>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Full-Screen Photo, Video, Audio & PDF Viewer Lightbox Modal */}
      {viewingFile && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="file-viewer-title"
          data-testid="folder-file-lightbox"
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
        >
          <div className="max-w-3xl w-full bg-white rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
            <div className="px-4 sm:px-5 py-3.5 border-b border-[#E5E9F0] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3
                  id="file-viewer-title"
                  className="text-sm sm:text-base font-bold text-[#111827] break-words"
                >
                  {viewingFile.name}
                </h3>
                <p className="text-xs text-[#6B7280] font-mono">
                  {getFileKindLabel(viewingFile.fileKind)}
                  {viewingFile.sizeBytes > 0 ? ` · ${formatFileSize(viewingFile.sizeBytes)}` : ''}
                  {viewingFile.relativePath ? ` · ${viewingFile.relativePath}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingFile(null)}
                aria-label="Close file viewer"
                className="min-h-[38px] min-w-[38px] rounded-xl bg-[#F3F4F6] text-[#111827] hover:bg-[#E5E7EB] inline-flex items-center justify-center shrink-0 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-auto bg-[#0F172A] flex items-center justify-center p-4 min-h-[260px]">
              {loadingMedia ? (
                <div className="text-center text-white space-y-3 py-10">
                  <Loader2 className="w-8 h-8 animate-spin text-[#5EEAD4] mx-auto" />
                  <p className="text-sm font-semibold">
                    Loading {getFileKindLabel(viewingFile.fileKind)} from cloud…
                  </p>
                  <p className="text-xs text-[#94A3B8]">
                    Reassembling {viewingFile.chunkCount ?? 1} encrypted chunks
                  </p>
                </div>
              ) : mediaLoadError ? (
                <div className="text-center text-white space-y-2 p-6">
                  <p className="text-sm font-semibold text-red-300">Could not load media</p>
                  <p className="text-xs text-[#CBD5E1]">{mediaLoadError}</p>
                </div>
              ) : viewingFile.fileKind === 'image' && effectiveMediaSrc ? (
                <img
                  src={effectiveMediaSrc}
                  alt={viewingFile.name}
                  className="max-w-full max-h-[65vh] object-contain rounded-lg bg-white"
                />
              ) : isVideoFile && hasPlayableVideo && effectiveMediaSrc ? (
                <video
                  controls
                  playsInline
                  autoPlay
                  src={effectiveMediaSrc}
                  poster={
                    viewingFile.previewDataUrl.startsWith('data:image/')
                      ? viewingFile.previewDataUrl
                      : undefined
                  }
                  className="w-full max-h-[65vh] rounded-xl bg-black"
                />
              ) : isVideoFile && viewingFile.previewDataUrl.startsWith('data:image/') ? (
                <div className="text-center space-y-3">
                  <img
                    src={viewingFile.previewDataUrl}
                    alt={viewingFile.name}
                    className="max-w-full max-h-[52vh] object-contain rounded-lg mx-auto"
                  />
                  <p className="text-xs text-[#CBD5E1]">
                    Video preview frame captured (original video is over 14 MB cloud play limit).
                  </p>
                </div>
              ) : isAudioFile && effectiveMediaSrc ? (
                <div className="w-full max-w-md bg-[#1E293B] border border-[#334155] rounded-2xl p-6 text-center space-y-4">
                  <div className="w-14 h-14 rounded-2xl bg-[#0D6E6E]/25 text-[#5EEAD4] flex items-center justify-center mx-auto">
                    <FileAudio className="w-7 h-7" />
                  </div>
                  <p className="text-sm font-semibold text-white break-words">{viewingFile.name}</p>
                  <audio controls autoPlay src={effectiveMediaSrc} className="w-full" />
                </div>
              ) : viewingTextPreview !== null ? (
                <pre className="w-full max-h-[60vh] overflow-auto bg-white text-[#111827] p-4 rounded-xl text-xs sm:text-sm font-mono whitespace-pre-wrap break-words">
                  {viewingTextPreview}
                </pre>
              ) : isPdfFile && effectiveMediaSrc ? (
                <div className="w-full space-y-3">
                  <iframe
                    title={viewingFile.name}
                    src={effectiveMediaSrc}
                    className="w-full h-[58vh] bg-white rounded-xl"
                  />
                  <p className="text-[11px] text-center text-[#CBD5E1]">
                    On Android phones, tap <strong>Open / Save on Phone</strong> below if the
                    built-in PDF viewer prefers native full-screen viewing.
                  </p>
                </div>
              ) : (
                <div className="text-center text-white space-y-2 p-6">
                  <FileText className="w-10 h-10 mx-auto text-teal-300" />
                  <p className="text-sm font-semibold">File ready to open &amp; download</p>
                  <p className="text-xs text-gray-300">
                    Tap Save / Open on Phone below to launch this file in your phone&rsquo;s native
                    viewer.
                  </p>
                </div>
              )}
            </div>

            <div className="px-4 sm:px-5 py-3.5 border-t border-[#E5E9F0] bg-white flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-[#6B7280]">Shared from {session.childLabel}</span>
              <div className="flex flex-wrap items-center gap-2">
                {effectiveMediaSrc && !loadingMedia && (
                  <>
                    <a
                      href={effectiveMediaSrc}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#0D6E6E]/30 bg-[#F2FAFA] text-[#0D6E6E] text-xs font-semibold hover:bg-[#E6F4F4] inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <ExternalLink className="w-4 h-4" />
                      Open Full Tab
                    </a>
                    <a
                      href={effectiveMediaSrc}
                      download={viewingFile.name}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Download className="w-4 h-4" />
                      Save / Open on Phone
                    </a>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setViewingFile(null)}
                  className="min-h-[40px] px-4 py-2 rounded-xl border border-[#D1D5DB] text-xs font-semibold text-[#374151] hover:bg-[#F3F4F6] cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
