import { decryptSecret } from '../crypto.ts';
import type { FileLocationRecord, ProviderAccountRecord } from '../types.ts';
import type {
  ProviderDownloadResult,
  ProviderStatusResult,
  ProviderUploadResult,
  StorageProviderAdapter,
} from './types.ts';

const TG_BOT_API = 'https://api.telegram.org';
const MAX_BOT_UPLOAD_BYTES = 50 * 1024 * 1024; // Official Telegram Bot API sendDocument limit

function getBotToken(account?: ProviderAccountRecord | null): string {
  if (!account || !account.encryptedSecret) {
    throw new Error('Telegram Bot token is not configured');
  }
  const token = decryptSecret(account.encryptedSecret);
  if (!token) throw new Error('Stored Telegram Bot token could not be decrypted');
  return token;
}

export async function verifyTelegramBot(token: string) {
  const res = await fetch(`${TG_BOT_API}/bot${encodeURIComponent(token)}/getMe`);
  const payload = (await res.json()) as {
    ok: boolean;
    description?: string;
    result?: { id: number; username?: string; first_name?: string; can_read_all_group_messages?: boolean };
  };
  if (!res.ok || !payload.ok || !payload.result) {
    throw new Error(payload.description || `Telegram Bot API rejected token (HTTP ${res.status})`);
  }
  return payload.result;
}

export async function sendTelegramBotMessage(token: string, chatId: string, text: string) {
  const res = await fetch(`${TG_BOT_API}/bot${encodeURIComponent(token)}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: text.slice(0, 4000),
      disable_web_page_preview: true,
    }),
  });
  const payload = (await res.json()) as { ok: boolean; description?: string; result?: { message_id: number } };
  if (!res.ok || !payload.ok) {
    throw new Error(payload.description || `Failed to send Telegram message (HTTP ${res.status})`);
  }
  return payload.result;
}

export const telegramBotAdapter: StorageProviderAdapter = {
  providerId: 'telegram_bot',

  async getStatus(account): Promise<ProviderStatusResult> {
    if (!account || account.status !== 'connected' || !account.encryptedSecret) {
      return {
        providerId: 'telegram_bot',
        available: true,
        connected: false,
        label: 'Telegram Bot API',
        details: 'Connect a bot token for small uploads (up to 50 MB), notifications, and file forwarding.',
      };
    }
    const username = account.config['username'] ? `@${String(account.config['username'])}` : account.label;
    return {
      providerId: 'telegram_bot',
      available: true,
      connected: true,
      label: username,
      details: account.config['defaultChatId']
        ? `Ready · Default chat ${String(account.config['defaultChatId'])}`
        : 'Connected — set a Default Chat ID to enable uploads and notifications.',
    };
  },

  async upload(fileId, fileName, mimeType, buffer, account, options): Promise<ProviderUploadResult> {
    const token = getBotToken(account);
    const chatId = String(account?.config['defaultChatId'] ?? '').trim();
    if (!chatId) {
      throw new Error('Set a Default Chat ID for your Telegram Bot in Settings before uploading.');
    }
    if (buffer.length > MAX_BOT_UPLOAD_BYTES) {
      throw new Error(
        'Telegram Bot API limits direct uploads to 50 MB. Route larger files to MTProto User Session or Local Vault.',
      );
    }

    const startTime = Date.now();
    options?.onProgress?.(Math.round(buffer.length * 0.15), buffer.length, 0);

    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('caption', `FileForge · ${fileName} (${fileId})`);
    const blob = new Blob([new Uint8Array(buffer)], { type: mimeType || 'application/octet-stream' });
    form.append('document', blob, fileName);

    const res = await fetch(`${TG_BOT_API}/bot${encodeURIComponent(token)}/sendDocument`, {
      method: 'POST',
      body: form,
    });
    const payload = (await res.json()) as {
      ok: boolean;
      description?: string;
      result?: {
        message_id: number;
        chat: { id: number };
        document?: { file_id: string; file_unique_id: string; file_size?: number };
      };
    };

    if (!res.ok || !payload.ok || !payload.result?.document?.file_id) {
      throw new Error(payload.description || `Telegram Bot upload failed (HTTP ${res.status})`);
    }
    const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
    options?.onProgress?.(buffer.length, buffer.length, buffer.length / elapsedSec);

    return {
      remoteId: payload.result.document.file_id,
      remotePath: `telegram-bot://${payload.result.chat.id}/${payload.result.message_id}`,
      remoteMeta: {
        fileId: payload.result.document.file_id,
        fileUniqueId: payload.result.document.file_unique_id,
        messageId: payload.result.message_id,
        chatId: String(payload.result.chat.id),
      },
    };
  },

  async download(location: FileLocationRecord, account): Promise<ProviderDownloadResult> {
    const token = getBotToken(account);
    const tgFileId = String(location.remoteMeta?.['fileId'] ?? location.remoteId);
    if (!tgFileId) throw new Error('Telegram file_id missing');

    const infoRes = await fetch(
      `${TG_BOT_API}/bot${encodeURIComponent(token)}/getFile?file_id=${encodeURIComponent(tgFileId)}`,
    );
    const info = (await infoRes.json()) as {
      ok: boolean;
      description?: string;
      result?: { file_path?: string };
    };
    if (!infoRes.ok || !info.ok || !info.result?.file_path) {
      throw new Error(info.description || 'Could not resolve Telegram file path (files >20 MB require MTProto download)');
    }

    const fileRes = await fetch(
      `${TG_BOT_API}/file/bot${encodeURIComponent(token)}/${info.result.file_path}`,
    );
    if (!fileRes.ok) {
      throw new Error(`Telegram file download failed (HTTP ${fileRes.status})`);
    }
    const arr = await fileRes.arrayBuffer();
    return {
      buffer: Buffer.from(arr),
      contentType: fileRes.headers.get('content-type') || undefined,
    };
  },

  async delete(): Promise<void> {
    // Deleting the logical record keeps the user's Telegram message history safe unless explicitly deleted in Telegram.
  },
};
