import { useState } from 'react';
import { motion } from 'framer-motion';
import {
  Ban,
  Check,
  Copy,
  ExternalLink,
  Link2,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { FileItem, LinkItem, LinkMode } from '../lib/types';
import { createLink, deleteLink, updateLink } from '../lib/api';
import { copyToClipboard, formatBytes, formatRelativeDate } from '../lib/format';

export function LinksView({
  links,
  files,
  onChanged,
  onNotify,
}: {
  links: LinkItem[];
  files: FileItem[];
  onChanged: () => void;
  onNotify: (msg: string) => void;
}) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'expired' | 'revoked'>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [selectedFileId, setSelectedFileId] = useState('');
  const [slug, setSlug] = useState('');
  const [mode, setMode] = useState<LinkMode>('download');
  const [password, setPassword] = useState('');
  const [expiresInHours, setExpiresInHours] = useState('');
  const [maxDownloads, setMaxDownloads] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const filtered = links.filter((l) => (statusFilter === 'all' ? true : l.status === statusFilter));

  const handleCreate = async () => {
    const targetId = selectedFileId || files[0]?.id;
    if (!targetId) {
      onNotify('Upload a file first before creating a link');
      return;
    }
    setBusy(true);
    try {
      const res = await createLink({
        fileId: targetId,
        slug: slug.trim() || undefined,
        mode,
        password: password || undefined,
        expiresInHours: expiresInHours ? Number(expiresInHours) : undefined,
        maxDownloads: maxDownloads ? Number(maxDownloads) : undefined,
      });
      setShowCreate(false);
      setSlug('');
      setPassword('');
      setExpiresInHours('');
      setMaxDownloads('');
      onChanged();
      const url = `${window.location.origin}${mode === 'embed' ? '/embed/' : mode === 'preview' ? '/preview/' : '/d/'}${mode === 'download' ? res.link.slug : res.link.fileId}`;
      await copyToClipboard(url);
      onNotify('Custom link created and copied');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create link');
    } finally {
      setBusy(false);
    }
  };

  const getUrl = (lnk: LinkItem) => {
    const origin = window.location.origin;
    if (lnk.mode === 'preview') return `${origin}/preview/${lnk.fileId}`;
    if (lnk.mode === 'embed') return `${origin}/embed/${lnk.fileId}`;
    return `${origin}/d/${lnk.slug}`;
  };

  return (
    <div className="w-full max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-5 md:pt-8">
      <div className="flex items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">Links</h1>
          <p className="text-[13px] text-[var(--ff-muted)] mt-1 tabular-nums">
            {links.filter((l) => l.status === 'active').length} active · {links.length} total
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (!selectedFileId && files[0]) setSelectedFileId(files[0].id);
            setShowCreate((v) => !v);
          }}
          className="min-h-[40px] px-4 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium inline-flex items-center gap-2 hover:opacity-90 cursor-pointer whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          <span>Create link</span>
        </button>
      </div>

      {/* Create Link Form */}
      {showCreate && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          className="mb-6 p-5 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] space-y-4 max-w-2xl"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-[12px] text-[var(--ff-muted)] mb-1">File</label>
              <select
                value={selectedFileId || files[0]?.id || ''}
                onChange={(e) => setSelectedFileId(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px]"
              >
                {files.length === 0 && <option value="">No files uploaded</option>}
                {files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[12px] text-[var(--ff-muted)] mb-1">Link mode</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as LinkMode)}
                className="w-full h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px]"
              >
                <option value="download">Direct download (/d/slug)</option>
                <option value="preview">Preview thumbnail (/preview/id)</option>
                <option value="embed">Embed card (/embed/id)</option>
              </select>
            </div>
            <div>
              <label className="block text-[12px] text-[var(--ff-muted)] mb-1">
                Custom slug (optional)
              </label>
              <input
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="e.g. release-v2"
                className="w-full h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px] font-mono"
              />
            </div>
            <div>
              <label className="block text-[12px] text-[var(--ff-muted)] mb-1">
                Password protection (optional)
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Leave blank for none"
                className="w-full h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[12px] text-[var(--ff-muted)] mb-1">
                Expires in hours (optional)
              </label>
              <input
                type="number"
                min={1}
                value={expiresInHours}
                onChange={(e) => setExpiresInHours(e.target.value)}
                placeholder="Never expires"
                className="w-full h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[12px] text-[var(--ff-muted)] mb-1">
                Max downloads (optional)
              </label>
              <input
                type="number"
                min={1}
                value={maxDownloads}
                onChange={(e) => setMaxDownloads(e.target.value)}
                placeholder="Unlimited"
                className="w-full h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px]"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || files.length === 0}
              onClick={() => void handleCreate()}
              className="min-h-[38px] px-4 rounded-lg bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium disabled:opacity-40 cursor-pointer"
            >
              Generate link
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="min-h-[38px] px-4 rounded-lg border border-[var(--ff-border)] text-[13px] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </motion.div>
      )}

      {/* Status Filter Tabs */}
      <div className="flex items-center gap-1 border-b border-[var(--ff-border)] pb-2 mb-5 overflow-x-auto no-scrollbar">
        {(['all', 'active', 'expired', 'revoked'] as const).map((tab) => {
          const active = statusFilter === tab;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`relative px-3 py-2 text-[13px] font-medium capitalize whitespace-nowrap cursor-pointer ${
                active ? 'text-[var(--ff-text)]' : 'text-[var(--ff-muted)] hover:text-[var(--ff-text)]'
              }`}
            >
              {tab}
              {active && (
                <motion.span
                  layoutId="links-filter-underline"
                  className="absolute left-2 right-2 -bottom-[9px] h-[2px] bg-[var(--ff-text)] rounded-full"
                />
              )}
            </button>
          );
        })}
      </div>

      {filtered.length === 0 ? (
        <div className="py-20 border border-dashed border-[var(--ff-border)] rounded-2xl flex flex-col items-center text-center px-6">
          <div className="w-12 h-12 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] flex items-center justify-center text-[var(--ff-muted)] mb-4">
            <Link2 className="w-5 h-5" strokeWidth={1.6} />
          </div>
          <h2 className="text-[17px] font-semibold mb-1.5">No {statusFilter === 'all' ? '' : statusFilter + ' '}links</h2>
          <p className="text-[14px] text-[var(--ff-muted)] max-w-sm">
            Generate custom download, preview, or embed URLs without exposing private GitHub or
            Telegram credentials.
          </p>
        </div>
      ) : (
        <div className="border-t border-[var(--ff-border)]">
          {filtered.map((lnk) => {
            const url = getUrl(lnk);
            return (
              <div
                key={lnk.id}
                className="py-3.5 px-2 border-b border-[var(--ff-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-[13.5px] font-medium truncate">
                      {lnk.mode === 'download' ? `/d/${lnk.slug}` : `/${lnk.mode}/${lnk.fileId}`}
                    </span>
                    {lnk.hasPassword && <Lock className="w-3.5 h-3.5 text-[var(--ff-muted)] shrink-0" />}
                  </div>
                  <div className="text-[12px] text-[var(--ff-muted)] mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                    <span className="truncate max-w-[220px]">{lnk.fileName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatBytes(lnk.fileSizeBytes)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{lnk.downloadCount} downloads</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        lnk.status === 'active'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : lnk.status === 'revoked'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-amber-600 dark:text-amber-400'
                      }
                    >
                      {lnk.status}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatRelativeDate(lnk.createdAt)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Copy link"
                    onClick={async () => {
                      await copyToClipboard(url);
                      setCopiedId(lnk.id);
                      onNotify('Link copied');
                      setTimeout(() => setCopiedId(null), 2000);
                    }}
                    className="w-9 h-9 rounded-lg border border-[var(--ff-border)] flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] cursor-pointer"
                  >
                    {copiedId === lnk.id ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                  </button>
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="Open link"
                    className="w-9 h-9 rounded-lg border border-[var(--ff-border)] flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)]"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                  <button
                    type="button"
                    aria-label="Regenerate slug"
                    onClick={async () => {
                      await updateLink(lnk.id, { regenerate: true });
                      onChanged();
                      onNotify('Link regenerated');
                    }}
                    className="w-9 h-9 rounded-lg border border-[var(--ff-border)] flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>
                  {lnk.status === 'active' && (
                    <button
                      type="button"
                      aria-label="Revoke link"
                      onClick={async () => {
                        await updateLink(lnk.id, { revoked: true });
                        onChanged();
                        onNotify('Link revoked');
                      }}
                      className="w-9 h-9 rounded-lg border border-[var(--ff-border)] flex items-center justify-center text-[var(--ff-muted)] hover:text-amber-500 cursor-pointer"
                    >
                      <Ban className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="Delete link"
                    onClick={async () => {
                      await deleteLink(lnk.id);
                      onChanged();
                      onNotify('Link deleted');
                    }}
                    className="w-9 h-9 rounded-lg border border-[var(--ff-border)] flex items-center justify-center text-[var(--ff-muted)] hover:text-rose-500 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
