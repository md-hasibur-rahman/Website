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

export type ThemeMode = 'dark' | 'light' | 'system';

export type LinkMode = 'download' | 'preview' | 'embed';

export interface FileLocationRecord {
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

export interface FileMetadataRecord {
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

export interface FilePreviewRecord {
  fileId: string;
  objectKey: string | null;
  mimeType: string | null;
  width?: number;
  height?: number;
  status: 'ready' | 'none' | 'failed';
  source: 'extracted_icon' | 'client_canvas' | 'original_image' | 'none';
  updatedAt: string;
}

export interface FileRecord {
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
  metadata: FileMetadataRecord;
  preview: FilePreviewRecord;
  locations: FileLocationRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface AlbumRecord {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  parentId: string | null;
  coverFileId: string | null;
  isFolder: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DownloadLinkRecord {
  id: string;
  ownerId: string;
  fileId: string;
  slug: string;
  mode: LinkMode;
  passwordHash: string | null;
  expiresAt: string | null;
  maxDownloads: number | null;
  downloadCount: number;
  revoked: boolean;
  lastAccessedAt: string | null;
  createdAt: string;
}

export interface UploadJobRecord {
  id: string;
  ownerId: string;
  fileName: string;
  sizeBytes: number;
  bytesUploaded: number;
  providerId: StorageProviderId;
  albumId: string | null;
  status: 'queued' | 'uploading' | 'processing' | 'completed' | 'failed' | 'cancelled';
  progressPct: number;
  fileId: string | null;
  errorMessage: string | null;
  stageMessage?: string | null;
  speedBps?: number;
  chunked: boolean;
  totalChunks: number;
  uploadedChunks: number[];
  retries: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderAccountRecord {
  id: string;
  ownerId: string;
  providerId: StorageProviderId;
  label: string;
  status: 'connected' | 'disconnected' | 'error' | 'pending_auth';
  encryptedSecret: string | null;
  config: Record<string, string | number | boolean | null>;
  rateLimit?: {
    remaining?: number;
    limit?: number;
    resetAt?: string;
  } | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicProviderAccount {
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

export interface ApiClientRecord {
  id: string;
  ownerId: string;
  name: string;
  platform: 'android' | 'windows' | 'macos' | 'ios' | 'web' | 'cli' | 'other';
  description: string;
  createdAt: string;
}

export interface ApiTokenRecord {
  id: string;
  ownerId: string;
  clientId: string;
  label: string;
  prefix: string;
  tokenHash: string;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revoked: boolean;
  createdAt: string;
}

export interface PublicApiToken {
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

export type DefaultProviderSetting = 'auto' | 'telegram' | 'github' | StorageProviderId;

export interface UserSettingsRecord {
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

export interface AuditLogRecord {
  id: string;
  ownerId: string;
  action: string;
  targetType: 'file' | 'album' | 'link' | 'provider' | 'app' | 'token' | 'settings' | 'auth';
  targetId: string | null;
  summary: string;
  actor: string;
  createdAt: string;
}

export interface PendingChunkSession {
  id: string;
  ownerId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  totalChunks: number;
  uploadedChunks: number[];
  providerId: StorageProviderId;
  albumId: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface StoreSchema {
  version: number;
  files: FileRecord[];
  albums: AlbumRecord[];
  links: DownloadLinkRecord[];
  uploadJobs: UploadJobRecord[];
  providerAccounts: ProviderAccountRecord[];
  apiClients: ApiClientRecord[];
  apiTokens: ApiTokenRecord[];
  settings: Record<string, UserSettingsRecord>;
  auditLogs: AuditLogRecord[];
  chunkSessions: PendingChunkSession[];
}
