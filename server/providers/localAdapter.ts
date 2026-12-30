import fs from 'node:fs';
import path from 'node:path';
import type { FileLocationRecord } from '../types.ts';
import { deleteBlob, readBlobPath, writeBlob } from '../store.ts';
import type {
  ProviderDownloadResult,
  ProviderStatusResult,
  ProviderUploadResult,
  StorageProviderAdapter,
} from './types.ts';

export const localVaultAdapter: StorageProviderAdapter = {
  providerId: 'local',

  async getStatus(): Promise<ProviderStatusResult> {
    return {
      providerId: 'local',
      available: true,
      connected: true,
      label: 'Local Vault',
      details: 'Built-in server storage for instant uploads, previews, and custom links.',
    };
  },

  async upload(fileId, fileName, mimeType, buffer, _account, options): Promise<ProviderUploadResult> {
    const ext = path.extname(fileName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 16);
    const key = `${fileId}${ext || '.bin'}`;
    writeBlob(key, buffer);
    options?.onProgress?.(buffer.length, buffer.length, buffer.length);
    return {
      remoteId: key,
      remotePath: `local://blobs/${key}`,
      remoteMeta: { mimeType, sizeBytes: buffer.length },
    };
  },

  async download(location: FileLocationRecord): Promise<ProviderDownloadResult> {
    const filePath = readBlobPath(location.remoteId);
    if (!fs.existsSync(filePath)) {
      throw new Error('Original file is missing from Local Vault');
    }
    return {
      buffer: fs.readFileSync(filePath),
    };
  },

  async delete(location: FileLocationRecord): Promise<void> {
    deleteBlob(location.remoteId);
  },
};
