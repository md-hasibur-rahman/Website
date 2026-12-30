import { useState } from 'react';
import { motion } from 'framer-motion';
import { FolderOpen, Pencil, Plus, Trash2 } from 'lucide-react';
import type { AlbumItem } from '../lib/types';
import { createAlbum, deleteAlbum, updateAlbum } from '../lib/api';
import { formatBytes } from '../lib/format';

export function AlbumsView({
  albums,
  token,
  onOpenAlbum,
  onChanged,
  onNotify,
}: {
  albums: AlbumItem[];
  token: string | null;
  onOpenAlbum: (album: AlbumItem) => void;
  onChanged: () => void;
  onNotify: (msg: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const handleCreate = async () => {
    if (!name.trim()) return;
    try {
      await createAlbum({ name: name.trim(), description: description.trim() });
      setName('');
      setDescription('');
      setCreating(false);
      onChanged();
      onNotify('Album created');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create album');
    }
  };

  const handleRename = async (id: string) => {
    if (!editName.trim()) return;
    try {
      await updateAlbum(id, { name: editName.trim() });
      setEditingId(null);
      onChanged();
      onNotify('Album renamed');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to rename album');
    }
  };

  const handleDelete = async (album: AlbumItem) => {
    try {
      await deleteAlbum(album.id);
      onChanged();
      onNotify(`Removed "${album.name}" — files remain in Gallery`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  return (
    <div className="w-full max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-5 md:pt-8">
      <div className="flex items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">Albums</h1>
          <p className="text-[13px] text-[var(--ff-muted)] mt-1 tabular-nums">
            {albums.length} {albums.length === 1 ? 'collection' : 'collections'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreating((c) => !c)}
          className="min-h-[40px] px-4 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium inline-flex items-center gap-2 hover:opacity-90 cursor-pointer whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          <span>New album</span>
        </button>
      </div>

      {creating && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          className="mb-6 p-4 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] space-y-3 max-w-lg"
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Album or folder name"
            autoFocus
            onKeyDown={(e) => e.key === 'Enter' && void handleCreate()}
            className="w-full h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[14px]"
          />
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional description"
            className="w-full h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px]"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCreate()}
              className="min-h-[38px] px-4 rounded-lg bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium cursor-pointer"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="min-h-[38px] px-4 rounded-lg border border-[var(--ff-border)] text-[13px] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </motion.div>
      )}

      {albums.length === 0 ? (
        <div className="py-20 border border-dashed border-[var(--ff-border)] rounded-2xl flex flex-col items-center text-center px-6">
          <div className="w-12 h-12 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] flex items-center justify-center text-[var(--ff-muted)] mb-4">
            <FolderOpen className="w-5 h-5" strokeWidth={1.6} />
          </div>
          <h2 className="text-[17px] font-semibold mb-1.5">No albums yet</h2>
          <p className="text-[14px] text-[var(--ff-muted)] max-w-sm">
            Group photos, APK releases, or project archives into clean collections without moving
            their underlying storage provider.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {albums.map((album) => {
            const coverSrc =
              album.coverFileId && token
                ? `/api/v1/files/${encodeURIComponent(album.coverFileId)}/thumbnail?token=${encodeURIComponent(token)}`
                : null;
            return (
              <div
                key={album.id}
                className="group rounded-2xl border border-[var(--ff-border)] bg-[var(--ff-surface)] overflow-hidden flex flex-col"
              >
                <button
                  type="button"
                  onClick={() => onOpenAlbum(album)}
                  className="aspect-[4/3] w-full bg-[var(--ff-surface-2)] flex items-center justify-center overflow-hidden cursor-pointer"
                >
                  {coverSrc ? (
                    <img
                      src={coverSrc}
                      alt={album.name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    />
                  ) : (
                    <FolderOpen className="w-8 h-8 text-[var(--ff-muted)]" strokeWidth={1.4} />
                  )}
                </button>
                <div className="p-3.5 flex items-start justify-between gap-2">
                  {editingId === album.id ? (
                    <div className="flex-1 flex items-center gap-1.5">
                      <input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void handleRename(album.id)}
                        autoFocus
                        className="flex-1 h-8 px-2 rounded-lg bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px]"
                      />
                      <button
                        type="button"
                        onClick={() => void handleRename(album.id)}
                        className="h-8 px-2.5 rounded-lg bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[12px] font-medium cursor-pointer"
                      >
                        Save
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenAlbum(album)}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="text-[14px] font-medium truncate">{album.name}</div>
                      <div className="text-[12px] text-[var(--ff-muted)] mt-0.5 tabular-nums">
                        {album.fileCount} {album.fileCount === 1 ? 'file' : 'files'} ·{' '}
                        {formatBytes(album.totalBytes)}
                      </div>
                    </button>
                  )}

                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      aria-label="Rename album"
                      onClick={() => {
                        setEditingId(album.id);
                        setEditName(album.name);
                      }}
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Delete album"
                      onClick={() => void handleDelete(album)}
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--ff-muted)] hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
