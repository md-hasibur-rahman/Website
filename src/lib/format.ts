import type { FileCategory, StorageProviderId } from './types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 100 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export function formatDuration(seconds?: number): string {
  if (!seconds || seconds <= 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatRelativeDate(iso: string): string {
  const date = new Date(iso);
  const diffMs = Date.now() - date.getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export const CATEGORY_LABELS: Record<'all' | FileCategory, string> = {
  all: 'All Files',
  photos: 'Photos',
  videos: 'Videos',
  audio: 'Audio',
  apps: 'Applications',
  documents: 'Documents',
  archives: 'Archives',
  other: 'Other',
};

export const PROVIDER_LABELS: Record<StorageProviderId, string> = {
  local: 'Local Vault',
  github_oauth: 'GitHub OAuth',
  github_pat: 'GitHub PAT',
  telegram_bot: 'Telegram Bot',
  telegram_mtproto: 'Telegram User',
};

export const DESTINATION_LABELS: Record<'auto' | 'telegram' | 'github' | StorageProviderId, string> = {
  auto: 'Auto (Smart)',
  telegram: 'Telegram',
  github: 'GitHub',
  local: 'Local Vault',
  github_oauth: 'GitHub OAuth',
  github_pat: 'GitHub PAT',
  telegram_bot: 'Telegram Bot',
  telegram_mtproto: 'Telegram User',
};

const PREVIEWABLE_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'svg',
  'mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v',
  'mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac',
  'pdf',
]);

const BINARY_EXTS = new Set([
  'apk', 'aab', 'exe', 'msi', 'dmg', 'deb', 'ipa', 'rpm', 'appimage',
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'bin', 'dll', 'so',
]);

export function detectRecommendedDestination(
  fileName: string,
  mimeType: string,
): { target: 'telegram' | 'github'; label: string; reason: string } {
  const dot = fileName.lastIndexOf('.');
  const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';

  if (BINARY_EXTS.has(ext)) {
    return {
      target: 'github',
      label: 'GitHub',
      reason: ext === 'apk' || ext === 'aab' || ext === 'exe' ? 'Package / non-previewable' : 'Archive / binary',
    };
  }
  if (
    PREVIEWABLE_EXTS.has(ext) ||
    mimeType.startsWith('image/') ||
    mimeType.startsWith('video/') ||
    mimeType.startsWith('audio/') ||
    mimeType === 'application/pdf'
  ) {
    return {
      target: 'telegram',
      label: 'Telegram',
      reason: mimeType.startsWith('video/')
        ? 'Streamable video'
        : mimeType.startsWith('image/')
          ? 'Previewable photo'
          : mimeType.startsWith('audio/')
            ? 'Streamable audio'
            : 'Previewable PDF',
    };
  }
  return {
    target: 'github',
    label: 'GitHub',
    reason: 'Non-previewable file',
  };
}

const MEDIA_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif', 'svg',
  'mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v', '3gp',
]);

export function isMediaFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  if (mime.startsWith('image/') || mime.startsWith('video/')) return true;
  const dot = file.name.lastIndexOf('.');
  const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  return MEDIA_EXTS.has(ext);
}

export function getFileExtBadge(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0 || dot === fileName.length - 1) return 'FILE';
  return fileName.slice(dot + 1).toUpperCase().slice(0, 4);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  }
}
