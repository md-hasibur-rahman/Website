import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  Check,
  FolderInput,
  LayoutGrid,
  List,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { AlbumItem, FileCategory, FileItem, FileStats } from '../lib/types';
import { CATEGORY_LABELS, PROVIDER_LABELS, formatBytes, formatRelativeDate } from '../lib/format';
import { FileThumbnail } from './FileGlyph';

const CATEGORIES: Array<'all' | FileCategory> = [
  'all',
  'photos',
  'videos',
  'audio',
  'apps',
  'documents',
  'archives',
  'other',
];

export function GalleryView({
  files,
  stats,
  albums,
  token,
  loading,
  hasMore,
  loadingMore,
  category,
  albumFilter,
  searchQuery,
  sort,
  onCategoryChange,
  onClearAlbumFilter,
  onSearchChange,
  onSortChange,
  onLoadMore,
  onSelectFile,
  onBulkMove,
  onBulkDelete,
  onOpenUpload,
}: {
  files: FileItem[];
  stats: FileStats | null;
  albums: AlbumItem[];
  token: string | null;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  category: 'all' | FileCategory;
  albumFilter: AlbumItem | null;
  searchQuery: string;
  sort: 'newest' | 'oldest' | 'name' | 'size';
  onCategoryChange: (cat: 'all' | FileCategory) => void;
  onClearAlbumFilter: () => void;
  onSearchChange: (q: string) => void;
  onSortChange: (sort: 'newest' | 'oldest' | 'name' | 'size') => void;
  onLoadMore: () => void;
  onSelectFile: (file: FileItem) => void;
  onBulkMove: (ids: string[], albumId: string | null) => Promise<void>;
  onBulkDelete: (ids: string[]) => Promise<void>;
  onOpenUpload: () => void;
}) {
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showMoveMenu, setShowMoveMenu] = useState(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!hasMore || loadingMore || loading) return;
    const el = sentinelRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onLoadMore();
      },
      { rootMargin: '240px' },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasMore, loadingMore, loading, onLoadMore]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const exitSelect = () => {
    setSelectMode(false);
    setSelectedIds([]);
    setShowMoveMenu(false);
  };

  const handleCardClick = (file: FileItem) => {
    if (selectMode) {
      toggleSelect(file.id);
    } else {
      onSelectFile(file);
    }
  };

  return (
    <div className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 pt-5 md:pt-8">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
        <div className="min-w-0">
          {albumFilter && (
            <button
              type="button"
              onClick={onClearAlbumFilter}
              className="inline-flex items-center gap-1.5 text-[13px] text-[var(--ff-muted)] hover:text-[var(--ff-text)] mb-2 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>All albums</span>
            </button>
          )}
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight truncate">
            {albumFilter ? albumFilter.name : 'Gallery'}
          </h1>
          <p className="text-[13px] text-[var(--ff-muted)] mt-1 tabular-nums">
            {stats
              ? `${stats.totalFiles} ${stats.totalFiles === 1 ? 'file' : 'files'} · ${formatBytes(stats.totalBytes)}`
              : 'Loading library'}
          </p>
        </div>

        {/* Search + View Controls */}
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-64 lg:w-72">
            <Search
              className="w-4 h-4 text-[var(--ff-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              strokeWidth={1.7}
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search files, APKs, MIME..."
              className="w-full h-10 pl-9 pr-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[14px] placeholder:text-[var(--ff-muted)] focus:border-[var(--ff-accent)] focus:outline-none transition-colors"
            />
          </div>

          <select
            aria-label="Sort files"
            value={sort}
            onChange={(e) => onSortChange(e.target.value as 'newest' | 'oldest' | 'name' | 'size')}
            className="h-10 px-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[13px] text-[var(--ff-text)] focus:outline-none cursor-pointer shrink-0"
          >
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
            <option value="name">Name</option>
            <option value="size">Largest</option>
          </select>

          <div className="flex items-center p-1 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="Grid view"
              className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                viewMode === 'grid'
                  ? 'bg-[var(--ff-bg)] text-[var(--ff-text)] shadow-sm'
                  : 'text-[var(--ff-muted)] hover:text-[var(--ff-text)]'
              }`}
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              aria-label="List view"
              className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                viewMode === 'list'
                  ? 'bg-[var(--ff-bg)] text-[var(--ff-text)] shadow-sm'
                  : 'text-[var(--ff-muted)] hover:text-[var(--ff-text)]'
              }`}
            >
              <List className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Category Filter Bar + Multi-select toggle */}
      <div className="flex items-center justify-between gap-3 border-b border-[var(--ff-border)] pb-2 mb-6">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
          {CATEGORIES.map((cat) => {
            const active = category === cat;
            const count = stats?.categoryCounts?.[cat] ?? 0;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => onCategoryChange(cat)}
                className={`relative px-3 py-2 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'text-[var(--ff-text)]'
                    : 'text-[var(--ff-muted)] hover:text-[var(--ff-text)]'
                }`}
              >
                <span>{CATEGORY_LABELS[cat]}</span>
                {count > 0 && (
                  <span className="ml-1.5 text-[11px] font-mono opacity-60 tabular-nums">
                    {count}
                  </span>
                )}
                {active && (
                  <motion.span
                    layoutId="gallery-cat-underline"
                    transition={{ type: 'spring', stiffness: 450, damping: 36 }}
                    className="absolute left-2 right-2 -bottom-[9px] h-[2px] bg-[var(--ff-text)] rounded-full"
                  />
                )}
              </button>
            );
          })}
        </div>

        {files.length > 0 && (
          <button
            type="button"
            onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}
            className="text-[13px] font-medium text-[var(--ff-muted)] hover:text-[var(--ff-text)] px-2 py-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {selectMode ? 'Cancel' : 'Select'}
          </button>
        )}
      </div>

      {/* Bulk Action Bar */}
      <AnimatePresence>
        {selectMode && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            className="mb-5 px-4 py-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] flex flex-wrap items-center justify-between gap-3"
          >
            <div className="text-[13px] font-medium tabular-nums">
              {selectedIds.length} selected
            </div>
            <div className="flex items-center gap-2 relative">
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={() => setShowMoveMenu((s) => !s)}
                className="min-h-[36px] px-3 rounded-lg border border-[var(--ff-border)] text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
              >
                <FolderInput className="w-3.5 h-3.5" />
                <span>Move</span>
              </button>
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={async () => {
                  await onBulkDelete(selectedIds);
                  exitSelect();
                }}
                className="min-h-[36px] px-3 rounded-lg border border-rose-500/30 text-rose-500 dark:text-rose-400 text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
              <button
                type="button"
                onClick={exitSelect}
                aria-label="Exit selection"
                className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>

              {showMoveMenu && (
                <div className="absolute right-0 top-11 z-20 w-52 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] shadow-xl p-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      await onBulkMove(selectedIds, null);
                      exitSelect();
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg text-[13px] hover:bg-[var(--ff-surface-2)] cursor-pointer"
                  >
                    Remove from album
                  </button>
                  {albums.map((alb) => (
                    <button
                      key={alb.id}
                      type="button"
                      onClick={async () => {
                        await onBulkMove(selectedIds, alb.id);
                        exitSelect();
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg text-[13px] hover:bg-[var(--ff-surface-2)] truncate cursor-pointer"
                    >
                      {alb.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Loading Skeleton */}
      {loading && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4">
          {Array.from({ length: 12 }).map((_, idx) => (
            <div key={idx} className="space-y-2.5 animate-pulse">
              <div className="aspect-square rounded-2xl bg-[var(--ff-surface-2)]" />
              <div className="h-3.5 w-3/4 rounded bg-[var(--ff-surface-2)]" />
              <div className="h-3 w-1/2 rounded bg-[var(--ff-surface-2)]" />
            </div>
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && files.length === 0 && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="py-20 sm:py-28 flex flex-col items-center justify-center text-center border border-dashed border-[var(--ff-border)] rounded-2xl px-6"
        >
          <div className="w-12 h-12 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] flex items-center justify-center mb-4 text-[var(--ff-muted)]">
            <Upload className="w-5 h-5" strokeWidth={1.6} />
          </div>
          <h2 className="text-[18px] font-semibold mb-1.5">
            {searchQuery || category !== 'all' ? 'No matching files' : 'Your vault is empty'}
          </h2>
          <p className="text-[14px] text-[var(--ff-muted)] max-w-sm mb-6">
            {searchQuery || category !== 'all'
              ? 'Try another search term or switch back to All Files.'
              : 'Drop photos, APKs, videos, PDFs, or archives anywhere on this window to upload and index them automatically.'}
          </p>
          {!searchQuery && category === 'all' && (
            <button
              type="button"
              onClick={onOpenUpload}
              className="min-h-[42px] px-5 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[14px] font-medium inline-flex items-center gap-2 hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              <span>Upload your first file</span>
            </button>
          )}
        </motion.div>
      )}

      {/* Grid View */}
      {!loading && files.length > 0 && viewMode === 'grid' && (
        <motion.div
          layout
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3.5 sm:gap-4"
        >
          <AnimatePresence mode="popLayout">
            {files.map((file, idx) => {
              const selected = selectedIds.includes(file.id);
              const displayName = file.metadata.apk?.appName || file.metadata.title || file.name;
              return (
                <motion.button
                  layout
                  key={file.id}
                  type="button"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={{
                    duration: 0.24,
                    delay: Math.min(idx * 0.02, 0.2),
                    ease: [0.16, 1, 0.3, 1],
                  }}
                  onClick={() => handleCardClick(file)}
                  className={`group text-left flex flex-col gap-2 focus:outline-none cursor-pointer ${
                    selected ? 'opacity-100' : ''
                  }`}
                >
                  <div
                    className={`relative aspect-square w-full rounded-2xl overflow-hidden bg-[var(--ff-surface)] border transition-all duration-200 ${
                      selected
                        ? 'border-[var(--ff-accent)] ring-2 ring-[var(--ff-accent)]/30'
                        : 'border-[var(--ff-border)] group-hover:border-[var(--ff-muted)]/60'
                    }`}
                  >
                    <FileThumbnail
                      file={file}
                      token={token}
                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    />
                    {selectMode && (
                      <span
                        className={`absolute top-2.5 right-2.5 w-6 h-6 rounded-full border flex items-center justify-center transition-colors ${
                          selected
                            ? 'bg-[var(--ff-accent)] border-[var(--ff-accent)] text-white'
                            : 'bg-black/45 border-white/60 text-transparent'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                      </span>
                    )}
                  </div>

                  <div className="px-0.5 min-w-0">
                    <div className="text-[13.5px] font-medium truncate leading-snug">
                      {displayName}
                    </div>
                    <div className="text-[12px] text-[var(--ff-muted)] flex items-center gap-1.5 mt-0.5 truncate tabular-nums">
                      <span>{formatBytes(file.sizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{PROVIDER_LABELS[file.primaryProviderId]}</span>
                    </div>
                  </div>
                </motion.button>
              );
            })}
          </AnimatePresence>
        </motion.div>
      )}

      {/* List View */}
      {!loading && files.length > 0 && viewMode === 'list' && (
        <div className="border-t border-[var(--ff-border)]">
          {files.map((file) => {
            const selected = selectedIds.includes(file.id);
            return (
              <button
                key={file.id}
                type="button"
                onClick={() => handleCardClick(file)}
                className={`w-full flex items-center gap-3.5 py-3 px-2 border-b border-[var(--ff-border)] text-left transition-colors cursor-pointer ${
                  selected ? 'bg-[var(--ff-surface-2)]' : 'hover:bg-[var(--ff-surface)]'
                }`}
              >
                {selectMode && (
                  <span
                    className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
                      selected
                        ? 'bg-[var(--ff-accent)] border-[var(--ff-accent)] text-white'
                        : 'border-[var(--ff-border)]'
                    }`}
                  >
                    {selected && <Check className="w-3 h-3" strokeWidth={2.5} />}
                  </span>
                )}
                <div className="w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-[var(--ff-border)] bg-[var(--ff-surface)]">
                  <FileThumbnail file={file} token={token} compact className="w-full h-full object-cover" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-[14px] font-medium truncate">
                    {file.metadata.apk?.appName || file.metadata.title || file.name}
                  </div>
                  <div className="text-[12px] text-[var(--ff-muted)] flex items-center gap-1.5 mt-0.5 truncate">
                    <span>{file.mimeType}</span>
                    <span aria-hidden="true">·</span>
                    <span>{PROVIDER_LABELS[file.primaryProviderId]}</span>
                  </div>
                </div>
                <div className="hidden sm:block text-[12px] text-[var(--ff-muted)] font-mono tabular-nums whitespace-nowrap">
                  {formatBytes(file.sizeBytes)}
                </div>
                <div className="hidden md:block text-[12px] text-[var(--ff-muted)] w-24 text-right whitespace-nowrap">
                  {formatRelativeDate(file.createdAt)}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Infinite Scroll Sentinel */}
      <div ref={sentinelRef} className="h-10 flex items-center justify-center mt-4">
        {loadingMore && (
          <span className="text-[12px] text-[var(--ff-muted)]">Loading more files...</span>
        )}
      </div>
    </div>
  );
}
