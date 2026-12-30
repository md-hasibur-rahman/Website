import type { FileLocationRecord, ProviderAccountRecord, StorageProviderId } from '../types.ts';

export interface ProviderUploadResult {
  remoteId: string;
  remotePath: string;
  remoteMeta?: Record<string, string | number | boolean | null>;
}

export interface ProviderDownloadResult {
  buffer: Buffer;
  contentType?: string;
}

export interface ProviderStatusResult {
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

export interface ProviderUploadOptions {
  filePath?: string;
  onProgress?: (uploadedBytes: number, totalBytes: number, speedBps: number) => void;
}

export interface StorageProviderAdapter {
  readonly providerId: StorageProviderId;
  getStatus(account?: ProviderAccountRecord | null): Promise<ProviderStatusResult>;
  upload(
    fileId: string,
    fileName: string,
    mimeType: string,
    buffer: Buffer,
    account?: ProviderAccountRecord | null,
    options?: ProviderUploadOptions,
  ): Promise<ProviderUploadResult>;
  download(
    location: FileLocationRecord,
    account?: ProviderAccountRecord | null,
  ): Promise<ProviderDownloadResult>;
  delete(location: FileLocationRecord, account?: ProviderAccountRecord | null): Promise<void>;
}
