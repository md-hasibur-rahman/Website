import path from 'node:path';
import type {
  DefaultProviderSetting,
  ProviderAccountRecord,
  StorageProviderId,
  UserSettingsRecord,
} from '../types.ts';
import { getStore } from '../store.ts';
import { githubOAuthAdapter, githubPatAdapter } from './githubAdapter.ts';
import { localVaultAdapter } from './localAdapter.ts';
import { telegramBotAdapter } from './telegramBotAdapter.ts';
import { telegramMtprotoAdapter } from './telegramMtprotoAdapter.ts';
import type { StorageProviderAdapter } from './types.ts';

export const PROVIDER_ADAPTERS: Record<StorageProviderId, StorageProviderAdapter> = {
  local: localVaultAdapter,
  github_oauth: githubOAuthAdapter,
  github_pat: githubPatAdapter,
  telegram_bot: telegramBotAdapter,
  telegram_mtproto: telegramMtprotoAdapter,
};

const PREVIEWABLE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'svg',
  'mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v',
  'mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac',
  'pdf',
]);

const BINARY_EXTENSIONS = new Set([
  'apk', 'aab', 'exe', 'msi', 'dmg', 'deb', 'ipa', 'rpm', 'appimage',
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'bin', 'dll', 'so',
]);

/**
 * Automatic preview-aware classification:
 * - Previewable / streamable files (photos, videos, audio, PDFs) -> Telegram
 * - Non-previewable binaries/packages/archives (APK, EXE, ZIP, RAR, etc.) -> GitHub
 */
export function isPreviewableForTelegram(fileName: string, mimeType: string): boolean {
  const ext = path.extname(fileName).replace(/^\./, '').toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return false;
  if (PREVIEWABLE_EXTENSIONS.has(ext)) return true;
  if (
    mimeType.startsWith('image/') ||
    mimeType.startsWith('video/') ||
    mimeType.startsWith('audio/') ||
    mimeType === 'application/pdf'
  ) {
    return true;
  }
  return false;
}

export function getActiveAccount(
  ownerId: string,
  providerId: StorageProviderId,
  accountId?: string | null,
): ProviderAccountRecord | null {
  const store = getStore();
  if (accountId) {
    return (
      store.providerAccounts.find(
        (a) => a.ownerId === ownerId && a.id === accountId && a.providerId === providerId,
      ) ?? null
    );
  }
  return (
    store.providerAccounts.find(
      (a) => a.ownerId === ownerId && a.providerId === providerId && a.status === 'connected',
    ) ?? null
  );
}

function resolveGroupTarget(
  ownerId: string,
  group: 'telegram' | 'github' | 'local',
  sizeBytes: number,
): { providerId: StorageProviderId; account: ProviderAccountRecord | null } {
  if (group === 'telegram') {
    const mtproto = getActiveAccount(ownerId, 'telegram_mtproto');
    if (mtproto) return { providerId: 'telegram_mtproto', account: mtproto };
    const bot = getActiveAccount(ownerId, 'telegram_bot');
    if (bot && sizeBytes <= 50 * 1024 * 1024 && bot.config['defaultChatId']) {
      return { providerId: 'telegram_bot', account: bot };
    }
    return { providerId: 'local', account: null };
  }

  if (group === 'github') {
    const pat = getActiveAccount(ownerId, 'github_pat');
    if (pat) return { providerId: 'github_pat', account: pat };
    const oauth = getActiveAccount(ownerId, 'github_oauth');
    if (oauth) return { providerId: 'github_oauth', account: oauth };
    return { providerId: 'local', account: null };
  }

  return { providerId: 'local', account: null };
}

export function resolveUploadProvider(
  ownerId: string,
  settings: UserSettingsRecord,
  requested: DefaultProviderSetting | undefined,
  sizeBytes: number,
  fileName = '',
  mimeType = '',
): { providerId: StorageProviderId; account: ProviderAccountRecord | null } {
  const choice = requested && requested !== 'auto' ? requested : settings.defaultProvider;

  // Group shortcuts chosen by user ("telegram" or "github")
  if (choice === 'telegram' || choice === 'github') {
    return resolveGroupTarget(ownerId, choice, sizeBytes);
  }

  // Specific explicit provider chosen by user
  if (choice && choice !== 'auto') {
    if (choice === 'local') return { providerId: 'local', account: null };
    const account = getActiveAccount(ownerId, choice);
    return { providerId: choice, account };
  }

  // Automatic preview-aware detection!
  const previewable = isPreviewableForTelegram(fileName, mimeType);
  const targetGroup = previewable
    ? settings.smartRouting.previewableTarget || 'telegram'
    : settings.smartRouting.binaryTarget || 'github';

  return resolveGroupTarget(ownerId, targetGroup, sizeBytes);
}
