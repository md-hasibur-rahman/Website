import fs from 'node:fs';
import path from 'node:path';
import type {
  AlbumRecord,
  ApiClientRecord,
  ApiTokenRecord,
  AuditLogRecord,
  DownloadLinkRecord,
  FileRecord,
  PendingChunkSession,
  ProviderAccountRecord,
  PublicApiToken,
  PublicProviderAccount,
  StoreSchema,
  UploadJobRecord,
  UserSettingsRecord,
} from './types.ts';
import { generateId } from './crypto.ts';

export const DATA_ROOT = path.resolve('.fileforge-data');
export const BLOBS_DIR = path.join(DATA_ROOT, 'blobs');
export const PREVIEWS_DIR = path.join(DATA_ROOT, 'previews');
export const CHUNKS_DIR = path.join(DATA_ROOT, 'chunks');
const STORE_PATH = path.join(DATA_ROOT, 'store.json');

function ensureDirs(): void {
  fs.mkdirSync(BLOBS_DIR, { recursive: true });
  fs.mkdirSync(PREVIEWS_DIR, { recursive: true });
  fs.mkdirSync(CHUNKS_DIR, { recursive: true });
}

function defaultStore(): StoreSchema {
  return {
    version: 1,
    files: [],
    albums: [],
    links: [],
    uploadJobs: [],
    providerAccounts: [],
    apiClients: [],
    apiTokens: [],
    settings: {},
    auditLogs: [],
    chunkSessions: [],
  };
}

let memoryStore: StoreSchema | null = null;

export function getStore(): StoreSchema {
  if (memoryStore) return memoryStore;
  ensureDirs();
  if (fs.existsSync(STORE_PATH)) {
    try {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreSchema>;
      memoryStore = {
        ...defaultStore(),
        ...parsed,
        files: parsed.files ?? [],
        albums: parsed.albums ?? [],
        links: parsed.links ?? [],
        uploadJobs: parsed.uploadJobs ?? [],
        providerAccounts: parsed.providerAccounts ?? [],
        apiClients: parsed.apiClients ?? [],
        apiTokens: parsed.apiTokens ?? [],
        settings: parsed.settings ?? {},
        auditLogs: parsed.auditLogs ?? [],
        chunkSessions: parsed.chunkSessions ?? [],
      };
      return memoryStore;
    } catch (err) {
      console.error('[FileForge Store] Failed to parse store.json, starting fresh:', err);
    }
  }
  memoryStore = defaultStore();
  saveStore();
  return memoryStore;
}

let saveTimer: NodeJS.Timeout | null = null;
let saveInFlight = false;
let savePending = false;

export function saveStore(): void {
  ensureDirs();
  if (!memoryStore) return;
  const tmpPath = `${STORE_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(memoryStore), { mode: 0o600 });
  fs.renameSync(tmpPath, STORE_PATH);
}

export function saveStoreSoon(delayMs = 180): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (!memoryStore) return;
    if (saveInFlight) {
      savePending = true;
      return;
    }
    saveInFlight = true;
    ensureDirs();
    const payload = JSON.stringify(memoryStore);
    const tmpPath = `${STORE_PATH}.${process.pid}.${Date.now()}.tmp`;
    fs.promises
      .writeFile(tmpPath, payload, { mode: 0o600 })
      .then(() => fs.promises.rename(tmpPath, STORE_PATH))
      .catch((err) => {
        console.warn('[FileForge Store] Async save warning:', err instanceof Error ? err.message : err);
        fs.promises.unlink(tmpPath).catch(() => {});
      })
      .finally(() => {
        saveInFlight = false;
        if (savePending) {
          savePending = false;
          saveStoreSoon(50);
        }
      });
  }, delayMs);
}

export function cleanupExpiredChunks(): number {
  ensureDirs();
  const store = getStore();
  const now = Date.now();
  const activeIds = new Set<string>();
  const kept: PendingChunkSession[] = [];
  for (const s of store.chunkSessions) {
    const exp = new Date(s.expiresAt).getTime();
    if (Number.isFinite(exp) && exp > now) {
      kept.push(s);
      activeIds.add(s.id);
    }
  }
  const removedSessions = store.chunkSessions.length - kept.length;
  store.chunkSessions = kept;

  let removedFiles = 0;
  try {
    const files = fs.readdirSync(CHUNKS_DIR);
    for (const f of files) {
      const match = f.match(/^(chk_[^_]+)_\d+\.part$/);
      const isAssembled = f.match(/^(chk_[^.]+)\.assembled$/);
      const id = match?.[1] ?? isAssembled?.[1];
      const full = path.join(CHUNKS_DIR, f);
      const ageMs = now - fs.statSync(full).mtimeMs;
      if ((id && !activeIds.has(id) && ageMs > 5 * 60 * 1000) || ageMs > 12 * 60 * 60 * 1000) {
        fs.unlinkSync(full);
        removedFiles += 1;
      }
    }
  } catch {
    // Non-fatal
  }
  if (removedSessions > 0) saveStoreSoon(50);
  return removedFiles;
}

export function safeJoin(baseDir: string, relativeKey: string): string {
  const sanitized = path.basename(relativeKey).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!sanitized || sanitized === '.' || sanitized === '..') {
    throw new Error('Invalid storage key');
  }
  const resolved = path.resolve(baseDir, sanitized);
  if (!resolved.startsWith(path.resolve(baseDir) + path.sep)) {
    throw new Error('Path traversal rejected');
  }
  return resolved;
}

export function writeBlob(key: string, data: Buffer): void {
  ensureDirs();
  fs.writeFileSync(safeJoin(BLOBS_DIR, key), data);
}

export function readBlobPath(key: string): string {
  return safeJoin(BLOBS_DIR, key);
}

export function deleteBlob(key: string): void {
  try {
    const filePath = safeJoin(BLOBS_DIR, key);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Ignore missing blob on delete
  }
}

export function writePreview(key: string, data: Buffer): void {
  ensureDirs();
  fs.writeFileSync(safeJoin(PREVIEWS_DIR, key), data);
}

export function readPreviewPath(key: string): string {
  return safeJoin(PREVIEWS_DIR, key);
}

export function deletePreview(key: string): void {
  try {
    const filePath = safeJoin(PREVIEWS_DIR, key);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Ignore missing preview on delete
  }
}

export function getOrCreateSettings(ownerId: string): UserSettingsRecord {
  const store = getStore();
  const existing = store.settings[ownerId];
  if (existing) {
    existing.smartRouting = {
      previewableTarget: existing.smartRouting?.previewableTarget ?? 'telegram',
      binaryTarget: existing.smartRouting?.binaryTarget ?? 'github',
      largePersonalUpload: existing.smartRouting?.largePersonalUpload ?? 'telegram_mtproto',
      smallBotUpload: existing.smartRouting?.smallBotUpload ?? 'telegram_bot',
      personalDownload: existing.smartRouting?.personalDownload ?? 'primary',
      notifications: existing.smartRouting?.notifications ?? 'none',
      largeThresholdMb: existing.smartRouting?.largeThresholdMb ?? 20,
      askOnUpload: existing.smartRouting?.askOnUpload ?? true,
    };
    return existing;
  }
  const fresh: UserSettingsRecord = {
    ownerId,
    theme: 'dark',
    reducedMotion: false,
    defaultProvider: 'auto',
    defaultAlbumId: null,
    uploadConcurrency: 3,
    maxRetries: 2,
    smartRouting: {
      previewableTarget: 'telegram',
      binaryTarget: 'github',
      largePersonalUpload: 'telegram_mtproto',
      smallBotUpload: 'telegram_bot',
      personalDownload: 'primary',
      notifications: 'none',
      largeThresholdMb: 20,
      askOnUpload: true,
    },
    updatedAt: new Date().toISOString(),
  };
  store.settings[ownerId] = fresh;
  saveStore();
  return fresh;
}

export function addAuditLog(
  ownerId: string,
  action: string,
  targetType: AuditLogRecord['targetType'],
  targetId: string | null,
  summary: string,
  actor: string,
): AuditLogRecord {
  const store = getStore();
  const entry: AuditLogRecord = {
    id: generateId('aud'),
    ownerId,
    action,
    targetType,
    targetId,
    summary: summary.slice(0, 300),
    actor,
    createdAt: new Date().toISOString(),
  };
  store.auditLogs.unshift(entry);
  if (store.auditLogs.length > 500) {
    store.auditLogs = store.auditLogs.slice(0, 500);
  }
  saveStore();
  return entry;
}

export function toPublicProviderAccount(acc: ProviderAccountRecord): PublicProviderAccount {
  const safeConfig = { ...acc.config };
  delete safeConfig['encryptedApiHash'];
  return {
    id: acc.id,
    providerId: acc.providerId,
    label: acc.label,
    status: acc.status,
    config: safeConfig,
    rateLimit: acc.rateLimit ?? null,
    hasSecret: Boolean(acc.encryptedSecret),
    lastCheckedAt: acc.lastCheckedAt,
    lastError: acc.lastError,
    createdAt: acc.createdAt,
    updatedAt: acc.updatedAt,
  };
}

export function toPublicApiToken(tok: ApiTokenRecord): PublicApiToken {
  return {
    id: tok.id,
    clientId: tok.clientId,
    label: tok.label,
    prefix: tok.prefix,
    scopes: tok.scopes,
    expiresAt: tok.expiresAt,
    lastUsedAt: tok.lastUsedAt,
    revoked: tok.revoked,
    createdAt: tok.createdAt,
  };
}

export type {
  AlbumRecord,
  ApiClientRecord,
  ApiTokenRecord,
  AuditLogRecord,
  DownloadLinkRecord,
  FileRecord,
  PendingChunkSession,
  ProviderAccountRecord,
  UploadJobRecord,
  UserSettingsRecord,
};
