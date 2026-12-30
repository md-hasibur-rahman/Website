import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { ThemeProvider, useTheme } from './contexts/ThemeContext';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { SignInScreen } from './components/SignInScreen';
import { AppShell } from './components/AppShell';
import { GalleryView } from './components/GalleryView';
import { AlbumsView } from './components/AlbumsView';
import { LinksView } from './components/LinksView';
import { SettingsView } from './components/SettingsView';
import { FileInspectorModal } from './components/FileInspectorModal';
import { UploadManager, type StagedUploadFile } from './components/UploadManager';
import {
  bulkFileAction,
  getSettings,
  getStorageProviders,
  listAlbums,
  listFiles,
  listLinks,
  uploadFileWithProgress,
} from './lib/api';
import { isMediaFile } from './lib/format';
import type {
  AlbumItem,
  DefaultProviderSetting,
  FileCategory,
  FileItem,
  FileStats,
  LinkItem,
  NavSection,
  UploadQueueItem,
  UserSettings,
} from './lib/types';

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-[var(--ff-bg)] text-[var(--ff-text)] flex items-center justify-center p-6">
          <div className="max-w-md w-full p-6 rounded-2xl border border-[var(--ff-border)] bg-[var(--ff-surface)] space-y-3">
            <h1 className="text-lg font-semibold">Something went wrong</h1>
            <p className="text-[13px] text-[var(--ff-muted)] break-words">
              {this.state.error.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[40px] px-4 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium cursor-pointer"
            >
              Reload FileForge
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function FileForgeWorkspace() {
  const { user, authReady, idToken } = useAuth();
  const { reducedMotion, setTheme, setReducedMotion } = useTheme();

  const [activeNav, setActiveNav] = useState<NavSection>('gallery');
  const [files, setFiles] = useState<FileItem[]>([]);
  const [stats, setStats] = useState<FileStats | null>(null);
  const [albums, setAlbums] = useState<AlbumItem[]>([]);
  const [links, setLinks] = useState<LinkItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [category, setCategory] = useState<'all' | FileCategory>('all');
  const [albumFilter, setAlbumFilter] = useState<AlbumItem | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest' | 'name' | 'size'>('newest');

  const [selectedFile, setSelectedFile] = useState<FileItem | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Upload manager state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadProvider, setUploadProvider] = useState<DefaultProviderSetting>('auto');
  const [uploadAlbumId, setUploadAlbumId] = useState('');
  const [askOnUpload, setAskOnUpload] = useState(true);
  const [githubRepoConfigured, setGithubRepoConfigured] = useState(false);
  const [stagedFiles, setStagedFiles] = useState<StagedUploadFile[]>([]);
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const dragCounterRef = useRef(0);
  const abortMapRef = useRef<Map<string, () => void>>(new Map());
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 200);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadFiles = useCallback(
    async (pageNum = 1, append = false) => {
      if (!user) return;
      if (append) setLoadingMore(true);
      else setLoadingFiles(true);
      try {
        const res = await listFiles({
          category,
          albumId: albumFilter?.id,
          q: debouncedQuery,
          sort,
          page: pageNum,
          limit: 48,
        });
        setFiles((prev) => (append ? [...prev, ...res.files] : res.files));
        setStats(res.stats);
        setPage(pageNum);
        setHasMore(res.pagination.hasMore);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Unable to load files');
      } finally {
        setLoadingFiles(false);
        setLoadingMore(false);
      }
    },
    [user, category, albumFilter, debouncedQuery, sort, notify],
  );

  const loadMeta = useCallback(async () => {
    if (!user) return;
    try {
      const [albRes, lnkRes, setRes, prvRes] = await Promise.all([
        listAlbums(),
        listLinks(),
        getSettings(),
        getStorageProviders().catch(() => null),
      ]);
      setAlbums(albRes.albums);
      setLinks(lnkRes.links);
      setUploadProvider(setRes.settings.defaultProvider);
      setAskOnUpload(setRes.settings.smartRouting?.askOnUpload ?? true);
      if (setRes.settings.defaultAlbumId) setUploadAlbumId(setRes.settings.defaultAlbumId);
      setTheme(setRes.settings.theme);
      setReducedMotion(setRes.settings.reducedMotion);
      if (prvRes) {
        setGithubRepoConfigured(
          prvRes.accounts.some(
            (a) =>
              (a.providerId === 'github_pat' || a.providerId === 'github_oauth') &&
              a.status === 'connected',
          ),
        );
      }
    } catch {
      // Allow UI to render even if metadata fetch retries
    }
  }, [user, setTheme, setReducedMotion]);

  useEffect(() => {
    if (!user) return;
    void loadMeta();
  }, [user, loadMeta]);

  useEffect(() => {
    if (!user) return;
    void loadFiles(1, false);
  }, [user, loadFiles]);

  // Global Drag & Drop
  useEffect(() => {
    if (!user) return;
    const onEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragCounterRef.current += 1;
      setDragActive(true);
    };
    const onOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
    };
    const onLeave = (e: DragEvent) => {
      e.preventDefault();
      dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
      if (dragCounterRef.current === 0) setDragActive(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragCounterRef.current = 0;
      setDragActive(false);
      const dropped = Array.from(e.dataTransfer?.files ?? []);
      if (dropped.length > 0) {
        const mediaDrop = dropped.filter(isMediaFile);
        const fileDrop = dropped.filter((f) => !isMediaFile(f));
        if (mediaDrop.length > 0) stageOrUploadFiles(mediaDrop, 'media');
        if (fileDrop.length > 0) stageOrUploadFiles(fileDrop, 'file');
        setUploadOpen(true);
      }
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [user, uploadProvider, uploadAlbumId, askOnUpload]);

  const runUpload = async (item: UploadQueueItem) => {
    setQueue((prev) =>
      prev.map((q) => (q.id === item.id ? { ...q, status: 'uploading', progress: 2, error: undefined } : q)),
    );
    try {
      const result = await uploadFileWithProgress({
        file: item.file,
        providerId: item.providerId,
        albumId: item.albumId,
        registerAbort: (abort) => abortMapRef.current.set(item.id, abort),
        onProgress: (pct, speedBps, etaSec, stageMessage) => {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    progress: pct,
                    speedBps,
                    etaSec,
                    stageMessage: stageMessage ?? q.stageMessage,
                    status: pct >= 100 ? 'processing' : 'uploading',
                  }
                : q,
            ),
          );
        },
      });
      abortMapRef.current.delete(item.id);
      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id
            ? {
                ...q,
                status: 'completed',
                progress: 100,
                uploadedFile: result.file,
                duplicateName: result.duplicate?.name ?? null,
              }
            : q,
        ),
      );
      void loadFiles(1, false);
      void listAlbums().then((r) => setAlbums(r.albums)).catch(() => {});
      void listLinks().then((r) => setLinks(r.links)).catch(() => {});
    } catch (err) {
      abortMapRef.current.delete(item.id);
      const msg = err instanceof Error ? err.message : 'Upload failed';
      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id
            ? {
                ...q,
                status: msg === 'Upload cancelled' ? 'cancelled' : 'failed',
                error: msg === 'Upload cancelled' ? undefined : msg,
              }
            : q,
        ),
      );
    }
  };

  const enqueueEntries = (entries: Array<{ file: File; providerId: DefaultProviderSetting }>) => {
    const newItems: UploadQueueItem[] = entries.map((entry, idx) => ({
      id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
      file: entry.file,
      providerId: entry.providerId,
      albumId: uploadAlbumId || albumFilter?.id || null,
      status: 'queued',
      progress: 0,
      speedBps: 0,
      etaSec: null,
    }));
    setQueue((prev) => [...newItems, ...prev]);
    newItems.forEach((item) => {
      void runUpload(item);
    });
  };

  const stageOrUploadFiles = (incoming: File[], kind: 'media' | 'file'): boolean => {
    if (!askOnUpload) {
      enqueueEntries(incoming.map((file) => ({ file, providerId: uploadProvider })));
      return false;
    }
    const staged: StagedUploadFile[] = incoming.map((file, idx) => ({
      id: `stg-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      file,
      providerId: uploadProvider || 'auto',
      selected: true,
      kind,
    }));
    setStagedFiles((prev) => [...prev, ...staged]);
    return true;
  };

  const handleConfirmStagedUpload = (kind: 'media' | 'file') => {
    const batch = stagedFiles
      .filter((s) => s.kind === kind && s.selected)
      .map((s) => ({ file: s.file, providerId: s.providerId }));
    if (batch.length === 0) return;
    setStagedFiles((prev) => prev.filter((s) => s.kind !== kind));
    enqueueEntries(batch);
  };

  const handleCancelItem = (id: string) => {
    abortMapRef.current.get(id)?.();
    abortMapRef.current.delete(id);
  };

  const handleRetryItem = (id: string) => {
    const found = queue.find((q) => q.id === id);
    if (found) void runUpload(found);
  };

  const handleBulkMove = async (ids: string[], targetAlbumId: string | null) => {
    try {
      await bulkFileAction({ action: 'move', fileIds: ids, albumId: targetAlbumId });
      await Promise.all([loadFiles(1, false), listAlbums().then((r) => setAlbums(r.albums))]);
      notify(`Moved ${ids.length} file${ids.length === 1 ? '' : 's'}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Move failed');
    }
  };

  const handleBulkDelete = async (ids: string[]) => {
    try {
      await bulkFileAction({ action: 'delete', fileIds: ids });
      await Promise.all([loadFiles(1, false), listAlbums().then((r) => setAlbums(r.albums))]);
      notify(`Deleted ${ids.length} file${ids.length === 1 ? '' : 's'}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleSettingsChanged = (s: UserSettings) => {
    setUploadProvider(s.defaultProvider);
    setUploadAlbumId(s.defaultAlbumId || '');
    setAskOnUpload(s.smartRouting?.askOnUpload ?? true);
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[var(--ff-bg)] flex items-center justify-center">
        <div className="w-6 h-6 rounded-full border-2 border-[var(--ff-border)] border-t-[var(--ff-text)] animate-spin" />
      </div>
    );
  }

  if (!user) {
    return <SignInScreen />;
  }

  return (
    <MotionConfig reducedMotion={reducedMotion ? 'always' : 'user'}>
      <AppShell
        activeNav={activeNav}
        onNavigate={(section) => {
          setActiveNav(section);
          if (section === 'links') void listLinks().then((r) => setLinks(r.links)).catch(() => {});
          if (section === 'albums') void listAlbums().then((r) => setAlbums(r.albums)).catch(() => {});
        }}
        onOpenUpload={() => setUploadOpen(true)}
        stats={stats}
      >
        <AnimatePresence mode="wait">
          <motion.div
            key={activeNav}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          >
            {activeNav === 'gallery' && (
              <GalleryView
                files={files}
                stats={stats}
                albums={albums}
                token={idToken}
                loading={loadingFiles}
                hasMore={hasMore}
                loadingMore={loadingMore}
                category={category}
                albumFilter={albumFilter}
                searchQuery={searchInput}
                sort={sort}
                onCategoryChange={setCategory}
                onClearAlbumFilter={() => setAlbumFilter(null)}
                onSearchChange={setSearchInput}
                onSortChange={setSort}
                onLoadMore={() => void loadFiles(page + 1, true)}
                onSelectFile={setSelectedFile}
                onBulkMove={handleBulkMove}
                onBulkDelete={handleBulkDelete}
                onOpenUpload={() => setUploadOpen(true)}
              />
            )}

            {activeNav === 'albums' && (
              <AlbumsView
                albums={albums}
                token={idToken}
                onOpenAlbum={(album) => {
                  setAlbumFilter(album);
                  setCategory('all');
                  setActiveNav('gallery');
                }}
                onChanged={() => {
                  void listAlbums().then((r) => setAlbums(r.albums));
                  void loadFiles(1, false);
                }}
                onNotify={notify}
              />
            )}

            {activeNav === 'links' && (
              <LinksView
                links={links}
                files={files}
                onChanged={() => void listLinks().then((r) => setLinks(r.links))}
                onNotify={notify}
              />
            )}

            {activeNav === 'settings' && (
              <SettingsView
                albums={albums}
                onSettingsChanged={handleSettingsChanged}
                onNotify={notify}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </AppShell>

      <UploadManager
        open={uploadOpen}
        onOpen={() => setUploadOpen(true)}
        onClose={() => setUploadOpen(false)}
        queue={queue}
        stagedFiles={stagedFiles}
        albums={albums}
        selectedProvider={uploadProvider}
        selectedAlbumId={uploadAlbumId}
        githubRepoConfigured={githubRepoConfigured}
        onProviderChange={setUploadProvider}
        onAlbumChange={setUploadAlbumId}
        onStageFiles={stageOrUploadFiles}
        onToggleStagedSelect={(id) =>
          setStagedFiles((prev) =>
            prev.map((s) => (s.id === id ? { ...s, selected: !s.selected } : s)),
          )
        }
        onSetAllStagedSelect={(kind, selected) =>
          setStagedFiles((prev) => prev.map((s) => (s.kind === kind ? { ...s, selected } : s)))
        }
        onUpdateStagedProvider={(id, providerId) =>
          setStagedFiles((prev) =>
            prev.map((s) => (s.id === id ? { ...s, providerId } : s)),
          )
        }
        onApplyKindStagedProvider={(kind, providerId) =>
          setStagedFiles((prev) =>
            prev.map((s) => (s.kind === kind ? { ...s, providerId } : s)),
          )
        }
        onRemoveStagedFile={(id) =>
          setStagedFiles((prev) => prev.filter((s) => s.id !== id))
        }
        onConfirmStagedUpload={handleConfirmStagedUpload}
        onClearStagedKind={(kind) =>
          setStagedFiles((prev) => prev.filter((s) => s.kind !== kind))
        }
        onCancelItem={handleCancelItem}
        onRetryItem={handleRetryItem}
        onClearCompleted={() => setQueue((prev) => prev.filter((q) => q.status !== 'completed'))}
        dragActive={dragActive}
      />

      <FileInspectorModal
        file={selectedFile}
        albums={albums}
        token={idToken}
        onClose={() => setSelectedFile(null)}
        onChanged={() => {
          void loadFiles(1, false);
          void listAlbums().then((r) => setAlbums(r.albums));
          void listLinks().then((r) => setLinks(r.links));
        }}
        onNotify={notify}
      />

      {/* Toast Notification */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            className="fixed bottom-24 md:bottom-6 left-1/2 -translate-x-1/2 z-[60] px-4 py-2.5 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium shadow-xl whitespace-nowrap max-w-[90vw] truncate"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <FileForgeWorkspace />
        </AuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
