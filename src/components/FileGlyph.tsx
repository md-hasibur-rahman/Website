import { useState } from 'react';
import {
  Archive,
  Box,
  File as FileIcon,
  FileCode2,
  FileText,
  Film,
  Image as ImageIcon,
  Music2,
  Play,
  Smartphone,
} from 'lucide-react';
import type { FileItem } from '../lib/types';
import { formatDuration } from '../lib/format';

export function FileCategoryIcon({
  category,
  className = 'w-6 h-6',
}: {
  category: FileItem['category'];
  className?: string;
}) {
  switch (category) {
    case 'photos':
      return <ImageIcon className={className} strokeWidth={1.6} />;
    case 'videos':
      return <Film className={className} strokeWidth={1.6} />;
    case 'audio':
      return <Music2 className={className} strokeWidth={1.6} />;
    case 'apps':
      return <Smartphone className={className} strokeWidth={1.6} />;
    case 'documents':
      return <FileText className={className} strokeWidth={1.6} />;
    case 'archives':
      return <Archive className={className} strokeWidth={1.6} />;
    default:
      return <FileIcon className={className} strokeWidth={1.6} />;
  }
}

function VideoOverlay({ compact, durationSec }: { compact: boolean; durationSec?: number }) {
  return (
    <>
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <span
          className={`rounded-full bg-black/55 backdrop-blur-xs border border-white/25 text-white flex items-center justify-center shadow-md ${
            compact ? 'w-5 h-5' : 'w-9 h-9'
          }`}
        >
          <Play
            className={compact ? 'w-2.5 h-2.5 ml-0.5' : 'w-4 h-4 ml-0.5'}
            fill="currentColor"
            strokeWidth={1.5}
          />
        </span>
      </div>
      {!compact && durationSec && durationSec > 0 ? (
        <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded-md bg-black/65 backdrop-blur-xs text-[10.5px] font-medium text-white tabular-nums pointer-events-none">
          {formatDuration(durationSec)}
        </span>
      ) : null}
    </>
  );
}

export function FileThumbnail({
  file,
  token,
  className = 'w-full h-full object-cover',
  compact = false,
}: {
  file: FileItem;
  token: string | null;
  className?: string;
  compact?: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  const isVideo = file.category === 'videos' || file.mimeType.startsWith('video/');
  const canLoadThumb = file.hasThumbnail && Boolean(token) && !failed;
  const src = canLoadThumb
    ? `/api/v1/files/${encodeURIComponent(file.id)}/thumbnail?token=${encodeURIComponent(token!)}`
    : null;

  if (src) {
    const isIconPreview =
      (file.preview.source === 'extracted_icon' &&
        file.category !== 'audio' &&
        file.category !== 'photos' &&
        file.category !== 'videos') ||
      file.mimeType === 'image/x-icon' ||
      file.mimeType === 'image/svg+xml';

    return (
      <div className="relative w-full h-full flex items-center justify-center bg-[var(--ff-surface-2)] overflow-hidden">
        {!loaded && (
          <div className="absolute inset-0 animate-pulse bg-[var(--ff-surface-2)]" />
        )}
        <img
          src={src}
          alt={file.name}
          loading="lazy"
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`${
            isIconPreview
              ? compact
                ? 'w-7 h-7 object-contain rounded-md'
                : 'w-16 h-16 object-contain rounded-2xl shadow-sm'
              : className
          } transition-all duration-300 ${
            loaded ? 'opacity-100 blur-0 scale-100' : 'opacity-0 blur-sm scale-[1.03]'
          }`}
        />
        {isVideo && <VideoOverlay compact={compact} durationSec={file.metadata.durationSec} />}
      </div>
    );
  }

  const ext = (file.extension || file.category).toUpperCase().slice(0, 6);
  const isCode = ['json', 'xml', 'ts', 'js', 'yaml', 'yml', 'md', 'html', 'htm'].includes(
    file.extension.toLowerCase(),
  );

  return (
    <div className="relative w-full h-full flex flex-col items-center justify-center gap-2 bg-[var(--ff-surface-2)] text-[var(--ff-muted)] select-none">
      {isVideo ? (
        <VideoOverlay compact={compact} durationSec={file.metadata.durationSec} />
      ) : isCode ? (
        <FileCode2 className={compact ? 'w-5 h-5' : 'w-7 h-7'} strokeWidth={1.5} />
      ) : file.category === 'apps' ? (
        <Box className={compact ? 'w-5 h-5' : 'w-7 h-7'} strokeWidth={1.5} />
      ) : (
        <FileCategoryIcon
          category={file.category}
          className={compact ? 'w-5 h-5' : 'w-7 h-7'}
        />
      )}
      {!compact && !isVideo && (
        <span className="font-mono text-[11px] tracking-wide opacity-80">{ext}</span>
      )}
    </div>
  );
}
