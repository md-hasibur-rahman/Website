import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  FileArchive,
  FileAudio,
  FileBox,
  FileText,
  Film,
  FolderUp,
  Image as ImageIcon,
  Plus,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import type { AlbumItem, DefaultProviderSetting, UploadQueueItem } from '../lib/types';
import {
  DESTINATION_LABELS,
  detectRecommendedDestination,
  formatBytes,
  formatDuration,
  getFileExtBadge,
  isMediaFile,
} from '../lib/format';

export interface StagedUploadFile {
  id: string;
  file: File;
  providerId: DefaultProviderSetting;
  selected: boolean;
  kind: 'media' | 'file';
}

type UploadMode = 'choose' | 'media' | 'files' | 'queue';

function useObjectUrl(file: File | null, enabled: boolean): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file || !enabled) {
      setUrl(null);
      return;
    }
    const created = URL.createObjectURL(file);
    setUrl(created);
    return () => {
      URL.revokeObjectURL(created);
    };
  }, [file, enabled]);
  return url;
}

function MediaTile({
  item,
  onToggle,
  onRemove,
}: {
  item: StagedUploadFile;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const isVideo =
    item.file.type.startsWith('video/') ||
    /\.(mp4|mkv|mov|webm|avi|m4v|3gp)$/i.test(item.file.name);
  const previewUrl = useObjectUrl(item.file, true);
  const [duration, setDuration] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  return (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.88 }}
      transition={{ duration: 0.16 }}
      className="relative aspect-square group select-none"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={item.selected}
        aria-label={`${item.selected ? 'Deselect' : 'Select'} ${item.file.name}`}
        className={`relative w-full h-full rounded-2xl overflow-hidden bg-[var(--ff-surface-2)] cursor-pointer transition-all duration-150 ${
          item.selected
            ? 'scale-[0.94] ring-2 ring-[var(--ff-text)] ring-offset-2 ring-offset-[var(--ff-bg)]'
            : 'ring-1 ring-[var(--ff-border)] hover:ring-[var(--ff-muted)]'
        }`}
      >
        {previewUrl && !failed ? (
          isVideo ? (
            <video
              src={previewUrl}
              muted
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => {
                const dur = e.currentTarget.duration;
                if (Number.isFinite(dur) && dur > 0) setDuration(dur);
              }}
              onError={() => setFailed(true)}
              className="w-full h-full object-cover pointer-events-none"
            />
          ) : (
            <img
              src={previewUrl}
              alt={item.file.name}
              onError={() => setFailed(true)}
              className="w-full h-full object-cover pointer-events-none"
            />
          )
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-[var(--ff-muted)] p-2">
            {isVideo ? <Film className="w-6 h-6 mb-1" /> : <ImageIcon className="w-6 h-6 mb-1" />}
            <span className="text-[10px] font-medium truncate max-w-full">
              {getFileExtBadge(item.file.name)}
            </span>
          </div>
        )}

        {/* Bottom gradient + video duration / photo size */}
        <div className="absolute inset-x-0 bottom-0 h-11 bg-gradient-to-t from-black/70 via-black/25 to-transparent flex items-end justify-between px-2 pb-1.5 pointer-events-none">
          {isVideo ? (
            <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-white tabular-nums">
              <Film className="w-3 h-3" />
              {duration ? formatDuration(duration) : 'Video'}
            </span>
          ) : (
            <span className="text-[10px] font-medium text-white/90 tabular-nums">
              {formatBytes(item.file.size)}
            </span>
          )}
        </div>

        {/* Android-style circular checkmark badge (top-right) */}
        <span
          className={`absolute top-2 right-2 w-6 h-6 rounded-full flex items-center justify-center transition-all ${
            item.selected
              ? 'bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] shadow-md'
              : 'bg-black/35 border-[1.75px] border-white/90'
          }`}
        >
          {item.selected && <Check className="w-3.5 h-3.5" strokeWidth={2.75} />}
        </span>
      </button>

      {/* Remove button (top-left, subtle on mobile, hover on desktop) */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        aria-label={`Remove ${item.file.name}`}
        className="absolute top-1.5 left-1.5 w-6 h-6 rounded-full bg-black/55 text-white flex items-center justify-center opacity-85 md:opacity-0 md:group-hover:opacity-100 transition-opacity cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </motion.div>
  );
}

function FileTypeBadge({ fileName, mimeType }: { fileName: string; mimeType: string }) {
  const ext = getFileExtBadge(fileName);
  const lower = ext.toLowerCase();
  const isApk = ['apk', 'aab', 'exe', 'msi', 'dmg', 'deb', 'ipa'].includes(lower);
  const isArchive = ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'iso'].includes(lower);
  const isAudio =
    mimeType.startsWith('audio/') || ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'].includes(lower);
  const isDoc = mimeType === 'application/pdf' || ['pdf', 'doc', 'docx', 'txt', 'md', 'csv'].includes(lower);

  const colorClass = isApk
    ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
    : isArchive
      ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/20'
      : isAudio
        ? 'bg-sky-500/12 text-sky-600 dark:text-sky-400 border-sky-500/20'
        : isDoc
          ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/20'
          : 'bg-[var(--ff-surface-2)] text-[var(--ff-muted)] border-[var(--ff-border)]';

  return (
    <div
      className={`w-10 h-10 rounded-xl border flex flex-col items-center justify-center shrink-0 ${colorClass}`}
    >
      {isApk ? (
        <FileBox className="w-4 h-4" />
      ) : isArchive ? (
        <FileArchive className="w-4 h-4" />
      ) : isAudio ? (
        <FileAudio className="w-4 h-4" />
      ) : (
        <FileText className="w-4 h-4" />
      )}
      <span className="text-[8.5px] font-semibold tracking-wide leading-none mt-0.5">{ext}</span>
    </div>
  );
}

function QueueItemThumb({ file }: { file: File }) {
  const media = isMediaFile(file);
  const isVideo =
    file.type.startsWith('video/') || /\.(mp4|mkv|mov|webm|avi|m4v|3gp)$/i.test(file.name);
  const previewUrl = useObjectUrl(file, media);
  const [failed, setFailed] = useState(false);

  if (!media || !previewUrl || failed) {
    return <FileTypeBadge fileName={file.name} mimeType={file.type} />;
  }
  return (
    <div className="w-10 h-10 rounded-xl overflow-hidden bg-[var(--ff-surface-2)] shrink-0 border border-[var(--ff-border)]">
      {isVideo ? (
        <video
          src={previewUrl}
          muted
          playsInline
          preload="metadata"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <img
          src={previewUrl}
          alt=""
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      )}
    </div>
  );
}

export function UploadManager({
  open,
  onOpen,
  onClose,
  queue,
  stagedFiles,
  albums,
  selectedProvider,
  selectedAlbumId,
  githubRepoConfigured,
  onProviderChange,
  onAlbumChange,
  onStageFiles,
  onToggleStagedSelect,
  onSetAllStagedSelect,
  onUpdateStagedProvider,
  onApplyKindStagedProvider,
  onRemoveStagedFile,
  onConfirmStagedUpload,
  onClearStagedKind,
  onCancelItem,
  onRetryItem,
  onClearCompleted,
  dragActive,
}: {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  queue: UploadQueueItem[];
  stagedFiles: StagedUploadFile[];
  albums: AlbumItem[];
  selectedProvider: DefaultProviderSetting;
  selectedAlbumId: string;
  githubRepoConfigured: boolean;
  onProviderChange: (p: DefaultProviderSetting) => void;
  onAlbumChange: (id: string) => void;
  onStageFiles: (files: File[], kind: 'media' | 'file') => boolean;
  onToggleStagedSelect: (id: string) => void;
  onSetAllStagedSelect: (kind: 'media' | 'file', selected: boolean) => void;
  onUpdateStagedProvider: (id: string, providerId: DefaultProviderSetting) => void;
  onApplyKindStagedProvider: (kind: 'media' | 'file', providerId: DefaultProviderSetting) => void;
  onRemoveStagedFile: (id: string) => void;
  onConfirmStagedUpload: (kind: 'media' | 'file') => void;
  onClearStagedKind: (kind: 'media' | 'file') => void;
  onCancelItem: (id: string) => void;
  onRetryItem: (id: string) => void;
  onClearCompleted: () => void;
  dragActive: boolean;
}) {
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<UploadMode>('choose');

  const mediaItems = useMemo(() => stagedFiles.filter((s) => s.kind === 'media'), [stagedFiles]);
  const fileItems = useMemo(() => stagedFiles.filter((s) => s.kind === 'file'), [stagedFiles]);

  const selectedMediaCount = mediaItems.filter((s) => s.selected).length;
  const selectedFileCount = fileItems.filter((s) => s.selected).length;

  const activeCount = queue.filter(
    (q) => q.status === 'uploading' || q.status === 'queued' || q.status === 'processing',
  ).length;
  const failedCount = queue.filter((q) => q.status === 'failed').length;
  const completedCount = queue.filter((q) => q.status === 'completed').length;

  // Automatically navigate into the right dedicated mode when files are dropped or staged
  const prevMediaLen = useRef(0);
  const prevFileLen = useRef(0);
  useEffect(() => {
    if (mediaItems.length > prevMediaLen.current && open) {
      setMode('media');
    } else if (fileItems.length > prevFileLen.current && open) {
      setMode('files');
    }
    prevMediaLen.current = mediaItems.length;
    prevFileLen.current = fileItems.length;
  }, [mediaItems.length, fileItems.length, open]);

  // If user opens drawer and there are active uploads (and nothing staged), jump cleanly to queue
  useEffect(() => {
    if (!open) return;
    if (mode === 'choose' && stagedFiles.length === 0 && activeCount > 0) {
      setMode('queue');
    }
  }, [open]);

  const quickDestinations: Array<{ id: DefaultProviderSetting; label: string }> = [
    { id: 'auto', label: 'Auto' },
    { id: 'telegram', label: 'Telegram' },
    { id: 'github', label: 'GitHub' },
    { id: 'local', label: 'Local' },
  ];

  const handleConfirm = (kind: 'media' | 'file') => {
    onConfirmStagedUpload(kind);
    setMode('queue');
  };

  const activeList = mode === 'media' ? mediaItems : fileItems;
  const anyGitHubSelected =
    activeList.some(
      (i) =>
        i.selected &&
        (i.providerId === 'github' ||
          i.providerId === 'github_oauth' ||
          i.providerId === 'github_pat' ||
          (i.providerId === 'auto' &&
            detectRecommendedDestination(i.file.name, i.file.type).target === 'github')),
    ) && !githubRepoConfigured;

  return (
    <>
      {/* Dedicated hidden inputs */}
      <input
        ref={mediaInputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) {
            const staged = onStageFiles(picked, 'media');
            setMode(staged ? 'media' : 'queue');
          }
          e.target.value = '';
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) {
            const staged = onStageFiles(picked, 'file');
            setMode(staged ? 'files' : 'queue');
          }
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) {
            const staged = onStageFiles(picked, 'file');
            setMode(staged ? 'files' : 'queue');
          }
          e.target.value = '';
        }}
      />

      {/* Full-window drag overlay */}
      <AnimatePresence>
        {dragActive && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-6 pointer-events-none"
          >
            <div className="w-full max-w-md rounded-3xl border-2 border-dashed border-white/60 p-10 text-center text-white">
              <Upload className="w-8 h-8 mx-auto mb-3" />
              <div className="text-lg font-semibold">Drop to upload</div>
              <div className="text-[13px] text-zinc-300 mt-1">
                Photos &amp; videos open in the media picker · Files &amp; APKs open in the file uploader
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Floating Upload Button */}
      <motion.button
        type="button"
        whileHover={{ scale: 1.04 }}
        whileTap={{ scale: 0.94 }}
        onClick={() => {
          onOpen();
          if (mediaItems.length > 0 && fileItems.length === 0) setMode('media');
          else if (fileItems.length > 0 && mediaItems.length === 0) setMode('files');
          else if (activeCount > 0) setMode('queue');
          else setMode('choose');
        }}
        aria-label="Open uploader"
        className="fixed right-5 bottom-[76px] md:bottom-6 md:right-6 z-40 h-13 min-w-[52px] px-4 rounded-full bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] shadow-lg shadow-black/25 flex items-center justify-center gap-2 font-medium text-[13px] cursor-pointer"
      >
        <Upload className="w-5 h-5" strokeWidth={2} />
        {(activeCount > 0 || stagedFiles.length > 0 || failedCount > 0) && (
          <span className="font-mono tabular-nums">
            {activeCount || stagedFiles.length || failedCount}
          </span>
        )}
      </motion.button>

      {/* Modern Bottom Sheet / Floating Panel */}
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end md:items-center md:justify-center p-0 md:p-6"
            onClick={onClose}
          >
            <motion.div
              initial={{ opacity: 0, y: 48 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 40 }}
              transition={{ type: 'spring', stiffness: 360, damping: 32 }}
              onClick={(e) => e.stopPropagation()}
              className={`w-full ${
                mode === 'media' ? 'md:max-w-2xl' : 'md:max-w-xl'
              } max-h-[88vh] bg-[var(--ff-bg)] text-[var(--ff-text)] border border-[var(--ff-border)] rounded-t-[28px] md:rounded-3xl shadow-2xl flex flex-col overflow-hidden`}
            >
              {/* Mobile drag handle */}
              <div className="md:hidden w-10 h-1 rounded-full bg-[var(--ff-border)] mx-auto mt-3 shrink-0" />

              {/* STICKY HEADER */}
              <div className="px-5 py-3.5 border-b border-[var(--ff-border)] flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  {mode !== 'choose' && (
                    <button
                      type="button"
                      onClick={() => setMode('choose')}
                      aria-label="Back to upload options"
                      className="w-8 h-8 -ml-1 rounded-full flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] hover:bg-[var(--ff-surface)] cursor-pointer shrink-0"
                    >
                      <ArrowLeft className="w-4.5 h-4.5" />
                    </button>
                  )}
                  <div className="min-w-0">
                    <h2 className="text-[16px] font-semibold truncate">
                      {mode === 'choose' && 'Upload to FileForge'}
                      {mode === 'media' && 'Photos & Videos'}
                      {mode === 'files' && 'Files & Folders'}
                      {mode === 'queue' && 'Transfers'}
                    </h2>
                    <p className="text-[12px] text-[var(--ff-muted)] truncate">
                      {mode === 'choose' && 'Pick a media gallery or file uploader'}
                      {mode === 'media' &&
                        `${selectedMediaCount} of ${mediaItems.length} selected · Streams via Telegram`}
                      {mode === 'files' &&
                        `${selectedFileCount} of ${fileItems.length} selected · Smart routing enabled`}
                      {mode === 'queue' &&
                        (activeCount > 0
                          ? `${activeCount} uploading now`
                          : failedCount > 0
                            ? `${failedCount} failed · tap retry`
                            : `${completedCount} finished`)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {mode !== 'queue' && queue.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setMode('queue')}
                      className="h-8 px-2.5 rounded-full text-[12px] font-medium bg-[var(--ff-surface)] border border-[var(--ff-border)] hover:bg-[var(--ff-surface-2)] cursor-pointer tabular-nums"
                    >
                      {activeCount > 0 ? `${activeCount} active` : `Queue (${queue.length})`}
                    </button>
                  )}
                  {mode === 'media' && mediaItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        onSetAllStagedSelect('media', selectedMediaCount < mediaItems.length)
                      }
                      className="h-8 px-2.5 rounded-full text-[12px] font-medium text-[var(--ff-muted)] hover:text-[var(--ff-text)] hover:bg-[var(--ff-surface)] cursor-pointer"
                    >
                      {selectedMediaCount < mediaItems.length ? 'Select all' : 'None'}
                    </button>
                  )}
                  {mode === 'queue' && completedCount > 0 && (
                    <button
                      type="button"
                      onClick={onClearCompleted}
                      className="h-8 px-2.5 rounded-full text-[12px] font-medium text-[var(--ff-muted)] hover:text-[var(--ff-text)] hover:bg-[var(--ff-surface)] cursor-pointer"
                    >
                      Clear done
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close uploader"
                    className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] hover:bg-[var(--ff-surface)] cursor-pointer"
                  >
                    <X className="w-4.5 h-4.5" />
                  </button>
                </div>
              </div>

              {/* BODY */}
              <div className="flex-1 overflow-y-auto overscroll-contain">
                {/* 1. CHOOSER HOME */}
                {mode === 'choose' && (
                  <div className="p-5 space-y-3">
                    {/* Dedicated Photos & Videos Card (Android Photo Picker flow) */}
                    <button
                      type="button"
                      onClick={() => {
                        if (mediaItems.length > 0) setMode('media');
                        else mediaInputRef.current?.click();
                      }}
                      className="w-full p-4 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] hover:border-[var(--ff-muted)] active:scale-[0.99] transition-all flex items-center gap-4 text-left cursor-pointer"
                    >
                      <div className="w-12 h-12 rounded-2xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] flex items-center justify-center shrink-0">
                        <ImageIcon className="w-5.5 h-5.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[15px] font-semibold">Photos &amp; Videos</div>
                        <div className="text-[12.5px] text-[var(--ff-muted)] mt-0.5 leading-snug">
                          Visual grid selector · Auto-routes to Telegram for live playback
                        </div>
                      </div>
                      {mediaItems.length > 0 ? (
                        <span className="px-2.5 py-1 rounded-full bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[11.5px] font-mono tabular-nums shrink-0">
                          {mediaItems.length}
                        </span>
                      ) : (
                        <ChevronRight className="w-4.5 h-4.5 text-[var(--ff-muted)] shrink-0" />
                      )}
                    </button>

                    {/* Dedicated Files & APKs Card */}
                    <button
                      type="button"
                      onClick={() => {
                        if (fileItems.length > 0) setMode('files');
                        else fileInputRef.current?.click();
                      }}
                      className="w-full p-4 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] hover:border-[var(--ff-muted)] active:scale-[0.99] transition-all flex items-center gap-4 text-left cursor-pointer"
                    >
                      <div className="w-12 h-12 rounded-2xl bg-[var(--ff-surface-2)] border border-[var(--ff-border)] text-[var(--ff-text)] flex items-center justify-center shrink-0">
                        <FileBox className="w-5.5 h-5.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[15px] font-semibold">Files &amp; APKs</div>
                        <div className="text-[12.5px] text-[var(--ff-muted)] mt-0.5 leading-snug">
                          APKs, documents, PDFs, audio &amp; archives in a separate uploader
                        </div>
                      </div>
                      {fileItems.length > 0 ? (
                        <span className="px-2.5 py-1 rounded-full bg-[var(--ff-surface-2)] border border-[var(--ff-border)] text-[11.5px] font-mono tabular-nums shrink-0">
                          {fileItems.length}
                        </span>
                      ) : (
                        <ChevronRight className="w-4.5 h-4.5 text-[var(--ff-muted)] shrink-0" />
                      )}
                    </button>

                    {/* Dedicated Folder Upload Row */}
                    <button
                      type="button"
                      onClick={() => folderInputRef.current?.click()}
                      className="w-full px-4 py-3.5 rounded-2xl border border-dashed border-[var(--ff-border)] hover:bg-[var(--ff-surface)] transition-colors flex items-center gap-3.5 text-left cursor-pointer"
                    >
                      <FolderUp className="w-5 h-5 text-[var(--ff-muted)] shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13.5px] font-medium">Upload a folder</div>
                        <div className="text-[12px] text-[var(--ff-muted)]">
                          Select multiple files inside a folder at once
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[var(--ff-muted)] shrink-0" />
                    </button>

                    {/* Compact queue summary if transfers exist */}
                    {queue.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setMode('queue')}
                        className="w-full mt-2 px-4 py-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] flex items-center justify-between text-[13px] cursor-pointer"
                      >
                        <span className="font-medium">
                          {activeCount > 0
                            ? `${activeCount} transfer${activeCount === 1 ? '' : 's'} in progress`
                            : failedCount > 0
                              ? `${failedCount} upload${failedCount === 1 ? '' : 's'} failed`
                              : `${completedCount} upload${completedCount === 1 ? '' : 's'} completed`}
                        </span>
                        <span className="text-[var(--ff-muted)] text-[12px]">View</span>
                      </button>
                    )}
                  </div>
                )}

                {/* 2. MODERN ANDROID-STYLE MEDIA PICKER GRID */}
                {mode === 'media' && (
                  <div className="p-4">
                    <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                      {/* In-grid "+ Add more" tile */}
                      <button
                        type="button"
                        onClick={() => mediaInputRef.current?.click()}
                        className="aspect-square rounded-2xl border-2 border-dashed border-[var(--ff-border)] bg-[var(--ff-surface)] hover:border-[var(--ff-muted)] active:scale-95 transition-all flex flex-col items-center justify-center gap-1.5 text-[var(--ff-muted)] hover:text-[var(--ff-text)] cursor-pointer"
                      >
                        <Plus className="w-6 h-6" />
                        <span className="text-[11.5px] font-medium">Add media</span>
                      </button>

                      <AnimatePresence initial={false}>
                        {mediaItems.map((item) => (
                          <MediaTile
                            key={item.id}
                            item={item}
                            onToggle={() => onToggleStagedSelect(item.id)}
                            onRemove={() => onRemoveStagedFile(item.id)}
                          />
                        ))}
                      </AnimatePresence>
                    </div>

                    {mediaItems.length === 0 && (
                      <div className="text-center py-8 space-y-3">
                        <p className="text-[13px] text-[var(--ff-muted)]">
                          Tap <strong>Add media</strong> to pick photos or videos from your device.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* 3. SEPARATE DEDICATED FILE & FOLDER UPLOADER */}
                {mode === 'files' && (
                  <div className="p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex-1 min-h-[40px] px-3.5 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] hover:border-[var(--ff-muted)] text-[13px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Add files</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => folderInputRef.current?.click()}
                        className="min-h-[40px] px-3.5 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] hover:border-[var(--ff-muted)] text-[13px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <FolderUp className="w-4 h-4" />
                        <span>Folder</span>
                      </button>
                    </div>

                    {fileItems.length === 0 ? (
                      <div className="py-10 text-center text-[13px] text-[var(--ff-muted)]">
                        Choose APKs, PDFs, archives, documents, audio, or a folder to upload.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {fileItems.map((item) => {
                          const rec = detectRecommendedDestination(item.file.name, item.file.type);
                          const relPath =
                            (item.file as File & { webkitRelativePath?: string })
                              .webkitRelativePath || '';
                          return (
                            <div
                              key={item.id}
                              className={`p-3 rounded-2xl border transition-colors flex items-center gap-3 ${
                                item.selected
                                  ? 'bg-[var(--ff-surface)] border-[var(--ff-border)]'
                                  : 'bg-transparent border-[var(--ff-border)] opacity-55'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => onToggleStagedSelect(item.id)}
                                aria-pressed={item.selected}
                                aria-label={`${item.selected ? 'Deselect' : 'Select'} ${item.file.name}`}
                                className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                                  item.selected
                                    ? 'bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)]'
                                    : 'border border-[var(--ff-muted)]'
                                }`}
                              >
                                {item.selected && <Check className="w-3.5 h-3.5" strokeWidth={2.75} />}
                              </button>

                              <FileTypeBadge fileName={item.file.name} mimeType={item.file.type} />

                              <div className="min-w-0 flex-1">
                                <div className="text-[13px] font-medium truncate">
                                  {item.file.name}
                                </div>
                                <div className="text-[11.5px] text-[var(--ff-muted)] truncate tabular-nums">
                                  {formatBytes(item.file.size)}
                                  {relPath && relPath.includes('/') ? ` · ${relPath}` : ` · ${rec.reason}`}
                                </div>
                              </div>

                              <select
                                aria-label={`Destination for ${item.file.name}`}
                                value={item.providerId}
                                onChange={(e) =>
                                  onUpdateStagedProvider(
                                    item.id,
                                    e.target.value as DefaultProviderSetting,
                                  )
                                }
                                className="h-8 px-2 rounded-lg bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[11.5px] cursor-pointer shrink-0"
                              >
                                <option value="auto">Auto ({rec.label})</option>
                                <option value="telegram">Telegram</option>
                                <option value="github">GitHub</option>
                                <option value="local">Local</option>
                              </select>

                              <button
                                type="button"
                                onClick={() => onRemoveStagedFile(item.id)}
                                aria-label={`Remove ${item.file.name}`}
                                className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] cursor-pointer shrink-0"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* 4. LIVE TRANSFERS QUEUE */}
                {mode === 'queue' && (
                  <div className="p-4 space-y-2.5">
                    {queue.length === 0 ? (
                      <div className="py-12 text-center space-y-3">
                        <p className="text-[13px] text-[var(--ff-muted)]">No transfers yet.</p>
                        <button
                          type="button"
                          onClick={() => setMode('choose')}
                          className="min-h-[38px] px-4 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium cursor-pointer"
                        >
                          Upload something
                        </button>
                      </div>
                    ) : (
                      queue.map((item) => {
                        const destLabel =
                          item.providerId === 'auto'
                            ? detectRecommendedDestination(item.file.name, item.file.type).label
                            : DESTINATION_LABELS[item.providerId];
                        return (
                          <div
                            key={item.id}
                            className="p-3 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] space-y-2"
                          >
                            <div className="flex items-center gap-3">
                              <QueueItemThumb file={item.file} />
                              <div className="min-w-0 flex-1">
                                <div className="text-[13px] font-medium truncate">
                                  {item.file.name}
                                </div>
                                <div className="text-[11.5px] text-[var(--ff-muted)] tabular-nums mt-0.5 truncate">
                                  {formatBytes(item.file.size)} · {destLabel}
                                  {(item.status === 'uploading' || item.status === 'processing') &&
                                    item.stageMessage && <> · {item.stageMessage}</>}
                                  {item.status === 'uploading' && item.speedBps > 0 && (
                                    <>
                                      {' · '}
                                      {formatBytes(item.speedBps)}/s
                                      {item.etaSec ? ` · ${formatDuration(item.etaSec)} left` : ''}
                                    </>
                                  )}
                                  {item.status === 'completed' && ' · Saved'}
                                  {item.status === 'processing' && !item.stageMessage && ' · Finalizing'}
                                  {item.status === 'cancelled' && ' · Cancelled'}
                                  {item.status === 'queued' && ' · Waiting'}
                                </div>
                              </div>

                              {item.status === 'uploading' || item.status === 'queued' ? (
                                <button
                                  type="button"
                                  onClick={() => onCancelItem(item.id)}
                                  aria-label="Cancel upload"
                                  className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] hover:bg-[var(--ff-surface-2)] cursor-pointer shrink-0"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              ) : item.status === 'failed' || item.status === 'cancelled' ? (
                                <button
                                  type="button"
                                  onClick={() => onRetryItem(item.id)}
                                  aria-label="Retry upload"
                                  className="h-8 px-2.5 rounded-full border border-[var(--ff-border)] text-[12px] font-medium inline-flex items-center gap-1 hover:bg-[var(--ff-surface-2)] cursor-pointer shrink-0"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  <span>Retry</span>
                                </button>
                              ) : item.status === 'completed' ? (
                                <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
                              ) : null}
                            </div>

                            {(item.status === 'uploading' || item.status === 'processing') && (
                              <div className="h-1.5 w-full rounded-full bg-[var(--ff-surface-2)] overflow-hidden">
                                <motion.div
                                  className="h-full bg-[var(--ff-text)] rounded-full"
                                  initial={{ width: 0 }}
                                  animate={{ width: `${Math.max(4, item.progress)}%` }}
                                  transition={{ duration: 0.18 }}
                                />
                              </div>
                            )}

                            {item.error && (
                              <p className="text-[11.5px] text-rose-500 dark:text-rose-400 break-words">
                                {item.error}
                              </p>
                            )}
                            {item.duplicateName && (
                              <p className="text-[11.5px] text-amber-600 dark:text-amber-400">
                                Duplicate checksum matches “{item.duplicateName}”
                              </p>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {/* STICKY FOOTER FOR MEDIA OR FILES MODE (never scrolls off-screen!) */}
              {(mode === 'media' || mode === 'files') && activeList.length > 0 && (
                <div className="px-4 py-3.5 border-t border-[var(--ff-border)] bg-[var(--ff-bg)] space-y-2.5 shrink-0">
                  {/* Destination chips + optional album */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {quickDestinations.map((dest) => {
                      const allMatch = activeList.every((s) => s.providerId === dest.id);
                      return (
                        <button
                          key={dest.id}
                          type="button"
                          onClick={() => {
                            onProviderChange(dest.id);
                            onApplyKindStagedProvider(mode === 'media' ? 'media' : 'file', dest.id);
                          }}
                          className={`h-8 px-3 rounded-full text-[12px] font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                            allMatch
                              ? 'bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] border-transparent'
                              : 'bg-[var(--ff-surface)] border-[var(--ff-border)] hover:border-[var(--ff-muted)]'
                          }`}
                        >
                          {dest.label}
                        </button>
                      );
                    })}
                    {albums.length > 0 && (
                      <select
                        aria-label="Destination album"
                        value={selectedAlbumId}
                        onChange={(e) => onAlbumChange(e.target.value)}
                        className="ml-auto h-8 px-2.5 rounded-full bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[12px] cursor-pointer max-w-[140px]"
                      >
                        <option value="">No album</option>
                        {albums.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {anyGitHubSelected && (
                    <p className="text-[11.5px] text-amber-600 dark:text-amber-400">
                      GitHub is not connected yet — connect GitHub in Settings to store files in
                      Releases automatically (saving to Local Vault for now).
                    </p>
                  )}

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={(mode === 'media' ? selectedMediaCount : selectedFileCount) === 0}
                      onClick={() => handleConfirm(mode === 'media' ? 'media' : 'file')}
                      className="flex-1 min-h-[46px] px-4 rounded-2xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[14px] font-semibold hover:opacity-92 active:scale-[0.99] disabled:opacity-35 transition-all cursor-pointer tabular-nums"
                    >
                      {mode === 'media'
                        ? `Upload ${selectedMediaCount} ${selectedMediaCount === 1 ? 'item' : 'items'}`
                        : `Upload ${selectedFileCount} ${selectedFileCount === 1 ? 'file' : 'files'}`}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClearStagedKind(mode === 'media' ? 'media' : 'file');
                        setMode('choose');
                      }}
                      className="min-h-[46px] px-4 rounded-2xl border border-[var(--ff-border)] text-[13px] font-medium hover:bg-[var(--ff-surface)] cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              )}

              {/* Footer quick button on queue view to upload more */}
              {mode === 'queue' && queue.length > 0 && (
                <div className="px-4 py-3 border-t border-[var(--ff-border)] flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => mediaInputRef.current?.click()}
                    className="flex-1 min-h-[42px] rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] hover:border-[var(--ff-muted)] text-[13px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <ImageIcon className="w-4 h-4" />
                    <span>Add media</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex-1 min-h-[42px] rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] hover:border-[var(--ff-muted)] text-[13px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <FileBox className="w-4 h-4" />
                    <span>Add files</span>
                  </button>
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
