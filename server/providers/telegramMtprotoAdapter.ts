import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Api, TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { computeCheck } from 'telegram/Password.js';
import { CustomFile } from 'telegram/client/uploads.js';
import { Logger, LogLevel } from 'telegram/extensions/Logger.js';
import { decryptSecret, encryptSecret, generateId } from '../crypto.ts';
import { getStore, saveStore } from '../store.ts';
import type { FileLocationRecord, ProviderAccountRecord } from '../types.ts';
import type {
  ProviderDownloadResult,
  ProviderStatusResult,
  ProviderUploadResult,
  StorageProviderAdapter,
} from './types.ts';

interface PendingMtprotoLogin {
  client: TelegramClient;
  apiId: number;
  apiHash: string;
  phoneNumber: string;
  phoneCodeHash: string;
  expiresAt: number;
}

const globalMtproto = globalThis as typeof globalThis & {
  __ffMtprotoPending?: Map<string, PendingMtprotoLogin>;
  __ffMtprotoClients?: Map<string, TelegramClient>;
};

const pendingLogins = (globalMtproto.__ffMtprotoPending ??= new Map());
const activeClients = (globalMtproto.__ffMtprotoClients ??= new Map());

function makeQuietLogger() {
  const logger = new Logger(LogLevel.NONE);
  return logger;
}

export function resolveMtprotoCredentials(
  account?: ProviderAccountRecord | null,
  overrideApiId?: string | number,
  overrideApiHash?: string,
): { apiId: number; apiHash: string } | null {
  const rawId =
    overrideApiId ??
    account?.config['apiId'] ??
    process.env['TELEGRAM_API_ID'] ??
    '';
  const rawHash =
    (overrideApiHash && overrideApiHash.trim()) ||
    (account?.config['encryptedApiHash']
      ? decryptSecret(String(account.config['encryptedApiHash'])) || ''
      : '') ||
    process.env['TELEGRAM_API_HASH'] ||
    '';

  const apiId = Number(String(rawId).trim());
  const apiHash = String(rawHash).trim();
  if (!Number.isInteger(apiId) || apiId <= 0 || apiHash.length < 16) {
    return null;
  }
  return { apiId, apiHash };
}

export async function clearPendingMtprotoLogin(ownerId: string): Promise<void> {
  const existing = pendingLogins.get(ownerId);
  if (existing) {
    pendingLogins.delete(ownerId);
    await existing.client.disconnect().catch(() => {});
  }
}

export async function saveMtprotoApiCredentials(
  ownerId: string,
  apiIdInput: string | number,
  apiHashInput: string,
): Promise<{ apiId: number }> {
  const apiId = Number(String(apiIdInput).trim());
  const apiHash = String(apiHashInput).trim();
  if (!Number.isInteger(apiId) || apiId <= 0) {
    throw new Error('Enter a valid numeric Telegram API ID from my.telegram.org.');
  }
  if (apiHash.length < 16) {
    throw new Error('Enter a valid Telegram API Hash from my.telegram.org.');
  }
  const store = getStore();
  const now = new Date().toISOString();
  let acc = store.providerAccounts.find(
    (a) => a.ownerId === ownerId && a.providerId === 'telegram_mtproto',
  );
  if (!acc) {
    acc = {
      id: generateId('prv'),
      ownerId,
      providerId: 'telegram_mtproto',
      label: 'Telegram User Session',
      status: 'pending_auth',
      encryptedSecret: null,
      config: {
        apiId,
        encryptedApiHash: encryptSecret(apiHash),
        targetChat: 'me',
      },
      lastCheckedAt: now,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    store.providerAccounts.push(acc);
  } else {
    acc.config = {
      ...acc.config,
      apiId,
      encryptedApiHash: encryptSecret(apiHash),
    };
    acc.updatedAt = now;
  }
  saveStore();
  return { apiId };
}

function normalizeDigits(input: string): string {
  return input
    .replace(/[\u09E6-\u09EF]/g, (d) => String(d.charCodeAt(0) - 0x09e6))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function normalizeTelegramPhone(raw: string): string {
  const ascii = normalizeDigits(String(raw || ''));
  // Keep digits and a single leading plus sign only (strips spaces, dashes, invisible bidi marks)
  let cleaned = ascii.replace(/[\s\-().\u200B-\u200F\u202A-\u202E\u00A0]/g, '');
  const hasPlus = cleaned.startsWith('+');
  let digits = cleaned.replace(/\D/g, '');

  // Convert international "00" prefix to "+"
  if (!hasPlus && digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  // Fix common Bangladesh mistakes:
  // 1) Local 11-digit mobile (01XXXXXXXXX) -> +8801XXXXXXXXX
  if (/^01[3-9]\d{8}$/.test(digits)) {
    return `+88${digits}`;
  }
  // 2) Accidental trunk 0 after +880 (88001XXXXXXXXX) -> +8801XXXXXXXXX
  if (/^88001[3-9]\d{8}$/.test(digits)) {
    return `+880${digits.slice(4)}`;
  }

  cleaned = `+${digits}`;
  return cleaned;
}

export async function startMtprotoLogin(
  ownerId: string,
  phoneNumber: string,
  overrideApiId?: string | number,
  overrideApiHash?: string,
): Promise<{ sent: boolean; isCodeViaApp: boolean; phoneNumber: string }> {
  const cleanPhone = normalizeTelegramPhone(phoneNumber);
  if (!/^\+[1-9]\d{6,14}$/.test(cleanPhone)) {
    throw new Error(
      'Enter a valid phone number with country code (for example: +8801712345678, without an extra 0 after +880).',
    );
  }

  const store = getStore();
  const existingAcc = store.providerAccounts.find(
    (a) => a.ownerId === ownerId && a.providerId === 'telegram_mtproto',
  );

  // Save inline API credentials if supplied
  if (overrideApiId && overrideApiHash) {
    await saveMtprotoApiCredentials(ownerId, overrideApiId, overrideApiHash);
  }

  const updatedAcc = store.providerAccounts.find(
    (a) => a.ownerId === ownerId && a.providerId === 'telegram_mtproto',
  );
  const creds = resolveMtprotoCredentials(updatedAcc ?? existingAcc, overrideApiId, overrideApiHash);
  if (!creds) {
    throw new Error(
      'Enter your Telegram API ID and API Hash (from my.telegram.org) to start MTProto login.',
    );
  }

  await clearPendingMtprotoLogin(ownerId);

  const client = new TelegramClient(new StringSession(''), creds.apiId, creds.apiHash, {
    connectionRetries: 3,
    baseLogger: makeQuietLogger(),
  });

  try {
    await client.connect();
    const sent = await client.sendCode({ apiId: creds.apiId, apiHash: creds.apiHash }, cleanPhone);
    pendingLogins.set(ownerId, {
      client,
      apiId: creds.apiId,
      apiHash: creds.apiHash,
      phoneNumber: cleanPhone,
      phoneCodeHash: sent.phoneCodeHash,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    return {
      sent: true,
      isCodeViaApp: Boolean(sent.isCodeViaApp),
      phoneNumber: cleanPhone,
    };
  } catch (err) {
    await client.disconnect().catch(() => {});
    const msg = err instanceof Error ? err.message : 'Failed to send Telegram verification code';
    throw new Error(friendlyTelegramError(msg));
  }
}

async function finalizeMtprotoSession(
  ownerId: string,
  client: TelegramClient,
  apiId: number,
  apiHash: string,
): Promise<{ account: ProviderAccountRecord; user: { id: string; username?: string; firstName?: string } }> {
  const sessionString = client.session.save() as unknown as string;
  const me = (await client.getMe()) as Api.User;
  const displayName = [me.firstName, me.lastName].filter(Boolean).join(' ').trim() || me.username || 'Telegram User';
  const username = me.username || '';

  const store = getStore();
  const now = new Date().toISOString();
  let acc = store.providerAccounts.find(
    (a) => a.ownerId === ownerId && a.providerId === 'telegram_mtproto',
  );
  if (!acc) {
    acc = {
      id: generateId('prv'),
      ownerId,
      providerId: 'telegram_mtproto',
      label: username ? `@${username}` : displayName,
      status: 'connected',
      encryptedSecret: encryptSecret(sessionString),
      config: {
        apiId,
        encryptedApiHash: encryptSecret(apiHash),
        username,
        firstName: displayName,
        telegramUserId: me.id.toString(),
        targetChat: 'me',
      },
      lastCheckedAt: now,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    store.providerAccounts.push(acc);
  } else {
    acc.label = username ? `@${username}` : displayName;
    acc.status = 'connected';
    acc.encryptedSecret = encryptSecret(sessionString);
    acc.config = {
      ...acc.config,
      apiId,
      encryptedApiHash: encryptSecret(apiHash),
      username,
      firstName: displayName,
      telegramUserId: me.id.toString(),
      targetChat: acc.config['targetChat'] || 'me',
    };
    acc.lastCheckedAt = now;
    acc.lastError = null;
    acc.updatedAt = now;
  }
  saveStore();

  // Cache live client for immediate uploads/downloads
  const prev = activeClients.get(acc.id);
  if (prev && prev !== client) {
    await prev.disconnect().catch(() => {});
  }
  activeClients.set(acc.id, client);
  pendingLogins.delete(ownerId);

  return {
    account: acc,
    user: { id: me.id.toString(), username, firstName: displayName },
  };
}

export async function verifyMtprotoCode(
  ownerId: string,
  phoneCode: string,
): Promise<
  | { status: 'needs_password' }
  | { status: 'connected'; account: ProviderAccountRecord; user: { id: string; username?: string; firstName?: string } }
> {
  const pending = pendingLogins.get(ownerId);
  if (!pending || pending.expiresAt <= Date.now()) {
    await clearPendingMtprotoLogin(ownerId);
    throw new Error('Verification session expired. Request a new code.');
  }
  const cleanCode = phoneCode.replace(/\D/g, '').trim();
  if (!cleanCode) {
    throw new Error('Enter the verification code sent to your Telegram app.');
  }

  try {
    await pending.client.invoke(
      new Api.auth.SignIn({
        phoneNumber: pending.phoneNumber,
        phoneCodeHash: pending.phoneCodeHash,
        phoneCode: cleanCode,
      }),
    );
    const finalized = await finalizeMtprotoSession(
      ownerId,
      pending.client,
      pending.apiId,
      pending.apiHash,
    );
    return { status: 'connected', ...finalized };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const errObj = err as { errorMessage?: string };
    if (errObj?.errorMessage === 'SESSION_PASSWORD_NEEDED' || errMsg.includes('SESSION_PASSWORD_NEEDED')) {
      return { status: 'needs_password' };
    }
    throw new Error(friendlyTelegramError(errMsg));
  }
}

export async function verifyMtprotoPassword(
  ownerId: string,
  password: string,
): Promise<{
  status: 'connected';
  account: ProviderAccountRecord;
  user: { id: string; username?: string; firstName?: string };
}> {
  const pending = pendingLogins.get(ownerId);
  if (!pending || pending.expiresAt <= Date.now()) {
    await clearPendingMtprotoLogin(ownerId);
    throw new Error('Login session expired. Start again with your phone number.');
  }
  if (!password) {
    throw new Error('Enter your Telegram two-step verification password.');
  }

  try {
    const passwordInfo = await pending.client.invoke(new Api.account.GetPassword());
    const srp = await computeCheck(passwordInfo, password);
    await pending.client.invoke(new Api.auth.CheckPassword({ password: srp }));
    const finalized = await finalizeMtprotoSession(
      ownerId,
      pending.client,
      pending.apiId,
      pending.apiHash,
    );
    return { status: 'connected', ...finalized };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Two-step verification failed';
    throw new Error(friendlyTelegramError(msg));
  }
}

function friendlyTelegramError(raw: string): string {
  if (raw.includes('PHONE_CODE_INVALID')) return 'The verification code is incorrect.';
  if (raw.includes('PHONE_CODE_EXPIRED')) return 'That verification code expired. Request a new one.';
  if (raw.includes('PHONE_NUMBER_INVALID')) {
    return 'Telegram rejected this phone number. Use E.164 format with country code and no extra 0 (e.g. +8801712345678), and make sure it has an active Telegram account.';
  }
  if (raw.includes('PASSWORD_HASH_INVALID')) return 'Incorrect two-step verification password.';
  if (raw.includes('API_ID_INVALID')) return 'Invalid Telegram API ID or API Hash.';
  if (raw.includes('FLOOD_WAIT')) return 'Telegram rate limit reached (Flood Wait). Please wait a few minutes and try again.';
  return raw;
}

async function getConnectedClient(account?: ProviderAccountRecord | null): Promise<TelegramClient> {
  if (!account || account.status !== 'connected' || !account.encryptedSecret) {
    throw new Error('Telegram User Session is not connected. Sign in under Settings > Storage.');
  }
  const existing = activeClients.get(account.id);
  if (existing && existing.connected) return existing;

  const sessionString = decryptSecret(account.encryptedSecret);
  if (!sessionString) throw new Error('Stored Telegram session could not be decrypted.');
  const creds = resolveMtprotoCredentials(account);
  if (!creds) throw new Error('Telegram API ID / Hash missing for MTProto session.');

  const client = new TelegramClient(new StringSession(sessionString), creds.apiId, creds.apiHash, {
    connectionRetries: 3,
    baseLogger: makeQuietLogger(),
  });
  await client.connect();
  activeClients.set(account.id, client);
  return client;
}

export async function disconnectMtprotoAccount(accountId: string): Promise<void> {
  const client = activeClients.get(accountId);
  if (client) {
    activeClients.delete(accountId);
    await client.disconnect().catch(() => {});
  }
}

export const telegramMtprotoAdapter: StorageProviderAdapter = {
  providerId: 'telegram_mtproto',

  async getStatus(account?: ProviderAccountRecord | null): Promise<ProviderStatusResult> {
    const creds = resolveMtprotoCredentials(account);
    const connected = Boolean(account && account.status === 'connected' && account.encryptedSecret);
    const username = account?.config['username'] ? `@${String(account.config['username'])}` : '';
    return {
      providerId: 'telegram_mtproto',
      available: true,
      connected,
      label: connected ? username || account?.label || 'Telegram User Session' : 'Telegram User Session',
      details: connected
        ? `Ready for live-streaming photos, videos, audio, and PDFs (Saved Messages).`
        : creds
          ? 'API credentials saved — enter your phone number to complete login.'
          : 'Sign in directly with your Telegram API ID, API Hash, and phone number.',
    };
  },

  async upload(fileId, fileName, mimeType, buffer, account, options): Promise<ProviderUploadResult> {
    const client = await getConnectedClient(account);
    const targetChat = String(account?.config['targetChat'] || 'me').trim() || 'me';
    const ext = path.extname(fileName).replace(/^\./, '').toLowerCase();
    const safeMime = (mimeType || '').toLowerCase();
    const isImage =
      safeMime.startsWith('image/') ||
      ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic'].includes(ext);
    const isVideo =
      safeMime.startsWith('video/') ||
      ['mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v'].includes(ext);
    const isAudio =
      safeMime.startsWith('audio/') ||
      ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'].includes(ext);
    const isMedia = isImage || isVideo || isAudio;

    const attributes: Api.TypeDocumentAttribute[] = [];
    if (isVideo) {
      attributes.push(
        new Api.DocumentAttributeVideo({
          duration: 0,
          w: 1280,
          h: 720,
          supportsStreaming: true,
        }),
      );
    }

    // Reuse existing assembled file path if provided; otherwise write temp file for GramJS >20 MB
    let tmpPath = '';
    let ownsTmp = false;
    if (options?.filePath) {
      tmpPath = options.filePath;
    } else {
      const tmpName = `ff_${fileId}_${path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      tmpPath = path.join(os.tmpdir(), tmpName);
      await fs.writeFile(tmpPath, buffer);
      ownsTmp = true;
    }

    const startTime = Date.now();
    const workers =
      buffer.length > 15 * 1024 * 1024
        ? 12
        : buffer.length > 4 * 1024 * 1024
          ? 8
          : buffer.length > 1024 * 1024
            ? 4
            : 2;

    try {
      const customFile = new CustomFile(fileName, buffer.length, tmpPath, buffer);
      const sendOnce = async (c: TelegramClient) =>
        c.sendFile(targetChat, {
          file: customFile,
          caption: `FileForge · ${fileName}`,
          forceDocument: !isMedia,
          attributes: attributes.length > 0 ? attributes : undefined,
          workers,
          progressCallback: (progress: number) => {
            if (!options?.onProgress) return;
            const uploadedBytes = Math.round(Math.min(1, Math.max(0, progress)) * buffer.length);
            const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
            options.onProgress(uploadedBytes, buffer.length, uploadedBytes / elapsedSec);
          },
        });

      let message;
      try {
        message = await sendOnce(client);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('Not connected') ||
          msg.includes('CONNECTION') ||
          msg.includes('TIMEOUT') ||
          msg.includes('Socket')
        ) {
          await client.connect();
          message = await sendOnce(client);
        } else {
          throw err;
        }
      }

      const msgId = (message as unknown as { id: number }).id;
      return {
        remoteId: `${targetChat}:${msgId}`,
        remotePath: `telegram-mtproto://${targetChat}/${msgId}`,
        remoteMeta: {
          messageId: msgId,
          chatId: targetChat,
          mimeType: safeMime || 'application/octet-stream',
          streamable: isMedia,
        },
      };
    } finally {
      if (ownsTmp) {
        await fs.unlink(tmpPath).catch(() => {});
      }
    }
  },

  async download(location: FileLocationRecord, account): Promise<ProviderDownloadResult> {
    const client = await getConnectedClient(account);
    const chatId = String(location.remoteMeta?.['chatId'] ?? 'me');
    const messageId = Number(location.remoteMeta?.['messageId']);
    if (!Number.isFinite(messageId) || messageId <= 0) {
      throw new Error('Telegram MTProto message reference missing.');
    }

    const messages = await client.getMessages(chatId, { ids: [messageId] });
    const msg = messages?.[0];
    if (!msg || !msg.media) {
      throw new Error('Media message is no longer available in Telegram.');
    }
    const downloaded = await client.downloadMedia(msg, {});
    if (!downloaded) {
      throw new Error('Failed to download media from Telegram MTProto.');
    }
    const buffer = Buffer.isBuffer(downloaded)
      ? downloaded
      : Buffer.from(downloaded as string, 'binary');
    return {
      buffer,
      contentType: String(location.remoteMeta?.['mimeType'] ?? 'application/octet-stream'),
    };
  },

  async delete(location: FileLocationRecord, account): Promise<void> {
    try {
      if (!account || account.status !== 'connected') return;
      const client = await getConnectedClient(account);
      const chatId = String(location.remoteMeta?.['chatId'] ?? 'me');
      const messageId = Number(location.remoteMeta?.['messageId']);
      if (Number.isFinite(messageId) && messageId > 0) {
        await client.deleteMessages(chatId, [messageId], { revoke: true });
      }
    } catch {
      // Do not fail logical deletion if Telegram message was already removed
    }
  },
};
