export type FileCategory =
  | 'photos'
  | 'videos'
  | 'audio'
  | 'apps'
  | 'documents'
  | 'archives'
  | 'other';

export type FileStatus =
  | 'uploading'
  | 'processing'
  | 'ready'
  | 'failed'
  | 'missing'
  | 'unavailable';

export type StorageProviderId =
  | 'local'
  | 'github_oauth'
  | 'github_pat'
  | 'telegram_bot'
  | 'telegram_mtproto';

export type DefaultProviderSetting = 'auto' | 'telegram' | 'github' | StorageProviderId;
export type ThemeMode = 'dark' | 'light' | 'system';
export type LinkMode = 'download' | 'preview' | 'embed';
export type NavSection = 'gallery' | 'albums' | 'links' | 'settings';

export interface FileLocation {
  id: string;
  fileId: string;
  providerId: StorageProviderId;
  providerAccountId: string | null;
  remoteId: string;
  remotePath: string;
  remoteMeta?: Record<string, string | number | boolean | null>;
  isPrimary: boolean;
  verifiedAt: string | null;
  createdAt: string;
}

export interface ArchiveEntrySummary {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  isDirectory: boolean;
}

export interface ApkMetadata {
  appName?: string;
  packageName?: string;
  versionName?: string;
  versionCode?: number;
  minSdk?: number;
  targetSdk?: number;
  iconEntry?: string;
  permissionsCount?: number;
  hasExtractedIcon?: boolean;
}

export interface UniversalMetadataField {
  key: string;
  value: string;
  mono?: boolean;
}

export interface UniversalMetadataSection {
  label: string;
  fields: UniversalMetadataField[];
}

export interface UniversalMetadata {
  extractor: string;
  extractedAt: string;
  entropy: number;
  isBinary: boolean;
  encoding?: string;
  lineEnding?: 'LF' | 'CRLF' | 'CR' | 'mixed';
  sections: UniversalMetadataSection[];
  tags: string[];
}

export interface FileMetadata {
  width?: number;
  height?: number;
  durationSec?: number;
  format?: string;
  artist?: string;
  album?: string;
  title?: string;
  author?: string;
  pageCount?: number;
  sampleRate?: number;
  channels?: number;
  entryCount?: number;
  totalUncompressedSize?: number;
  archiveEntries?: ArchiveEntrySummary[];
  archiveTruncated?: boolean;
  textSnippet?: string;
  jsonKeys?: string[];
  apk?: ApkMetadata;
  signatureVerified?: boolean;
  detectedSignature?: string;
  extensionMismatch?: boolean;
  notes?: string;
  universal?: UniversalMetadata;
}

export interface FilePreview {
  fileId: string;
  objectKey: string | null;
  mimeType: string | null;
  width?: number;
  height?: number;
  status: 'ready' | 'none' | 'failed';
  source: 'extracted_icon' | 'client_canvas' | 'original_image' | 'none';
  updatedAt: string;
}

export interface FileItem {
  id: string;
  ownerId: string;
  name: string;
  originalName: string;
  category: FileCategory;
  mimeType: string;
  detectedMimeType: string;
  extension: string;
  sizeBytes: number;
  checksumSha256: string;
  albumId: string | null;
  folderId: string | null;
  primaryProviderId: StorageProviderId;
  status: FileStatus;
  statusMessage?: string | null;
  duplicateOfFileId?: string | null;
  hasThumbnail: boolean;
  metadata: FileMetadata;
  preview: FilePreview;
  locations: FileLocation[];
  createdAt: string;
  updatedAt: string;
}

export interface AlbumItem {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  parentId: string | null;
  coverFileId: string | null;
  isFolder: boolean;
  fileCount: number;
  totalBytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface LinkItem {
  id: string;
  fileId: string;
  fileName: string;
  fileSizeBytes: number;
  fileCategory: FileCategory;
  slug: string;
  mode: LinkMode;
  hasPassword: boolean;
  expiresAt: string | null;
  maxDownloads: number | null;
  downloadCount: number;
  revoked: boolean;
  status: 'active' | 'expired' | 'revoked';
  lastAccessedAt: string | null;
  createdAt: string;
}

export interface ProviderStatus {
  providerId: StorageProviderId;
  available: boolean;
  connected: boolean;
  label: string;
  details: string;
  rateLimit?: {
    remaining?: number;
    limit?: number;
    resetAt?: string;
  } | null;
}

export interface ProviderAccount {
  id: string;
  providerId: StorageProviderId;
  label: string;
  status: 'connected' | 'disconnected' | 'error' | 'pending_auth';
  config: Record<string, string | number | boolean | null>;
  rateLimit?: {
    remaining?: number;
    limit?: number;
    resetAt?: string;
  } | null;
  hasSecret: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiTokenItem {
  id: string;
  clientId: string;
  label: string;
  prefix: string;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revoked: boolean;
  createdAt: string;
}

export interface ApiClientItem {
  id: string;
  name: string;
  platform: 'android' | 'windows' | 'macos' | 'ios' | 'web' | 'cli' | 'other';
  description: string;
  tokens: ApiTokenItem[];
  createdAt: string;
}

export interface UserSettings {
  ownerId: string;
  theme: ThemeMode;
  reducedMotion: boolean;
  defaultProvider: DefaultProviderSetting;
  defaultAlbumId: string | null;
  uploadConcurrency: number;
  maxRetries: number;
  smartRouting: {
    previewableTarget: 'telegram' | 'github' | 'local';
    binaryTarget: 'github' | 'telegram' | 'local';
    largePersonalUpload: StorageProviderId;
    smallBotUpload: StorageProviderId;
    personalDownload: 'primary' | StorageProviderId;
    notifications: 'telegram_bot' | 'none';
    largeThresholdMb: number;
    askOnUpload: boolean;
  };
  updatedAt: string;
}

export interface AuditLogItem {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  summary: string;
  actor: string;
  createdAt: string;
}

export interface UploadQueueItem {
  id: string;
  file: File;
  providerId: DefaultProviderSetting;
  albumId: string | null;
  status: 'queued' | 'uploading' | 'processing' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  speedBps: number;
  etaSec: number | null;
  stageMessage?: string | null;
  error?: string;
  uploadedFile?: FileItem;
  duplicateName?: string | null;
}

export interface FileStats {
  totalFiles: number;
  totalBytes: number;
  categoryCounts: Record<string, number>;
}
