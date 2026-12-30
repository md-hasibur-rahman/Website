import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  RefreshCw,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { AlbumItem, FileItem, LinkItem } from '../lib/types';
import {
  createLink,
  deleteFile,
  getFileDetail,
  rerunFilePreview,
  updateFile,
} from '../lib/api';
import {
  PROVIDER_LABELS,
  copyToClipboard,
  formatBytes,
  formatDuration,
  formatRelativeDate,
} from '../lib/format';
import { FileThumbnail } from './FileGlyph';

export function FileInspectorModal({
  file,
  albums,
  token,
  onClose,
  onChanged,
  onNotify,
}: {
  file: FileItem | null;
  albums: AlbumItem[];
  token: string | null;
  onClose: () => void;
  onChanged: () => void;
  onNotify: (msg: string) => void;
}) {
  const [detail, setDetail] = useState<FileItem | null>(file);
  const [links, setLinks] = useState<LinkItem[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [zoomed, setZoomed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);

  useEffect(() => {
    setDetail(file);
    setNameInput(file?.name ?? '');
    setZoomed(false);
    setRenaming(false);
    if (!file) {
      setLinks([]);
      return;
    }
    void getFileDetail(file.id)
      .then((res) => {
        setDetail(res.file);
        setLinks(res.links);
      })
      .catch(() => {});
  }, [file]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (file) window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [file, onClose]);

  const downloadUrl =
    detail && token
      ? `/api/v1/files/${encodeURIComponent(detail.id)}/download?token=${encodeURIComponent(token)}`
      : '';
  const inlineUrl = downloadUrl ? `${downloadUrl}&inline=1` : '';

  const handleRename = async () => {
    if (!detail || !nameInput.trim()) return;
    setBusy(true);
    try {
      const res = await updateFile(detail.id, { name: nameInput.trim() });
      setDetail(res.file);
      setRenaming(false);
      onChanged();
      onNotify('File renamed');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Rename failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAlbumChange = async (albumId: string) => {
    if (!detail) return;
    try {
      const res = await updateFile(detail.id, { albumId: albumId || null });
      setDetail(res.file);
      onChanged();
      onNotify(albumId ? 'Moved to album' : 'Removed from album');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Move failed');
    }
  };

  const handleRerunPreview = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const res = await rerunFilePreview(detail.id);
      setDetail(res.file);
      onChanged();
      onNotify('Preview metadata refreshed');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Preview extraction failed');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickLink = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const res = await createLink({ fileId: detail.id, mode: 'download' });
      setLinks((prev) => [res.link, ...prev]);
      const fullUrl = `${window.location.origin}/d/${res.link.slug}`;
      await copyToClipboard(fullUrl);
      setCopiedSlug(res.link.slug);
      onNotify('Download link created and copied');
      setTimeout(() => setCopiedSlug(null), 2500);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create link');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      await deleteFile(detail.id);
      onChanged();
      onClose();
      onNotify('File deleted');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatePresence>
      {detail && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-0 md:p-6"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 12 }}
            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full h-full md:h-[min(860px,90vh)] md:max-w-6xl bg-[var(--ff-bg)] text-[var(--ff-text)] md:rounded-2xl border border-[var(--ff-border)] overflow-hidden flex flex-col lg:flex-row"
          >
            {/* Media Viewport */}
            <div className="relative flex-1 bg-[#070709] flex items-center justify-center overflow-auto min-h-[260px] lg:min-h-0">
              <button
                type="button"
                onClick={onClose}
                aria-label="Close viewer"
                className="lg:hidden absolute top-4 right-4 z-10 w-10 h-10 rounded-full bg-black/60 text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>

              {detail.category === 'photos' && inlineUrl ? (
                <div className="relative w-full h-full flex items-center justify-center p-4">
                  <img
                    src={inlineUrl}
                    alt={detail.name}
                    referrerPolicy="no-referrer"
                    onClick={() => setZoomed((z) => !z)}
                    className={`max-w-full max-h-full object-contain transition-transform duration-300 ${
                      zoomed ? 'scale-150 cursor-zoom-out' : 'scale-100 cursor-zoom-in'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setZoomed((z) => !z)}
                    aria-label={zoomed ? 'Zoom out' : 'Zoom in'}
                    className="absolute bottom-4 right-4 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center cursor-pointer"
                  >
                    {zoomed ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
                  </button>
                </div>
              ) : detail.category === 'videos' && inlineUrl ? (
                <video
                  src={inlineUrl}
                  controls
                  playsInline
                  className="max-w-full max-h-full"
                />
              ) : detail.category === 'audio' && inlineUrl ? (
                <div className="w-full max-w-md px-8 flex flex-col items-center gap-6 text-zinc-100">
                  <div className="w-36 h-36 rounded-2xl overflow-hidden border border-zinc-800">
                    <FileThumbnail file={detail} token={token} />
                  </div>
                  <div className="text-center">
                    <div className="font-semibold text-[16px]">
                      {detail.metadata.title || detail.name}
                    </div>
                    {(detail.metadata.artist || detail.metadata.album) && (
                      <div className="text-[13px] text-zinc-400 mt-1">
                        {[detail.metadata.artist, detail.metadata.album].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </div>
                  <audio src={inlineUrl} controls className="w-full" />
                </div>
              ) : detail.metadata.textSnippet ? (
                <div className="w-full h-full p-6 overflow-auto">
                  <pre className="text-[12.5px] leading-relaxed font-mono text-zinc-200 whitespace-pre-wrap break-words bg-zinc-950 border border-zinc-800 rounded-xl p-5">
                    {detail.metadata.textSnippet}
                  </pre>
                </div>
              ) : detail.mimeType === 'application/pdf' && inlineUrl ? (
                <iframe
                  src={inlineUrl}
                  title={detail.name}
                  className="w-full h-full bg-white"
                />
              ) : (
                <div className="flex flex-col items-center gap-4 p-8 text-zinc-200 text-center">
                  <div className="w-28 h-28 rounded-2xl overflow-hidden border border-zinc-800">
                    <FileThumbnail file={detail} token={token} />
                  </div>
                  <div>
                    <div className="font-semibold text-[16px]">
                      {detail.metadata.apk?.appName || detail.name}
                    </div>
                    {detail.metadata.apk?.packageName && (
                      <div className="text-[12px] font-mono text-zinc-400 mt-1">
                        {detail.metadata.apk.packageName}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Details Sidebar */}
            <aside className="w-full lg:w-[370px] shrink-0 border-t lg:border-t-0 lg:border-l border-[var(--ff-border)] bg-[var(--ff-bg)] flex flex-col max-h-[55vh] lg:max-h-none">
              <div className="px-5 py-4 border-b border-[var(--ff-border)] flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  {renaming ? (
                    <div className="flex items-center gap-2">
                      <input
                        value={nameInput}
                        onChange={(e) => setNameInput(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void handleRename()}
                        autoFocus
                        className="flex-1 h-9 px-2.5 rounded-lg bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[14px]"
                      />
                      <button
                        type="button"
                        onClick={() => void handleRename()}
                        disabled={busy}
                        className="h-9 px-3 rounded-lg bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium cursor-pointer"
                      >
                        Save
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setRenaming(true)}
                      className="text-left w-full group cursor-pointer"
                      title="Click to rename"
                    >
                      <h2 className="text-[16px] font-semibold truncate group-hover:underline">
                        {detail.name}
                      </h2>
                    </button>
                  )}
                  <p className="text-[12px] text-[var(--ff-muted)] mt-1 tabular-nums">
                    {formatBytes(detail.sizeBytes)} · {formatRelativeDate(detail.createdAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close inspector"
                  className="hidden lg:flex w-8 h-8 rounded-lg items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] hover:bg-[var(--ff-surface)] cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-[13px]">
                {/* Primary Actions */}
                <div className="grid grid-cols-2 gap-2">
                  <a
                    href={downloadUrl}
                    download={detail.name}
                    className="min-h-[40px] px-3 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] font-medium inline-flex items-center justify-center gap-2 hover:opacity-90 transition-opacity"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download</span>
                  </a>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleQuickLink()}
                    className="min-h-[40px] px-3 rounded-xl border border-[var(--ff-border)] font-medium inline-flex items-center justify-center gap-2 hover:bg-[var(--ff-surface)] transition-colors cursor-pointer"
                  >
                    <Link2 className="w-4 h-4" />
                    <span>Share link</span>
                  </button>
                </div>

                {/* Album assignment */}
                <div>
                  <label className="block text-[12px] text-[var(--ff-muted)] mb-1.5">Album</label>
                  <select
                    value={detail.albumId || ''}
                    onChange={(e) => void handleAlbumChange(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[13px] cursor-pointer"
                  >
                    <option value="">No album</option>
                    {albums.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Duplicate warning */}
                {detail.statusMessage && (
                  <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-600 dark:text-amber-400 text-[12px]">
                    {detail.statusMessage}
                  </div>
                )}

                {/* Legacy APK Metadata (for older files indexed before Universal Extractor) */}
                {detail.metadata.apk && !detail.metadata.universal && (
                  <div className="space-y-2 pt-3 border-t border-[var(--ff-border)]">
                    <h3 className="text-[12px] font-medium text-[var(--ff-muted)]">Android Package</h3>
                    <dl className="space-y-1.5 text-[12.5px]">
                      {detail.metadata.apk.appName && (
                        <div className="flex justify-between gap-3">
                          <dt className="text-[var(--ff-muted)]">App Name</dt>
                          <dd className="font-medium truncate">{detail.metadata.apk.appName}</dd>
                        </div>
                      )}
                      {detail.metadata.apk.packageName && (
                        <div className="flex justify-between gap-3">
                          <dt className="text-[var(--ff-muted)]">Package</dt>
                          <dd className="font-mono truncate">{detail.metadata.apk.packageName}</dd>
                        </div>
                      )}
                      {detail.metadata.apk.versionName && (
                        <div className="flex justify-between gap-3">
                          <dt className="text-[var(--ff-muted)]">Version</dt>
                          <dd className="font-mono">
                            {detail.metadata.apk.versionName}
                            {detail.metadata.apk.versionCode ? ` (${detail.metadata.apk.versionCode})` : ''}
                          </dd>
                        </div>
                      )}
                      {(detail.metadata.apk.minSdk || detail.metadata.apk.targetSdk) && (
                        <div className="flex justify-between gap-3">
                          <dt className="text-[var(--ff-muted)]">SDK Levels</dt>
                          <dd className="font-mono">
                            Min {detail.metadata.apk.minSdk ?? '—'} · Target{' '}
                            {detail.metadata.apk.targetSdk ?? '—'}
                          </dd>
                        </div>
                      )}
                      {typeof detail.metadata.apk.permissionsCount === 'number' && (
                        <div className="flex justify-between gap-3">
                          <dt className="text-[var(--ff-muted)]">Permissions</dt>
                          <dd className="font-mono">{detail.metadata.apk.permissionsCount}</dd>
                        </div>
                      )}
                    </dl>
                  </div>
                )}

                {/* Technical Properties */}
                <div className="space-y-2 pt-3 border-t border-[var(--ff-border)]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[12px] font-medium text-[var(--ff-muted)]">Properties</h3>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRerunPreview()}
                      className="text-[12px] text-[var(--ff-muted)] hover:text-[var(--ff-text)] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Re-index</span>
                    </button>
                  </div>
                  <dl className="space-y-1.5 text-[12.5px]">
                    <div className="flex justify-between gap-3">
                      <dt className="text-[var(--ff-muted)]">Storage</dt>
                      <dd>{PROVIDER_LABELS[detail.primaryProviderId]}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-[var(--ff-muted)]">MIME</dt>
                      <dd className="font-mono truncate max-w-[190px]">{detail.mimeType}</dd>
                    </div>
                    {detail.metadata.detectedSignature && (
                      <div className="flex justify-between gap-3">
                        <dt className="text-[var(--ff-muted)]">Signature</dt>
                        <dd className="truncate max-w-[190px]">{detail.metadata.detectedSignature}</dd>
                      </div>
                    )}
                    {detail.metadata.width && detail.metadata.height && (
                      <div className="flex justify-between gap-3">
                        <dt className="text-[var(--ff-muted)]">Dimensions</dt>
                        <dd className="font-mono">
                          {detail.metadata.width} × {detail.metadata.height}
                        </dd>
                      </div>
                    )}
                    {detail.metadata.durationSec && (
                      <div className="flex justify-between gap-3">
                        <dt className="text-[var(--ff-muted)]">Duration</dt>
                        <dd className="font-mono">{formatDuration(detail.metadata.durationSec)}</dd>
                      </div>
                    )}
                    {detail.metadata.pageCount && (
                      <div className="flex justify-between gap-3">
                        <dt className="text-[var(--ff-muted)]">Pages</dt>
                        <dd className="font-mono">{detail.metadata.pageCount}</dd>
                      </div>
                    )}
                    <div className="flex justify-between gap-3">
                      <dt className="text-[var(--ff-muted)]">SHA-256</dt>
                      <dd className="font-mono truncate max-w-[160px]" title={detail.checksumSha256}>
                        {detail.checksumSha256.slice(0, 14)}…
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Universal Metadata Sections (works for ANY file type!) */}
                {detail.metadata.universal && detail.metadata.universal.sections.length > 0 && (
                  <>
                    {detail.metadata.universal.sections.map((section) => (
                      <div key={section.label} className="space-y-2 pt-3 border-t border-[var(--ff-border)]">
                        <h3 className="text-[12px] font-medium text-[var(--ff-muted)]">
                          {section.label}
                        </h3>
                        <dl className="space-y-1.5 text-[12.5px]">
                          {section.fields.map((field) => (
                            <div key={`${section.label}-${field.key}`} className="flex justify-between gap-3">
                              <dt className="text-[var(--ff-muted)] shrink-0">{field.key}</dt>
                              <dd
                                className={`text-right truncate max-w-[205px] ${field.mono ? 'font-mono text-[12px]' : ''}`}
                                title={field.value}
                              >
                                {field.value}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    ))}
                    {detail.metadata.universal.tags.length > 0 && (
                      <div className="pt-2 border-t border-[var(--ff-border)] flex flex-wrap gap-1.5">
                        {detail.metadata.universal.tags.map((tag) => (
                          <span
                            key={tag}
                            className="px-2 py-0.5 rounded-md bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[11px] font-mono text-[var(--ff-muted)]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {/* Archive Contents */}
                {detail.metadata.archiveEntries && detail.metadata.archiveEntries.length > 0 && (
                  <div className="space-y-2 pt-3 border-t border-[var(--ff-border)]">
                    <h3 className="text-[12px] font-medium text-[var(--ff-muted)]">
                      Archive contents ({detail.metadata.entryCount})
                    </h3>
                    <div className="max-h-40 overflow-y-auto rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] divide-y divide-[var(--ff-border)]">
                      {detail.metadata.archiveEntries.slice(0, 25).map((entry) => (
                        <div
                          key={entry.name}
                          className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11.5px]"
                        >
                          <span className="font-mono truncate">{entry.name}</span>
                          {!entry.isDirectory && (
                            <span className="text-[var(--ff-muted)] font-mono shrink-0">
                              {formatBytes(entry.uncompressedSize)}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Existing Links */}
                {links.length > 0 && (
                  <div className="space-y-2 pt-3 border-t border-[var(--ff-border)]">
                    <h3 className="text-[12px] font-medium text-[var(--ff-muted)]">
                      Download links ({links.length})
                    </h3>
                    <div className="space-y-1.5">
                      {links.map((lnk) => {
                        const url = `${window.location.origin}/d/${lnk.slug}`;
                        return (
                          <div
                            key={lnk.id}
                            className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[var(--ff-surface)] border border-[var(--ff-border)]"
                          >
                            <div className="min-w-0">
                              <div className="font-mono text-[12px] truncate">/d/{lnk.slug}</div>
                              <div className="text-[11px] text-[var(--ff-muted)]">
                                {lnk.status} · {lnk.downloadCount} downloads
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={async () => {
                                  await copyToClipboard(url);
                                  setCopiedSlug(lnk.slug);
                                  setTimeout(() => setCopiedSlug(null), 2000);
                                }}
                                aria-label="Copy link"
                                className="w-7 h-7 rounded flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] cursor-pointer"
                              >
                                {copiedSlug === lnk.slug ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <a
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                                aria-label="Open link"
                                className="w-7 h-7 rounded flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)]"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="px-5 py-3.5 border-t border-[var(--ff-border)] flex items-center justify-between">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                  className="text-[13px] font-medium text-rose-500 dark:text-rose-400 inline-flex items-center gap-1.5 hover:opacity-80 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Delete file</span>
                </button>
              </div>
            </aside>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
