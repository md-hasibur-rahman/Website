import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  decryptSecret,
  encryptSecret,
  generateApiToken,
  generateId,
  generateSlug,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from './server/crypto.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteOAuthSession,
  getOAuthSession,
  getRedirectUri,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveOAuthSession,
} from './server/oauthHelpers.ts';
import { hasScope, requireApiAuth, type AuthenticatedRequest } from './server/auth.ts';
import {
  CHUNKS_DIR,
  addAuditLog,
  cleanupExpiredChunks,
  deletePreview,
  getOrCreateSettings,
  getStore,
  readPreviewPath,
  safeJoin,
  saveStore,
  saveStoreSoon,
  toPublicApiToken,
  toPublicProviderAccount,
  writePreview,
} from './server/store.ts';
import { extractFilePreviewAndMetadata, getExtension } from './server/previewEngine.ts';
import {
  browseGitHubRepo,
  extractGitHubRateLimit,
  listGitHubRepos,
  verifyGitHubToken,
  warmGitHubVaultCache,
} from './server/providers/githubAdapter.ts';
import {
  sendTelegramBotMessage,
  verifyTelegramBot,
} from './server/providers/telegramBotAdapter.ts';
import {
  disconnectMtprotoAccount,
  saveMtprotoApiCredentials,
  startMtprotoLogin,
  verifyMtprotoCode,
  verifyMtprotoPassword,
} from './server/providers/telegramMtprotoAdapter.ts';
import {
  PROVIDER_ADAPTERS,
  getActiveAccount,
  resolveUploadProvider,
} from './server/providers/router.ts';
import { buildOpenApiSpec } from './server/openapi.ts';
import type {
  AlbumRecord,
  ApiClientRecord,
  DefaultProviderSetting,
  DownloadLinkRecord,
  FileLocationRecord,
  FileRecord,
  LinkMode,
  PendingChunkSession,
  ProviderAccountRecord,
  StorageProviderId,
  UploadJobRecord,
} from './server/types.ts';

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_SCOPE = 'read:user repo';

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_BASE = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

const app = express();
// Trust Nginx reverse proxy so Secure cookies work properly behind TLS termination.
app.set('trust proxy', 1);
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(cookieParser());

// Use memory storage for direct API uploads (no artificial small frontend cap; 512MB server safety ceiling)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 512 * 1024 * 1024 },
});

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sendBufferWithRange(
  req: Request,
  res: Response,
  buffer: Buffer,
  mimeType: string,
  disposition: string,
): void {
  const total = buffer.length;
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', disposition);
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const range = req.headers.range;
  if (range && /^bytes=\d*-\d*$/.test(range)) {
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = startStr ? parseInt(startStr, 10) : 0;
    const end = endStr ? Math.min(total - 1, parseInt(endStr, 10)) : total - 1;
    if (start >= 0 && start <= end && end < total) {
      const chunk = buffer.subarray(start, end + 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(chunk.length));
      res.end(chunk);
      return;
    }
  }

  res.setHeader('Content-Length', String(total));
  res.send(buffer);
}

function getLinkStatus(link: DownloadLinkRecord): 'active' | 'expired' | 'revoked' {
  if (link.revoked) return 'revoked';
  if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) return 'expired';
  if (link.maxDownloads !== null && link.downloadCount >= link.maxDownloads) return 'expired';
  return 'active';
}

function cleanSlug(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function previewExtFromMime(mime: string): string {
  const m = (mime || '').toLowerCase();
  if (m.includes('webp')) return '.webp';
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('gif')) return '.gif';
  if (m.includes('icon') || m.includes('x-icon')) return '.ico';
  if (m.includes('svg')) return '.svg';
  return '.png';
}

const PROVIDER_DISPLAY: Record<StorageProviderId, string> = {
  local: 'Local Vault',
  github_oauth: 'GitHub Releases',
  github_pat: 'GitHub Releases',
  telegram_bot: 'Telegram Bot',
  telegram_mtproto: 'Telegram',
};

const activeFinalizeSessions = new Set<string>();
const sessionToJobId = new Map<
  string,
  { jobId: string; ownerId: string; expiresAt: number }
>();
const completedJobResults = new Map<
  string,
  { file: FileRecord; duplicate: { id: string; name: string } | null; expiresAt: number }
>();

function pruneJobCache() {
  const now = Date.now();
  for (const [k, v] of completedJobResults) {
    if (v.expiresAt <= now) completedJobResults.delete(k);
  }
  for (const [k, v] of sessionToJobId) {
    if (v.expiresAt <= now) sessionToJobId.delete(k);
  }
}

async function processAndSaveFile(params: {
  ownerId: string;
  actor: string;
  originalName: string;
  claimedMime: string;
  buffer: Buffer;
  filePath?: string;
  precomputedChecksum?: string;
  thumbnailBuffer?: Buffer | null;
  thumbnailMime?: string | null;
  requestedProvider?: DefaultProviderSetting;
  albumId?: string | null;
  folderId?: string | null;
  existingJobId?: string | null;
  onStage?: (stageMessage: string, pct: number, speedBps?: number) => void;
}): Promise<{ file: FileRecord; job: UploadJobRecord; duplicate: FileRecord | null }> {
  const store = getStore();
  const settings = getOrCreateSettings(params.ownerId);
  const fileId = generateId('fil');
  const now = new Date().toISOString();
  const checksum = params.precomputedChecksum || sha256Hex(params.buffer);

  const existingDuplicate =
    store.files.find((f) => f.ownerId === params.ownerId && f.checksumSha256 === checksum) ?? null;

  const { providerId, account } = resolveUploadProvider(
    params.ownerId,
    settings,
    params.requestedProvider,
    params.buffer.length,
    params.originalName,
    params.claimedMime,
  );

  let job = params.existingJobId
    ? store.uploadJobs.find((j) => j.id === params.existingJobId && j.ownerId === params.ownerId)
    : undefined;

  const destName = PROVIDER_DISPLAY[providerId] || providerId;
  if (!job) {
    job = {
      id: generateId('upl'),
      ownerId: params.ownerId,
      fileName: params.originalName,
      sizeBytes: params.buffer.length,
      bytesUploaded: 0,
      providerId,
      albumId: params.albumId || null,
      status: 'uploading',
      progressPct: 12,
      fileId,
      errorMessage: null,
      stageMessage: `Uploading to ${destName}…`,
      speedBps: 0,
      chunked: false,
      totalChunks: 1,
      uploadedChunks: [],
      retries: 0,
      createdAt: now,
      updatedAt: now,
    };
    store.uploadJobs.unshift(job);
    if (store.uploadJobs.length > 200) {
      store.uploadJobs = store.uploadJobs.slice(0, 200);
    }
  } else {
    job.status = 'uploading';
    job.providerId = providerId;
    job.fileId = fileId;
    job.stageMessage = `Uploading to ${destName}…`;
    job.progressPct = 12;
    job.updatedAt = now;
  }
  saveStoreSoon(100);

  // Run Universal Metadata Extraction AND remote streaming upload IN PARALLEL for maximum speed!
  params.onStage?.(`Uploading to ${destName}…`, 12);
  const adapter = PROVIDER_ADAPTERS[providerId];

  const metaPromise = Promise.resolve().then(() =>
    extractFilePreviewAndMetadata(params.buffer, params.originalName, params.claimedMime),
  );

  const uploadPromise = adapter.upload(
    fileId,
    params.originalName,
    params.claimedMime || 'application/octet-stream',
    params.buffer,
    account,
    {
      filePath: params.filePath,
      onProgress: (uploadedBytes, totalBytes, speedBps) => {
        const frac = totalBytes > 0 ? Math.min(1, uploadedBytes / totalBytes) : 1;
        const pct = Math.min(98, Math.max(12, Math.round(12 + frac * 86)));
        job!.bytesUploaded = uploadedBytes;
        job!.progressPct = pct;
        job!.speedBps = Math.round(speedBps);
        job!.stageMessage = `Uploading to ${destName}… ${Math.round(frac * 100)}%`;
        job!.updatedAt = new Date().toISOString();
        params.onStage?.(job!.stageMessage, pct, speedBps);
      },
    },
  );

  let uploadResult;
  let extractionResult;
  try {
    [extractionResult, uploadResult] = await Promise.all([metaPromise, uploadPromise]);
  } catch (err) {
    job.status = 'failed';
    job.errorMessage = err instanceof Error ? err.message : 'Storage upload failed';
    job.stageMessage = 'Upload failed';
    job.updatedAt = new Date().toISOString();
    saveStore();
    throw err;
  }

  const { signature, metadata, extractedThumbnail } = extractionResult;

  let previewKey: string | null = null;
  let previewMime: string | null = null;
  let previewSource: FileRecord['preview']['source'] = 'none';

  if (extractedThumbnail) {
    const ext = previewExtFromMime(extractedThumbnail.mimeType);
    previewKey = `${fileId}_thumb${ext}`;
    writePreview(previewKey, extractedThumbnail.buffer);
    previewMime = extractedThumbnail.mimeType;
    previewSource = extractedThumbnail.source;
  } else if (params.thumbnailBuffer && params.thumbnailBuffer.length > 0) {
    previewKey = `${fileId}_thumb.webp`;
    writePreview(previewKey, params.thumbnailBuffer);
    previewMime = params.thumbnailMime || 'image/webp';
    previewSource = 'client_canvas';
  }

  job.status = 'processing';
  job.progressPct = 99;
  job.bytesUploaded = params.buffer.length;
  job.stageMessage = 'Saving file record & link…';
  job.updatedAt = new Date().toISOString();

  const location: FileLocationRecord = {
    id: generateId('loc'),
    fileId,
    providerId,
    providerAccountId: account?.id ?? null,
    remoteId: uploadResult.remoteId,
    remotePath: uploadResult.remotePath,
    remoteMeta: uploadResult.remoteMeta,
    isPrimary: true,
    verifiedAt: new Date().toISOString(),
    createdAt: now,
  };

  const fileRecord: FileRecord = {
    id: fileId,
    ownerId: params.ownerId,
    name: params.originalName,
    originalName: params.originalName,
    category: signature.category,
    mimeType: signature.detectedMime,
    detectedMimeType: signature.detectedMime,
    extension: getExtension(params.originalName),
    sizeBytes: params.buffer.length,
    checksumSha256: checksum,
    albumId: params.albumId || null,
    folderId: params.folderId || null,
    primaryProviderId: providerId,
    status: 'ready',
    statusMessage: existingDuplicate
      ? `Matches existing file "${existingDuplicate.name}"`
      : null,
    duplicateOfFileId: existingDuplicate?.id ?? null,
    hasThumbnail: Boolean(previewKey),
    metadata,
    preview: {
      fileId,
      objectKey: previewKey,
      mimeType: previewMime,
      width: metadata.width,
      height: metadata.height,
      status: previewKey ? 'ready' : 'none',
      source: previewSource,
      updatedAt: new Date().toISOString(),
    },
    locations: [location],
    createdAt: now,
    updatedAt: new Date().toISOString(),
  };

  store.files.unshift(fileRecord);

  // Automatically create a shareable download link (/d/:slug) on every upload
  const stem = cleanSlug(path.basename(fileRecord.name, path.extname(fileRecord.name))).slice(0, 28);
  let autoSlug = stem ? `${stem}-${generateSlug(5)}` : generateSlug(8);
  while (store.links.some((l) => l.slug === autoSlug)) {
    autoSlug = generateSlug(8);
  }
  const autoLink: DownloadLinkRecord = {
    id: generateId('lnk'),
    ownerId: params.ownerId,
    fileId: fileRecord.id,
    slug: autoSlug,
    mode: 'download',
    passwordHash: null,
    expiresAt: null,
    maxDownloads: null,
    downloadCount: 0,
    revoked: false,
    lastAccessedAt: null,
    createdAt: now,
  };
  store.links.unshift(autoLink);

  job.status = 'completed';
  job.progressPct = 100;
  job.updatedAt = new Date().toISOString();
  saveStore();

  addAuditLog(
    params.ownerId,
    'file.upload',
    'file',
    fileRecord.id,
    `Uploaded "${fileRecord.name}" (${fileRecord.sizeBytes} bytes) to ${providerId} · /d/${autoLink.slug}`,
    params.actor,
  );

  // Optional real Telegram Bot notification if enabled in Smart Router
  if (settings.smartRouting.notifications === 'telegram_bot' && providerId !== 'telegram_bot') {
    const botAcc = getActiveAccount(params.ownerId, 'telegram_bot');
    const chatId = String(botAcc?.config['defaultChatId'] ?? '').trim();
    if (botAcc?.encryptedSecret && chatId) {
      const token = decryptSecret(botAcc.encryptedSecret);
      if (token) {
        sendTelegramBotMessage(
          token,
          chatId,
          `FileForge upload complete\nName: ${fileRecord.name}\nSize: ${(fileRecord.sizeBytes / 1024).toFixed(1)} KB\nProvider: ${providerId}`,
        ).catch((e) => console.warn('[Telegram Notify] skipped:', e?.message || e));
      }
    }
  }

  return { file: fileRecord, job, duplicate: existingDuplicate };
}

async function resolveFileBinary(file: FileRecord): Promise<{ buffer: Buffer; mimeType: string }> {
  const store = getStore();
  const primary = file.locations.find((l) => l.isPrimary) ?? file.locations[0];
  if (!primary) {
    throw new Error('No storage location registered for this file');
  }
  const adapter = PROVIDER_ADAPTERS[primary.providerId];
  const account = primary.providerAccountId
    ? store.providerAccounts.find((a) => a.id === primary.providerAccountId) ?? null
    : getActiveAccount(file.ownerId, primary.providerId);

  const downloaded = await adapter.download(primary, account);
  return {
    buffer: downloaded.buffer,
    mimeType: file.mimeType || downloaded.contentType || 'application/octet-stream',
  };
}

// ---------------------------------------------------------------------------
// OpenAPI 3.1 Specification (Public Read)
// ---------------------------------------------------------------------------
app.get('/api/v1/openapi.json', (req, res) => {
  res.json(buildOpenApiSpec(req));
});

// ---------------------------------------------------------------------------
// Health Check
// ---------------------------------------------------------------------------
app.get('/api/v1/health', (_req, res) => {
  res.json({ ok: true, service: 'FileForge API', version: '1.0.0' });
});

// ---------------------------------------------------------------------------
// GitHub OAuth 2.0 Popup Flow (Strict AI Studio Iframe & CSRF Rules)
// ---------------------------------------------------------------------------
app.get('/api/auth/url', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const clientId = process.env['GITHUB_CLIENT_ID'];
  if (!clientId || !process.env['GITHUB_CLIENT_SECRET']) {
    res.status(400).json({
      error:
        'GitHub OAuth requires GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in Settings > Secrets.',
    });
    return;
  }

  const { state, nonce } = createOAuthState(req.auth!.uid);
  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...STATE_COOKIE_BASE,
    maxAge: 10 * 60 * 1000,
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri('/auth/callback'),
    response_type: 'code',
    scope: GITHUB_SCOPE,
    state,
  });
  res.json({ url: `${GITHUB_AUTHORIZE_URL}?${params.toString()}` });
});

app.get(['/auth/callback', '/auth/callback/'], async (req: Request, res: Response) => {
  const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

  res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_BASE);

  const consumed = consumeOAuthState(state, stateNonce);
  if (error || !code || !consumed.valid || !consumed.ownerUid) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state'));
    return;
  }

  try {
    const tokenResp = await fetch(GITHUB_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: process.env['GITHUB_CLIENT_ID'] || '',
        client_secret: process.env['GITHUB_CLIENT_SECRET'] || '',
        code,
        redirect_uri: getRedirectUri('/auth/callback'),
      }),
    });

    const tokenData = (await tokenResp.json()) as { access_token?: string; error?: string };
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(tokenData.error || 'GitHub token exchange failed');
    }

    const { user, rateLimit } = await verifyGitHubToken(tokenData.access_token);

    // Save server-side session cookie
    const sessionId = crypto.randomBytes(32).toString('hex');
    saveOAuthSession(sessionId, {
      accessToken: tokenData.access_token,
      ownerUid: consumed.ownerUid,
      login: user.login,
      avatarUrl: user.avatar_url || '',
    });
    res.cookie(SESSION_COOKIE_NAME, sessionId, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    // Persist encrypted GitHub OAuth account for this owner
    const store = getStore();
    const now = new Date().toISOString();
    let acc = store.providerAccounts.find(
      (a) => a.ownerId === consumed.ownerUid && a.providerId === 'github_oauth',
    );
    if (!acc) {
      acc = {
        id: generateId('prv'),
        ownerId: consumed.ownerUid,
        providerId: 'github_oauth',
        label: `GitHub @${user.login}`,
        status: 'connected',
        encryptedSecret: encryptSecret(tokenData.access_token),
        config: {
          login: user.login,
          avatarUrl: user.avatar_url || '',
          repo: '',
          branch: 'main',
          pathPrefix: 'fileforge',
        },
        rateLimit,
        lastCheckedAt: now,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      store.providerAccounts.push(acc);
    } else {
      acc.label = `GitHub @${user.login}`;
      acc.status = 'connected';
      acc.encryptedSecret = encryptSecret(tokenData.access_token);
      acc.config = { ...acc.config, login: user.login, avatarUrl: user.avatar_url || '' };
      acc.rateLimit = rateLimit;
      acc.lastCheckedAt = now;
      acc.lastError = null;
      acc.updatedAt = now;
    }
    saveStore();

    addAuditLog(
      consumed.ownerUid,
      'provider.github_oauth.connect',
      'provider',
      acc.id,
      `Connected GitHub OAuth account @${user.login}`,
      user.login,
    );

    res.type('html').send(renderOAuthCallbackHtml(true));
  } catch (err) {
    console.error('[GitHub OAuth] callback error:', err instanceof Error ? err.message : err);
    res
      .status(500)
      .type('html')
      .send(renderOAuthCallbackHtml(false, 'GitHub token exchange failed'));
  }
});

app.get('/api/auth/status', (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getOAuthSession(sid);
  res.json({
    connected: Boolean(session),
    login: session?.login ?? null,
    oauthConfigured: Boolean(process.env['GITHUB_CLIENT_ID'] && process.env['GITHUB_CLIENT_SECRET']),
  });
});

app.post('/api/auth/logout', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  deleteOAuthSession(sid);
  res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Public Gated Download, Preview & Embed Routes (/d/:slug, /preview/:id, /embed/:id)
// ---------------------------------------------------------------------------
async function resolveLinkOrFile(slugOrId: string): Promise<{
  file: FileRecord | null;
  link: DownloadLinkRecord | null;
  error?: string;
  statusCode?: number;
}> {
  const store = getStore();
  const link = store.links.find((l) => l.slug === slugOrId || l.id === slugOrId) ?? null;

  if (link) {
    const status = getLinkStatus(link);
    if (status === 'revoked') {
      return { file: null, link, error: 'This link has been revoked by the owner.', statusCode: 410 };
    }
    if (status === 'expired') {
      return { file: null, link, error: 'This link has expired or reached its download limit.', statusCode: 410 };
    }
    const file = store.files.find((f) => f.id === link.fileId) ?? null;
    if (!file) {
      return { file: null, link, error: 'The target file is no longer available.', statusCode: 404 };
    }
    return { file, link };
  }

  return { file: null, link: null, error: 'Download link not found.', statusCode: 404 };
}

function renderPasswordGateHtml(slug: string, fileName: string, wrongPassword = false): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Protected File — FileForge</title>
  </head>
  <body style="margin:0;background:#050505;color:#f4f4f5;font-family:'DM Sans',system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;">
    <form method="GET" action="/d/${encodeURIComponent(slug)}" style="width:100%;max-width:380px;background:#111113;border:1px solid #27272a;border-radius:16px;padding:28px;">
      <div style="font-size:12px;color:#a1a1aa;margin-bottom:8px;">FileForge · Protected Link</div>
      <h1 style="font-size:18px;font-weight:600;margin:0 0 6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(fileName)}</h1>
      <p style="font-size:13px;color:#a1a1aa;margin:0 0 20px;">Enter the password to access this file.</p>
      ${wrongPassword ? '<p style="font-size:13px;color:#fb7185;margin:0 0 12px;">Incorrect password. Please try again.</p>' : ''}
      <input name="password" type="password" required placeholder="Link password" autofocus style="width:100%;box-sizing:border-box;padding:12px 14px;border-radius:10px;border:1px solid #3f3f46;background:#09090b;color:#f4f4f5;font-size:14px;margin-bottom:12px;outline:none;" />
      <button type="submit" style="width:100%;padding:12px 16px;border-radius:10px;border:none;background:#f4f4f5;color:#09090b;font-weight:600;font-size:14px;cursor:pointer;">Unlock & Download</button>
    </form>
  </body>
</html>`;
}

function renderLinkErrorHtml(message: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Unavailable — FileForge</title>
  </head>
  <body style="margin:0;background:#050505;color:#f4f4f5;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;text-align:center;">
    <div style="max-width:400px;background:#111113;border:1px solid #27272a;border-radius:16px;padding:32px;">
      <div style="font-size:12px;color:#a1a1aa;margin-bottom:8px;">FileForge</div>
      <h1 style="font-size:18px;font-weight:600;margin:0 0 10px;">Link Unavailable</h1>
      <p style="font-size:14px;color:#a1a1aa;margin:0;">${escapeHtml(message)}</p>
    </div>
  </body>
</html>`;
}

app.get('/d/:slug', async (req: Request, res: Response) => {
  const { file, link, error, statusCode } = await resolveLinkOrFile(req.params['slug']);
  if (!file || !link) {
    res.status(statusCode || 404).type('html').send(renderLinkErrorHtml(error || 'Not found'));
    return;
  }

  if (link.passwordHash) {
    const provided =
      (typeof req.query['password'] === 'string' && req.query['password']) ||
      (typeof req.headers['x-link-password'] === 'string' && req.headers['x-link-password']) ||
      '';
    if (!provided) {
      res.status(401).type('html').send(renderPasswordGateHtml(link.slug, file.name, false));
      return;
    }
    if (!verifyPassword(provided, link.passwordHash)) {
      res.status(403).type('html').send(renderPasswordGateHtml(link.slug, file.name, true));
      return;
    }
  }

  try {
    const { buffer, mimeType } = await resolveFileBinary(file);
    link.downloadCount += 1;
    link.lastAccessedAt = new Date().toISOString();
    saveStore();

    const safeName = file.name.replace(/[\r\n"]/g, '_');
    const disposition =
      link.mode === 'preview'
        ? `inline; filename="${safeName}"`
        : `attachment; filename="${safeName}"`;
    sendBufferWithRange(req, res, buffer, mimeType, disposition);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to stream file';
    res.status(502).type('html').send(renderLinkErrorHtml(msg));
  }
});

app.get('/preview/:fileId', (req: Request, res: Response) => {
  const store = getStore();
  const link = store.links.find(
    (l) =>
      (l.fileId === req.params['fileId'] || l.slug === req.params['fileId']) &&
      !l.revoked &&
      getLinkStatus(l) === 'active' &&
      !l.passwordHash,
  );
  if (!link) {
    res.status(403).type('html').send(renderLinkErrorHtml('No active public preview link exists for this file.'));
    return;
  }
  const file = store.files.find((f) => f.id === link.fileId);
  if (!file || !file.preview.objectKey) {
    res.status(404).type('html').send(renderLinkErrorHtml('Preview not available for this file.'));
    return;
  }
  const thumbPath = readPreviewPath(file.preview.objectKey);
  if (!fs.existsSync(thumbPath)) {
    res.status(404).type('html').send(renderLinkErrorHtml('Preview object missing.'));
    return;
  }
  res.setHeader('Content-Type', file.preview.mimeType || 'image/png');
  res.sendFile(thumbPath);
});

app.get('/embed/:fileId', (req: Request, res: Response) => {
  const store = getStore();
  const link = store.links.find(
    (l) =>
      (l.fileId === req.params['fileId'] || l.slug === req.params['fileId']) &&
      !l.revoked &&
      getLinkStatus(l) === 'active' &&
      !l.passwordHash,
  );
  if (!link) {
    res.status(403).type('html').send(renderLinkErrorHtml('No active embed link exists for this file.'));
    return;
  }
  const file = store.files.find((f) => f.id === link.fileId);
  if (!file) {
    res.status(404).type('html').send(renderLinkErrorHtml('File not found.'));
    return;
  }
  const safeName = escapeHtml(file.name);
  const sizeKb = (file.sizeBytes / 1024).toFixed(1);
  res.type('html').send(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${safeName}</title></head>
  <body style="margin:0;background:#050505;color:#f4f4f5;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px;">
    <div style="width:100%;max-width:520px;background:#111113;border:1px solid #27272a;border-radius:16px;overflow:hidden;">
      ${file.hasThumbnail ? `<img src="/preview/${encodeURIComponent(file.id)}" alt="${safeName}" style="display:block;width:100%;max-height:360px;object-fit:contain;background:#09090b;" />` : ''}
      <div style="padding:16px 20px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <div style="min-width:0;">
          <div style="font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${safeName}</div>
          <div style="font-size:12px;color:#a1a1aa;margin-top:2px;">${sizeKb} KB · ${escapeHtml(file.mimeType)}</div>
        </div>
        <a href="/d/${encodeURIComponent(link.slug)}" style="padding:8px 14px;border-radius:8px;background:#f4f4f5;color:#09090b;text-decoration:none;font-size:13px;font-weight:600;white-space:nowrap;">Download</a>
      </div>
    </div>
  </body>
</html>`);
});

// ---------------------------------------------------------------------------
// Authenticated API v1 Routes
// ---------------------------------------------------------------------------
app.get('/api/v1/files', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!hasScope(req, 'files:read')) {
    res.status(403).json({ error: 'Missing files:read scope' });
    return;
  }
  const ownerId = req.auth!.uid;
  const store = getStore();
  const category = typeof req.query['category'] === 'string' ? req.query['category'] : 'all';
  const albumId = typeof req.query['albumId'] === 'string' ? req.query['albumId'] : '';
  const q = typeof req.query['q'] === 'string' ? req.query['q'].trim().toLowerCase() : '';
  const sort = typeof req.query['sort'] === 'string' ? req.query['sort'] : 'newest';
  const page = Math.max(1, Number(req.query['page'] || 1));
  const limit = Math.min(200, Math.max(1, Number(req.query['limit'] || 48)));

  let items = store.files.filter((f) => f.ownerId === ownerId);

  if (category && category !== 'all') {
    items = items.filter((f) => f.category === category);
  }
  if (albumId === 'none') {
    items = items.filter((f) => !f.albumId);
  } else if (albumId) {
    items = items.filter((f) => f.albumId === albumId);
  }
  if (q) {
    items = items.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        f.mimeType.toLowerCase().includes(q) ||
        f.extension.toLowerCase().includes(q) ||
        (f.metadata.title ?? '').toLowerCase().includes(q) ||
        (f.metadata.author ?? '').toLowerCase().includes(q) ||
        (f.metadata.artist ?? '').toLowerCase().includes(q) ||
        (f.metadata.apk?.packageName ?? '').toLowerCase().includes(q) ||
        (f.metadata.apk?.appName ?? '').toLowerCase().includes(q) ||
        (f.metadata.universal?.extractor ?? '').toLowerCase().includes(q) ||
        (f.metadata.universal?.tags ?? []).some((t) => t.toLowerCase().includes(q)),
    );
  }

  switch (sort) {
    case 'oldest':
      items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      break;
    case 'name':
      items.sort((a, b) => a.name.localeCompare(b.name));
      break;
    case 'size':
      items.sort((a, b) => b.sizeBytes - a.sizeBytes);
      break;
    default:
      items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  const total = items.length;
  const start = (page - 1) * limit;
  const pageItems = items.slice(start, start + limit);

  const allOwnerFiles = store.files.filter((f) => f.ownerId === ownerId);
  const categoryCounts: Record<string, number> = {
    all: allOwnerFiles.length,
    photos: 0,
    videos: 0,
    audio: 0,
    apps: 0,
    documents: 0,
    archives: 0,
    other: 0,
  };
  let totalBytes = 0;
  for (const f of allOwnerFiles) {
    categoryCounts[f.category] = (categoryCounts[f.category] || 0) + 1;
    totalBytes += f.sizeBytes;
  }

  res.json({
    files: pageItems,
    pagination: {
      page,
      limit,
      total,
      hasMore: start + limit < total,
    },
    stats: {
      totalFiles: allOwnerFiles.length,
      totalBytes,
      categoryCounts,
    },
  });
});

function decodeUploadedFilename(raw: string): string {
  const name = (raw || 'untitled').trim() || 'untitled';
  // Multer decodes multipart header filenames as latin1 by default; recover UTF-8 when safe
  try {
    if (!/[^\u0000-\u00FF]/.test(name) && /[\u0080-\u00FF]/.test(name)) {
      const recovered = Buffer.from(name, 'latin1').toString('utf8');
      if (!recovered.includes('\uFFFD')) return recovered;
    }
  } catch {
    // Fallback to raw filename
  }
  return name;
}

app.post(
  '/api/v1/files/upload',
  requireApiAuth,
  (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    upload.fields([
      { name: 'file', maxCount: 1 },
      { name: 'thumbnail', maxCount: 1 },
    ])(req, res, (err: unknown) => {
      if (err) {
        const message = err instanceof Error ? err.message : 'Failed to parse uploaded file';
        console.error('[FileForge Upload] Multipart error:', message);
        res.status(400).json({ error: message });
        return;
      }
      next();
    });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    if (!hasScope(req, 'files:write')) {
      res.status(403).json({ error: 'Missing files:write scope' });
      return;
    }
    const filesMap = req.files as Record<string, Express.Multer.File[]> | undefined;
    const uploadedFile = filesMap?.['file']?.[0];
    if (!uploadedFile) {
      res.status(400).json({ error: 'No file provided' });
      return;
    }
    const thumbFile = filesMap?.['thumbnail']?.[0] ?? null;
    const requestedProvider =
      typeof req.body?.providerId === 'string'
        ? (req.body.providerId as DefaultProviderSetting)
        : undefined;
    const albumId =
      typeof req.body?.albumId === 'string' && req.body.albumId.trim()
        ? req.body.albumId.trim()
        : null;

    try {
      const originalName = decodeUploadedFilename(uploadedFile.originalname);
      const result = await processAndSaveFile({
        ownerId: req.auth!.uid,
        actor: req.auth!.email || req.auth!.name,
        originalName,
        claimedMime: uploadedFile.mimetype || 'application/octet-stream',
        buffer: uploadedFile.buffer,
        thumbnailBuffer: thumbFile?.buffer ?? null,
        thumbnailMime: thumbFile?.mimetype ?? null,
        requestedProvider,
        albumId,
      });

      res.status(201).json({
        file: result.file,
        job: result.job,
        duplicate: result.duplicate ? { id: result.duplicate.id, name: result.duplicate.name } : null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Upload failed';
      console.error('[FileForge Upload] Storage error:', message);
      res.status(502).json({ error: message });
    }
  },
);

// Chunked Upload Endpoints for large files
app.post('/api/v1/files/upload/init', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!hasScope(req, 'files:write')) {
    res.status(403).json({ error: 'Missing files:write scope' });
    return;
  }
  const { fileName, mimeType, sizeBytes, totalChunks, providerId, albumId } = req.body ?? {};
  if (!fileName || !totalChunks || Number(totalChunks) < 1) {
    res.status(400).json({ error: 'fileName and positive totalChunks are required' });
    return;
  }
  const store = getStore();
  const now = new Date().toISOString();
  const settings = getOrCreateSettings(req.auth!.uid);
  const resolved = resolveUploadProvider(
    req.auth!.uid,
    settings,
    providerId as DefaultProviderSetting | undefined,
    Number(sizeBytes || 0),
    String(fileName),
    String(mimeType || 'application/octet-stream'),
  );
  const session: PendingChunkSession = {
    id: generateId('chk'),
    ownerId: req.auth!.uid,
    fileName: String(fileName),
    mimeType: String(mimeType || 'application/octet-stream'),
    sizeBytes: Number(sizeBytes || 0),
    totalChunks: Math.min(2000, Number(totalChunks)),
    uploadedChunks: [],
    providerId: resolved.providerId,
    albumId: albumId ? String(albumId) : null,
    createdAt: now,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
  store.chunkSessions.push(session);
  saveStore();
  res.status(201).json({ session });
});

function triggerFinalizeSession(
  session: PendingChunkSession,
  ownerId: string,
  actor: string,
): { jobId: string; status: UploadJobRecord['status']; stageMessage: string | null } {
  const store = getStore();
  const mapped = sessionToJobId.get(session.id);
  if (mapped && mapped.ownerId === ownerId) {
    const existingJob = store.uploadJobs.find((j) => j.id === mapped.jobId && j.ownerId === ownerId);
    return {
      jobId: mapped.jobId,
      status: existingJob?.status ?? 'processing',
      stageMessage: existingJob?.stageMessage ?? 'Finalizing…',
    };
  }
  if (activeFinalizeSessions.has(session.id)) {
    const existingJob = store.uploadJobs.find(
      (j) => j.ownerId === ownerId && j.fileName === session.fileName && j.chunked,
    );
    return {
      jobId: existingJob?.id ?? '',
      status: existingJob?.status ?? 'processing',
      stageMessage: existingJob?.stageMessage ?? 'Finalizing…',
    };
  }
  activeFinalizeSessions.add(session.id);

  const jobId = generateId('upl');
  sessionToJobId.set(session.id, {
    jobId,
    ownerId,
    expiresAt: Date.now() + 30 * 60 * 1000,
  });
  const now = new Date().toISOString();
  const job: UploadJobRecord = {
    id: jobId,
    ownerId,
    fileName: session.fileName,
    sizeBytes: session.sizeBytes,
    bytesUploaded: 0,
    providerId: session.providerId,
    albumId: session.albumId,
    status: 'processing',
    progressPct: 8,
    fileId: null,
    errorMessage: null,
    stageMessage: 'Assembling file…',
    speedBps: 0,
    chunked: true,
    totalChunks: session.totalChunks,
    uploadedChunks: [...session.uploadedChunks],
    retries: 0,
    createdAt: now,
    updatedAt: now,
  };
  store.uploadJobs.unshift(job);
  if (store.uploadJobs.length > 200) store.uploadJobs = store.uploadJobs.slice(0, 200);
  store.chunkSessions = store.chunkSessions.filter((s) => s.id !== session.id);
  saveStoreSoon(50);

  void (async () => {
    const assembledPath = safeJoin(CHUNKS_DIR, `${session.id}.assembled`);
    const thumbPath = safeJoin(CHUNKS_DIR, `${session.id}.thumb`);
    try {
      // Stream chunks into assembled file while computing SHA-256 INLINE (zero extra hash pass!)
      const hasher = crypto.createHash('sha256');
      const out = fs.createWriteStream(assembledPath, { highWaterMark: 1024 * 1024 });
      for (let i = 0; i < session.totalChunks; i++) {
        const partP = safeJoin(CHUNKS_DIR, `${session.id}_${i}.part`);
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(partP, { highWaterMark: 1024 * 1024 });
          rs.on('data', (chunk: Buffer | string) => {
            hasher.update(chunk);
          });
          rs.on('error', reject);
          rs.on('end', () => resolve());
          rs.pipe(out, { end: false });
        });
        fs.promises.unlink(partP).catch(() => {});
      }
      await new Promise<void>((resolve, reject) => {
        out.on('error', reject);
        out.end(() => resolve());
      });
      const precomputedChecksum = hasher.digest('hex');

      const [thumbnailBuffer, combined] = await Promise.all([
        fs.existsSync(thumbPath)
          ? fs.promises.readFile(thumbPath).catch(() => null)
          : Promise.resolve(null),
        fs.promises.readFile(assembledPath),
      ]);
      fs.promises.unlink(thumbPath).catch(() => {});

      const result = await processAndSaveFile({
        ownerId,
        actor,
        originalName: session.fileName,
        claimedMime: session.mimeType,
        buffer: combined,
        filePath: assembledPath,
        precomputedChecksum,
        thumbnailBuffer,
        thumbnailMime: thumbnailBuffer ? 'image/webp' : null,
        requestedProvider: session.providerId,
        albumId: session.albumId,
        existingJobId: jobId,
      });

      pruneJobCache();
      completedJobResults.set(jobId, {
        file: result.file,
        duplicate: result.duplicate
          ? { id: result.duplicate.id, name: result.duplicate.name }
          : null,
        expiresAt: Date.now() + 30 * 60 * 1000,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Background upload finalization failed';
      console.error('[FileForge Upload] Background finalize error:', message);
      job.status = 'failed';
      job.errorMessage = message;
      job.stageMessage = 'Upload failed';
      job.updatedAt = new Date().toISOString();
      saveStore();
    } finally {
      activeFinalizeSessions.delete(session.id);
      fs.promises.unlink(assembledPath).catch(() => {});
      fs.promises.unlink(thumbPath).catch(() => {});
    }
  })();

  return { jobId, status: job.status, stageMessage: job.stageMessage ?? null };
}

// Fast raw binary thumbnail upload (sent in parallel with chunk 0!)
app.put(
  '/api/v1/files/upload/:sessionId/thumb',
  requireApiAuth,
  (req: AuthenticatedRequest, res: Response) => {
    const store = getStore();
    const session = store.chunkSessions.find(
      (s) => s.id === req.params['sessionId'] && s.ownerId === req.auth!.uid,
    );
    if (!session) {
      res.status(404).json({ error: 'Chunk session not found' });
      return;
    }
    const thumbPath = safeJoin(CHUNKS_DIR, `${session.id}.thumb`);
    const ws = fs.createWriteStream(thumbPath);
    let bytes = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 5 * 1024 * 1024 && !aborted) {
        aborted = true;
        ws.destroy();
        fs.promises.unlink(thumbPath).catch(() => {});
        res.status(413).json({ error: 'Thumbnail too large' });
      }
    });
    ws.on('error', () => {
      if (!res.headersSent) res.status(500).json({ error: 'Failed to save thumbnail' });
    });
    ws.on('finish', () => {
      if (!aborted && !res.headersSent) res.json({ ok: true });
    });
    req.pipe(ws);
  },
);

// Fast resumable session status check (lets retries skip already-uploaded chunks!)
app.get(
  '/api/v1/files/upload/:sessionId',
  requireApiAuth,
  (req: AuthenticatedRequest, res: Response) => {
    const sessionId = String(req.params['sessionId']);
    const store = getStore();
    res.setHeader('Cache-Control', 'no-store');

    const mapped = sessionToJobId.get(sessionId);
    if (mapped && mapped.ownerId === req.auth!.uid) {
      const existingJob = store.uploadJobs.find(
        (j) => j.id === mapped.jobId && j.ownerId === req.auth!.uid,
      );
      res.status(200).json({
        sessionId,
        finalizing: true,
        jobId: mapped.jobId,
        status: existingJob?.status ?? 'processing',
        stageMessage: existingJob?.stageMessage ?? 'Finalizing…',
        uploadedChunks: [],
        totalChunks: existingJob?.totalChunks ?? 0,
      });
      return;
    }

    const session = store.chunkSessions.find(
      (s) => s.id === sessionId && s.ownerId === req.auth!.uid,
    );
    if (!session) {
      res.status(404).json({ error: 'Chunk session not found' });
      return;
    }

    // Verify which .part files actually exist on disk
    const validChunks: number[] = [];
    for (let i = 0; i < session.totalChunks; i++) {
      const partP = safeJoin(CHUNKS_DIR, `${session.id}_${i}.part`);
      if (fs.existsSync(partP)) {
        validChunks.push(i);
      }
    }
    session.uploadedChunks = validChunks;
    res.status(200).json({
      sessionId: session.id,
      finalizing: false,
      jobId: null,
      uploadedChunks: validChunks,
      totalChunks: session.totalChunks,
      sizeBytes: session.sizeBytes,
    });
  },
);

// ULTRA-FAST zero-FormData, zero-multer raw binary chunk stream straight to disk!
app.put(
  '/api/v1/files/upload/:sessionId/raw/:chunkIndex',
  requireApiAuth,
  (req: AuthenticatedRequest, res: Response) => {
    req.socket?.setNoDelay?.(true);
    const sessionId = String(req.params['sessionId']);
    const store = getStore();
    const session = store.chunkSessions.find(
      (s) => s.id === sessionId && s.ownerId === req.auth!.uid,
    );
    if (!session) {
      // Idempotent recovery: if a sibling request already finalized this session, return its jobId!
      const mapped = sessionToJobId.get(sessionId);
      if (mapped && mapped.ownerId === req.auth!.uid) {
        const existingJob = store.uploadJobs.find(
          (j) => j.id === mapped.jobId && j.ownerId === req.auth!.uid,
        );
        req.resume();
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({
          completed: existingJob?.status === 'completed',
          finalizing: true,
          jobId: mapped.jobId,
          sessionId,
          status: existingJob?.status ?? 'processing',
          stageMessage: existingJob?.stageMessage ?? 'Finalizing…',
        });
        return;
      }
      res.status(404).json({ error: 'Chunk session not found' });
      return;
    }
    const chunkIndex = Number(req.params['chunkIndex']);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
      res.status(400).json({ error: 'Invalid chunkIndex' });
      return;
    }

    const partPath = safeJoin(CHUNKS_DIR, `${session.id}_${chunkIndex}.part`);
    // Unique temp filename prevents concurrent retry races from clobbering each other
    const tmpPath = safeJoin(
      CHUNKS_DIR,
      `${session.id}_${chunkIndex}_${crypto.randomBytes(4).toString('hex')}.uploading`,
    );
    const ws = fs.createWriteStream(tmpPath, { highWaterMark: 512 * 1024 });
    let bytes = 0;
    let failed = false;

    const fail = (code: number, msg: string) => {
      if (failed) return;
      failed = true;
      ws.destroy();
      fs.promises.unlink(tmpPath).catch(() => {});
      if (!res.headersSent) res.status(code).json({ error: msg });
    };

    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 24 * 1024 * 1024) {
        fail(413, 'Chunk exceeds 24 MB safety limit');
      }
    });
    req.on('error', () => fail(400, 'Upload stream interrupted'));
    req.on('aborted', () => fail(499, 'Client aborted chunk'));
    ws.on('error', () => fail(500, 'Disk write error while saving chunk'));
    ws.on('finish', async () => {
      if (failed) return;
      if (bytes === 0 && session.sizeBytes > 0) {
        fail(400, 'Empty chunk received');
        return;
      }
      try {
        // Guard against a sibling request finishing finalization while this chunk streamed in
        const mappedNow = sessionToJobId.get(session.id);
        if (mappedNow && mappedNow.ownerId === req.auth!.uid) {
          fs.promises.unlink(tmpPath).catch(() => {});
          const existingJob = store.uploadJobs.find(
            (j) => j.id === mappedNow.jobId && j.ownerId === req.auth!.uid,
          );
          res.setHeader('Cache-Control', 'no-store');
          res.status(200).json({
            completed: existingJob?.status === 'completed',
            finalizing: true,
            jobId: mappedNow.jobId,
            sessionId: session.id,
            status: existingJob?.status ?? 'processing',
            stageMessage: existingJob?.stageMessage ?? 'Finalizing…',
          });
          return;
        }

        await fs.promises.rename(tmpPath, partPath);
        if (!session.uploadedChunks.includes(chunkIndex)) {
          session.uploadedChunks.push(chunkIndex);
          session.uploadedChunks.sort((a, b) => a - b);
        }

        res.setHeader('Cache-Control', 'no-store');
        if (session.uploadedChunks.length < session.totalChunks) {
          saveStoreSoon(250);
          res.status(200).json({
            completed: false,
            finalizing: false,
            uploadedChunks: session.uploadedChunks.length,
            totalChunks: session.totalChunks,
          });
          return;
        }

        const finalized = triggerFinalizeSession(
          session,
          req.auth!.uid,
          req.auth!.email || req.auth!.name,
        );
        // Return HTTP 200 (not 202) so proxies/WebViews always deliver the JSON body intact
        res.status(200).json({
          completed: false,
          finalizing: true,
          jobId: finalized.jobId,
          sessionId: session.id,
          status: finalized.status,
          stageMessage: finalized.stageMessage,
        });
      } catch {
        fail(500, 'Failed to finalize chunk write');
      }
    });

    req.pipe(ws);
  },
);

// Idempotent finalization & job-recovery endpoint (guarantees client NEVER loses jobId!)
app.post(
  '/api/v1/files/upload/:sessionId/complete',
  requireApiAuth,
  (req: AuthenticatedRequest, res: Response) => {
    const sessionId = String(req.params['sessionId']);
    const store = getStore();
    res.setHeader('Cache-Control', 'no-store');

    const mapped = sessionToJobId.get(sessionId);
    if (mapped && mapped.ownerId === req.auth!.uid) {
      const existingJob = store.uploadJobs.find(
        (j) => j.id === mapped.jobId && j.ownerId === req.auth!.uid,
      );
      res.status(200).json({
        finalizing: true,
        jobId: mapped.jobId,
        sessionId,
        status: existingJob?.status ?? 'processing',
        stageMessage: existingJob?.stageMessage ?? 'Finalizing…',
      });
      return;
    }

    const session = store.chunkSessions.find(
      (s) => s.id === sessionId && s.ownerId === req.auth!.uid,
    );
    if (!session) {
      res.status(404).json({ error: 'Chunk session not found' });
      return;
    }

    // Verify all .part files actually exist on disk before finalizing
    const missingChunks: number[] = [];
    for (let i = 0; i < session.totalChunks; i++) {
      const partP = safeJoin(CHUNKS_DIR, `${session.id}_${i}.part`);
      if (!fs.existsSync(partP)) {
        missingChunks.push(i);
      } else if (!session.uploadedChunks.includes(i)) {
        session.uploadedChunks.push(i);
      }
    }
    session.uploadedChunks.sort((a, b) => a - b);

    if (missingChunks.length > 0) {
      res.status(200).json({
        finalizing: false,
        missingChunks,
        uploadedChunks: session.uploadedChunks.length,
        totalChunks: session.totalChunks,
      });
      return;
    }

    const finalized = triggerFinalizeSession(
      session,
      req.auth!.uid,
      req.auth!.email || req.auth!.name,
    );
    res.status(200).json({
      finalizing: true,
      jobId: finalized.jobId,
      sessionId: session.id,
      status: finalized.status,
      stageMessage: finalized.stageMessage,
    });
  },
);

// Legacy multipart chunk endpoint (kept for external API compatibility)
app.post(
  '/api/v1/files/upload/:sessionId/chunk',
  requireApiAuth,
  (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    upload.fields([
      { name: 'chunk', maxCount: 1 },
      { name: 'thumbnail', maxCount: 1 },
    ])(req, res, (err: unknown) => {
      if (err) {
        const message = err instanceof Error ? err.message : 'Failed to parse upload chunk';
        console.error('[FileForge Upload] Chunk multipart error:', message);
        res.status(400).json({ error: message });
        return;
      }
      next();
    });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const store = getStore();
    const session = store.chunkSessions.find(
      (s) => s.id === req.params['sessionId'] && s.ownerId === req.auth!.uid,
    );
    if (!session) {
      res.status(404).json({ error: 'Chunk session not found' });
      return;
    }
    const filesMap = req.files as Record<string, Express.Multer.File[]> | undefined;
    const chunkFile = filesMap?.['chunk']?.[0];
    const thumbFile = filesMap?.['thumbnail']?.[0] ?? null;
    const chunkIndex = Number(req.body?.chunkIndex);
    if (!chunkFile || Number.isNaN(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
      res.status(400).json({ error: 'Valid chunk file and chunkIndex required' });
      return;
    }

    const partPath = safeJoin(CHUNKS_DIR, `${session.id}_${chunkIndex}.part`);
    await fs.promises.writeFile(partPath, chunkFile.buffer);
    if (!session.uploadedChunks.includes(chunkIndex)) {
      session.uploadedChunks.push(chunkIndex);
      session.uploadedChunks.sort((a, b) => a - b);
    }

    if (thumbFile && thumbFile.buffer.length > 0) {
      const thumbPath = safeJoin(CHUNKS_DIR, `${session.id}.thumb`);
      await fs.promises.writeFile(thumbPath, thumbFile.buffer);
    }

    res.setHeader('Cache-Control', 'no-store');
    if (session.uploadedChunks.length < session.totalChunks) {
      saveStoreSoon(200);
      res.status(200).json({
        completed: false,
        finalizing: false,
        uploadedChunks: session.uploadedChunks.length,
        totalChunks: session.totalChunks,
      });
      return;
    }

    const finalized = triggerFinalizeSession(
      session,
      req.auth!.uid,
      req.auth!.email || req.auth!.name,
    );
    res.status(200).json({
      completed: false,
      finalizing: true,
      jobId: finalized.jobId,
      sessionId: session.id,
      status: finalized.status,
      stageMessage: finalized.stageMessage,
    });
  },
);

// Poll live background upload job status
app.get(
  '/api/v1/files/upload/jobs/:jobId',
  requireApiAuth,
  (req: AuthenticatedRequest, res: Response) => {
    const store = getStore();
    const job = store.uploadJobs.find(
      (j) => j.id === req.params['jobId'] && j.ownerId === req.auth!.uid,
    );
    if (!job) {
      res.status(404).json({ error: 'Upload job not found' });
      return;
    }
    const cached = completedJobResults.get(job.id);
    const file =
      cached?.file ??
      (job.fileId ? store.files.find((f) => f.id === job.fileId && f.ownerId === req.auth!.uid) ?? null : null);
    res.json({
      job: {
        id: job.id,
        status: job.status,
        progressPct: job.progressPct,
        bytesUploaded: job.bytesUploaded,
        sizeBytes: job.sizeBytes,
        speedBps: job.speedBps ?? 0,
        stageMessage: job.stageMessage ?? null,
        errorMessage: job.errorMessage ?? null,
        providerId: job.providerId,
      },
      completed: job.status === 'completed',
      failed: job.status === 'failed',
      file: job.status === 'completed' ? file : null,
      duplicate: job.status === 'completed' ? (cached?.duplicate ?? null) : null,
    });
  },
);

// Stateless Universal Metadata Extraction Endpoint (inspect ANY file without saving)
app.post(
  '/api/v1/metadata/extract',
  requireApiAuth,
  (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err) {
        const message = err instanceof Error ? err.message : 'Failed to parse file';
        res.status(400).json({ error: message });
        return;
      }
      next();
    });
  },
  (req: AuthenticatedRequest, res: Response) => {
    const f = req.file;
    if (!f) {
      res.status(400).json({ error: 'Upload a file in the "file" field' });
      return;
    }
    const originalName = decodeUploadedFilename(f.originalname);
    const { signature, metadata, extractedThumbnail } = extractFilePreviewAndMetadata(
      f.buffer,
      originalName,
      f.mimetype || 'application/octet-stream',
    );
    res.json({
      name: originalName,
      sizeBytes: f.buffer.length,
      checksumSha256: sha256Hex(f.buffer),
      category: signature.category,
      detectedMime: signature.detectedMime,
      detectedSignature: signature.detectedSignature,
      signatureVerified: signature.signatureVerified,
      hasExtractedIcon: Boolean(extractedThumbnail),
      extractedIconMime: extractedThumbnail?.mimeType ?? null,
      metadata,
    });
  },
);

app.get('/api/v1/files/:id', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const file = store.files.find((f) => f.id === req.params['id'] && f.ownerId === req.auth!.uid);
  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  const links = store.links
    .filter((l) => l.fileId === file.id && l.ownerId === req.auth!.uid)
    .map((l) => ({
      ...l,
      passwordHash: undefined,
      hasPassword: Boolean(l.passwordHash),
      status: getLinkStatus(l),
    }));
  res.json({ file, links });
});

app.get('/api/v1/files/:id/metadata', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const file = store.files.find((f) => f.id === req.params['id'] && f.ownerId === req.auth!.uid);
  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  res.json({
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    checksumSha256: file.checksumSha256,
    metadata: file.metadata,
    preview: file.preview,
  });
});

app.get('/api/v1/files/:id/thumbnail', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const file = store.files.find((f) => f.id === req.params['id'] && f.ownerId === req.auth!.uid);
  if (!file || !file.preview.objectKey) {
    res.status(404).json({ error: 'Thumbnail not available' });
    return;
  }
  const thumbPath = readPreviewPath(file.preview.objectKey);
  if (!fs.existsSync(thumbPath)) {
    res.status(404).json({ error: 'Thumbnail object missing' });
    return;
  }
  const thumbMime = file.preview.mimeType || 'image/webp';
  res.setHeader('Content-Type', thumbMime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (thumbMime.includes('svg')) {
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
  }
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(thumbPath);
});

app.get('/api/v1/files/:id/download', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const file = store.files.find((f) => f.id === req.params['id'] && f.ownerId === req.auth!.uid);
  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  try {
    const { buffer, mimeType } = await resolveFileBinary(file);
    const inline = req.query['inline'] === '1';
    const safeName = file.name.replace(/[\r\n"]/g, '_');
    sendBufferWithRange(
      req,
      res,
      buffer,
      mimeType,
      `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
    );
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Download failed' });
  }
});

app.post('/api/v1/files/:id/preview', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const file = store.files.find((f) => f.id === req.params['id'] && f.ownerId === req.auth!.uid);
  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  try {
    const { buffer } = await resolveFileBinary(file);
    const { signature, metadata, extractedThumbnail } = extractFilePreviewAndMetadata(
      buffer,
      file.name,
      file.mimeType,
    );
    file.mimeType = signature.detectedMime;
    file.detectedMimeType = signature.detectedMime;
    file.category = signature.category;
    file.metadata = metadata;
    if (extractedThumbnail) {
      const m = (extractedThumbnail.mimeType || '').toLowerCase();
      const ext = m.includes('webp')
        ? '.webp'
        : m.includes('jpeg') || m.includes('jpg')
          ? '.jpg'
          : m.includes('gif')
            ? '.gif'
            : m.includes('icon')
              ? '.ico'
              : m.includes('svg')
                ? '.svg'
                : '.png';
      const key = `${file.id}_thumb${ext}`;
      writePreview(key, extractedThumbnail.buffer);
      file.preview = {
        fileId: file.id,
        objectKey: key,
        mimeType: extractedThumbnail.mimeType,
        width: metadata.width,
        height: metadata.height,
        status: 'ready',
        source: extractedThumbnail.source,
        updatedAt: new Date().toISOString(),
      };
      file.hasThumbnail = true;
    }
    file.updatedAt = new Date().toISOString();
    saveStore();
    res.json({ file });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Preview extraction failed' });
  }
});

app.patch('/api/v1/files/:id', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const file = store.files.find((f) => f.id === req.params['id'] && f.ownerId === req.auth!.uid);
  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  const { name, albumId } = req.body ?? {};
  if (typeof name === 'string' && name.trim().length > 0) {
    file.name = name.trim().slice(0, 255);
    file.extension = getExtension(file.name);
  }
  if (albumId === null || typeof albumId === 'string') {
    file.albumId = albumId || null;
  }
  file.updatedAt = new Date().toISOString();
  saveStore();
  addAuditLog(req.auth!.uid, 'file.update', 'file', file.id, `Updated "${file.name}"`, req.auth!.email);
  res.json({ file });
});

app.post('/api/v1/files/bulk', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const { action, fileIds, albumId } = req.body ?? {};
  if (!Array.isArray(fileIds) || fileIds.length === 0) {
    res.status(400).json({ error: 'fileIds array required' });
    return;
  }
  const store = getStore();
  const targets = store.files.filter((f) => f.ownerId === req.auth!.uid && fileIds.includes(f.id));

  if (action === 'move') {
    for (const f of targets) {
      f.albumId = albumId || null;
      f.updatedAt = new Date().toISOString();
    }
    saveStore();
    res.json({ ok: true, count: targets.length });
    return;
  }

  if (action === 'delete') {
    for (const file of targets) {
      for (const loc of file.locations) {
        const adapter = PROVIDER_ADAPTERS[loc.providerId];
        const acc = loc.providerAccountId
          ? store.providerAccounts.find((a) => a.id === loc.providerAccountId) ?? null
          : null;
        await adapter.delete(loc, acc).catch(() => {});
      }
      if (file.preview.objectKey) deletePreview(file.preview.objectKey);
      store.links = store.links.filter((l) => l.fileId !== file.id);
    }
    const removeSet = new Set(targets.map((t) => t.id));
    store.files = store.files.filter((f) => !removeSet.has(f.id));
    saveStore();
    addAuditLog(req.auth!.uid, 'file.bulk_delete', 'file', null, `Deleted ${targets.length} files`, req.auth!.email);
    res.json({ ok: true, count: targets.length });
    return;
  }

  res.status(400).json({ error: 'Unsupported bulk action' });
});

app.delete('/api/v1/files/:id', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const idx = store.files.findIndex((f) => f.id === req.params['id'] && f.ownerId === req.auth!.uid);
  if (idx < 0) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  const file = store.files[idx];
  for (const loc of file.locations) {
    const adapter = PROVIDER_ADAPTERS[loc.providerId];
    const acc = loc.providerAccountId
      ? store.providerAccounts.find((a) => a.id === loc.providerAccountId) ?? null
      : null;
    await adapter.delete(loc, acc).catch(() => {});
  }
  if (file.preview.objectKey) deletePreview(file.preview.objectKey);
  store.files.splice(idx, 1);
  store.links = store.links.filter((l) => l.fileId !== file.id);
  saveStore();
  addAuditLog(req.auth!.uid, 'file.delete', 'file', file.id, `Deleted "${file.name}"`, req.auth!.email);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Albums & Folders
// ---------------------------------------------------------------------------
app.get('/api/v1/albums', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const ownerId = req.auth!.uid;
  const store = getStore();
  const albums = store.albums
    .filter((a) => a.ownerId === ownerId)
    .map((album) => {
      const filesInAlbum = store.files.filter((f) => f.ownerId === ownerId && f.albumId === album.id);
      const coverFile =
        filesInAlbum.find((f) => f.id === album.coverFileId) ??
        filesInAlbum.find((f) => f.hasThumbnail) ??
        null;
      return {
        ...album,
        fileCount: filesInAlbum.length,
        totalBytes: filesInAlbum.reduce((s, f) => s + f.sizeBytes, 0),
        coverFileId: coverFile?.id ?? null,
      };
    });
  res.json({ albums });
});

app.post('/api/v1/albums', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const { name, description, isFolder } = req.body ?? {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'Album name is required' });
    return;
  }
  const now = new Date().toISOString();
  const album: AlbumRecord = {
    id: generateId('alb'),
    ownerId: req.auth!.uid,
    name: name.trim().slice(0, 120),
    description: typeof description === 'string' ? description.trim().slice(0, 400) : '',
    parentId: null,
    coverFileId: null,
    isFolder: Boolean(isFolder),
    createdAt: now,
    updatedAt: now,
  };
  const store = getStore();
  store.albums.unshift(album);
  saveStore();
  addAuditLog(req.auth!.uid, 'album.create', 'album', album.id, `Created album "${album.name}"`, req.auth!.email);
  res.status(201).json({ album: { ...album, fileCount: 0, totalBytes: 0 } });
});

app.patch('/api/v1/albums/:id', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const album = store.albums.find((a) => a.id === req.params['id'] && a.ownerId === req.auth!.uid);
  if (!album) {
    res.status(404).json({ error: 'Album not found' });
    return;
  }
  if (typeof req.body?.name === 'string' && req.body.name.trim()) {
    album.name = req.body.name.trim().slice(0, 120);
  }
  if (typeof req.body?.description === 'string') {
    album.description = req.body.description.trim().slice(0, 400);
  }
  album.updatedAt = new Date().toISOString();
  saveStore();
  res.json({ album });
});

app.delete('/api/v1/albums/:id', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const idx = store.albums.findIndex((a) => a.id === req.params['id'] && a.ownerId === req.auth!.uid);
  if (idx < 0) {
    res.status(404).json({ error: 'Album not found' });
    return;
  }
  const album = store.albums[idx];
  // Keep files safely in Gallery, just unlink albumId
  for (const f of store.files) {
    if (f.ownerId === req.auth!.uid && f.albumId === album.id) {
      f.albumId = null;
    }
  }
  store.albums.splice(idx, 1);
  saveStore();
  addAuditLog(req.auth!.uid, 'album.delete', 'album', album.id, `Deleted album "${album.name}"`, req.auth!.email);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Custom Download Links
// ---------------------------------------------------------------------------
app.get('/api/v1/links', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const links = store.links
    .filter((l) => l.ownerId === req.auth!.uid)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((l) => {
      const file = store.files.find((f) => f.id === l.fileId);
      return {
        id: l.id,
        fileId: l.fileId,
        fileName: file?.name ?? 'Deleted file',
        fileSizeBytes: file?.sizeBytes ?? 0,
        fileCategory: file?.category ?? 'other',
        slug: l.slug,
        mode: l.mode,
        hasPassword: Boolean(l.passwordHash),
        expiresAt: l.expiresAt,
        maxDownloads: l.maxDownloads,
        downloadCount: l.downloadCount,
        revoked: l.revoked,
        status: getLinkStatus(l),
        lastAccessedAt: l.lastAccessedAt,
        createdAt: l.createdAt,
      };
    });
  res.json({ links });
});

app.post('/api/v1/links', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const { fileId, slug, mode, password, expiresInHours, maxDownloads } = req.body ?? {};
  const file = store.files.find((f) => f.id === fileId && f.ownerId === req.auth!.uid);
  if (!file) {
    res.status(404).json({ error: 'Target file not found' });
    return;
  }

  let finalSlug = typeof slug === 'string' && slug.trim() ? cleanSlug(slug) : generateSlug(8);
  if (!finalSlug) finalSlug = generateSlug(8);
  if (store.links.some((l) => l.slug === finalSlug)) {
    res.status(409).json({ error: 'That custom URL slug is already in use' });
    return;
  }

  const linkMode: LinkMode = mode === 'preview' || mode === 'embed' ? mode : 'download';
  const expiresAt =
    expiresInHours && Number(expiresInHours) > 0
      ? new Date(Date.now() + Number(expiresInHours) * 3600 * 1000).toISOString()
      : null;

  const record: DownloadLinkRecord = {
    id: generateId('lnk'),
    ownerId: req.auth!.uid,
    fileId: file.id,
    slug: finalSlug,
    mode: linkMode,
    passwordHash: typeof password === 'string' && password.length > 0 ? hashPassword(password) : null,
    expiresAt,
    maxDownloads: maxDownloads && Number(maxDownloads) > 0 ? Number(maxDownloads) : null,
    downloadCount: 0,
    revoked: false,
    lastAccessedAt: null,
    createdAt: new Date().toISOString(),
  };

  store.links.unshift(record);
  saveStore();
  addAuditLog(
    req.auth!.uid,
    'link.create',
    'link',
    record.id,
    `Created ${linkMode} link /d/${record.slug} for "${file.name}"`,
    req.auth!.email,
  );

  res.status(201).json({
    link: {
      ...record,
      passwordHash: undefined,
      hasPassword: Boolean(record.passwordHash),
      status: getLinkStatus(record),
      fileName: file.name,
      fileSizeBytes: file.sizeBytes,
      fileCategory: file.category,
    },
  });
});

app.patch('/api/v1/links/:id', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const link = store.links.find((l) => l.id === req.params['id'] && l.ownerId === req.auth!.uid);
  if (!link) {
    res.status(404).json({ error: 'Link not found' });
    return;
  }
  if (typeof req.body?.revoked === 'boolean') link.revoked = req.body.revoked;
  if (req.body?.regenerate) {
    link.slug = generateSlug(8);
    link.revoked = false;
  }
  if (typeof req.body?.slug === 'string' && req.body.slug.trim()) {
    const candidate = cleanSlug(req.body.slug);
    if (candidate && candidate !== link.slug) {
      if (store.links.some((l) => l.slug === candidate)) {
        res.status(409).json({ error: 'Slug already taken' });
        return;
      }
      link.slug = candidate;
    }
  }
  saveStore();
  res.json({
    link: {
      ...link,
      passwordHash: undefined,
      hasPassword: Boolean(link.passwordHash),
      status: getLinkStatus(link),
    },
  });
});

app.delete('/api/v1/links/:id', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const idx = store.links.findIndex((l) => l.id === req.params['id'] && l.ownerId === req.auth!.uid);
  if (idx < 0) {
    res.status(404).json({ error: 'Link not found' });
    return;
  }
  store.links.splice(idx, 1);
  saveStore();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Storage Providers, GitHub & Telegram Dual Engine
// ---------------------------------------------------------------------------
app.get('/api/v1/storage/providers', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const ownerId = req.auth!.uid;
  const store = getStore();
  const accounts = store.providerAccounts.filter((a) => a.ownerId === ownerId);

  const statuses = await Promise.all(
    (['local', 'github_oauth', 'github_pat', 'telegram_bot', 'telegram_mtproto'] as StorageProviderId[]).map(
      async (pid) => {
        const acc = accounts.find((a) => a.providerId === pid) ?? null;
        return PROVIDER_ADAPTERS[pid].getStatus(acc);
      },
    ),
  );

  const mtAcc = accounts.find((a) => a.providerId === 'telegram_mtproto') ?? null;
  const mtCredsConfigured = Boolean(
    (process.env['TELEGRAM_API_ID'] && process.env['TELEGRAM_API_HASH']) ||
      (mtAcc?.config['apiId'] && mtAcc?.config['encryptedApiHash']),
  );

  res.json({
    providers: statuses,
    accounts: accounts.map(toPublicProviderAccount),
    env: {
      githubOAuthConfigured: Boolean(
        process.env['GITHUB_CLIENT_ID'] && process.env['GITHUB_CLIENT_SECRET'],
      ),
      telegramMtprotoCredsConfigured: mtCredsConfigured,
    },
  });
});

app.post('/api/v1/storage/connect', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const { providerId, secret, label, config } = req.body ?? {};
  const ownerId = req.auth!.uid;
  const store = getStore();
  const now = new Date().toISOString();

  if (providerId === 'github_pat') {
    if (!secret || typeof secret !== 'string' || !secret.trim()) {
      res.status(400).json({ error: 'GitHub Personal Access Token is required' });
      return;
    }
    try {
      const { user, rateLimit } = await verifyGitHubToken(secret.trim());
      let acc = store.providerAccounts.find(
        (a) => a.ownerId === ownerId && a.providerId === 'github_pat',
      );
      const mergedConfig = {
        ...(acc?.config ?? {}),
        ...(typeof config === 'object' && config ? config : {}),
        login: user.login,
        avatarUrl: user.avatar_url || '',
      };
      if (!acc) {
        acc = {
          id: generateId('prv'),
          ownerId,
          providerId: 'github_pat',
          label: label?.trim() || `GitHub PAT (@${user.login})`,
          status: 'connected',
          encryptedSecret: encryptSecret(secret.trim()),
          config: mergedConfig,
          rateLimit,
          lastCheckedAt: now,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
        store.providerAccounts.push(acc);
      } else {
        acc.label = label?.trim() || `GitHub PAT (@${user.login})`;
        acc.status = 'connected';
        acc.encryptedSecret = encryptSecret(secret.trim());
        acc.config = mergedConfig;
        acc.rateLimit = rateLimit;
        acc.lastCheckedAt = now;
        acc.lastError = null;
        acc.updatedAt = now;
      }
      saveStore();
      addAuditLog(ownerId, 'provider.github_pat.connect', 'provider', acc.id, `Connected GitHub PAT @${user.login}`, req.auth!.email);
      res.json({ account: toPublicProviderAccount(acc) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'GitHub PAT verification failed' });
    }
    return;
  }

  if (providerId === 'telegram_bot') {
    if (!secret || typeof secret !== 'string' || !secret.trim()) {
      res.status(400).json({ error: 'Telegram Bot token is required' });
      return;
    }
    try {
      const bot = await verifyTelegramBot(secret.trim());
      let acc = store.providerAccounts.find(
        (a) => a.ownerId === ownerId && a.providerId === 'telegram_bot',
      );
      const mergedConfig = {
        ...(acc?.config ?? {}),
        ...(typeof config === 'object' && config ? config : {}),
        username: bot.username || '',
        firstName: bot.first_name || '',
        botId: bot.id,
      };
      if (!acc) {
        acc = {
          id: generateId('prv'),
          ownerId,
          providerId: 'telegram_bot',
          label: label?.trim() || `@${bot.username || bot.first_name || 'Bot'}`,
          status: 'connected',
          encryptedSecret: encryptSecret(secret.trim()),
          config: mergedConfig,
          lastCheckedAt: now,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
        store.providerAccounts.push(acc);
      } else {
        acc.label = label?.trim() || `@${bot.username || bot.first_name || 'Bot'}`;
        acc.status = 'connected';
        acc.encryptedSecret = encryptSecret(secret.trim());
        acc.config = mergedConfig;
        acc.lastCheckedAt = now;
        acc.lastError = null;
        acc.updatedAt = now;
      }
      saveStore();
      addAuditLog(ownerId, 'provider.telegram_bot.connect', 'provider', acc.id, `Connected Telegram Bot @${bot.username}`, req.auth!.email);
      res.json({ account: toPublicProviderAccount(acc), bot });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Telegram Bot verification failed' });
    }
    return;
  }

  res.status(400).json({ error: 'Unsupported provider connection type' });
});

app.patch('/api/v1/storage/:id', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const acc = store.providerAccounts.find(
    (a) => a.id === req.params['id'] && a.ownerId === req.auth!.uid,
  );
  if (!acc) {
    res.status(404).json({ error: 'Provider account not found' });
    return;
  }
  if (req.body?.config && typeof req.body.config === 'object') {
    acc.config = { ...acc.config, ...req.body.config };
  }
  if (typeof req.body?.label === 'string' && req.body.label.trim()) {
    acc.label = req.body.label.trim().slice(0, 120);
  }
  acc.updatedAt = new Date().toISOString();
  saveStore();
  res.json({ account: toPublicProviderAccount(acc) });
});

app.delete('/api/v1/storage/:id', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const idx = store.providerAccounts.findIndex(
    (a) => a.id === req.params['id'] && a.ownerId === req.auth!.uid,
  );
  if (idx < 0) {
    res.status(404).json({ error: 'Provider account not found' });
    return;
  }
  const [removed] = store.providerAccounts.splice(idx, 1);
  if (removed.providerId === 'telegram_mtproto') {
    await disconnectMtprotoAccount(removed.id).catch(() => {});
  }
  saveStore();
  addAuditLog(req.auth!.uid, 'provider.disconnect', 'provider', removed.id, `Disconnected ${removed.providerId}`, req.auth!.email);
  res.json({ ok: true });
});

// Real Telegram MTProto 3-Step Login Endpoints
app.post('/api/v1/storage/telegram-mtproto/save-creds', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const saved = await saveMtprotoApiCredentials(
      req.auth!.uid,
      req.body?.apiId,
      req.body?.apiHash,
    );
    res.json({ ok: true, apiId: saved.apiId });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Telegram API credentials' });
  }
});

app.post('/api/v1/storage/telegram-mtproto/send-code', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await startMtprotoLogin(
      req.auth!.uid,
      String(req.body?.phoneNumber || ''),
      req.body?.apiId,
      req.body?.apiHash,
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to send login code' });
  }
});

app.post('/api/v1/storage/telegram-mtproto/verify-code', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await verifyMtprotoCode(req.auth!.uid, String(req.body?.code || ''));
    if (result.status === 'connected') {
      addAuditLog(
        req.auth!.uid,
        'provider.telegram_mtproto.connect',
        'provider',
        result.account.id,
        `Connected Telegram User Session (${result.account.label})`,
        req.auth!.email,
      );
      res.json({
        status: 'connected',
        account: toPublicProviderAccount(result.account),
        user: result.user,
      });
      return;
    }
    res.json({ status: 'needs_password' });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid verification code' });
  }
});

app.post('/api/v1/storage/telegram-mtproto/verify-password', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await verifyMtprotoPassword(req.auth!.uid, String(req.body?.password || ''));
    addAuditLog(
      req.auth!.uid,
      'provider.telegram_mtproto.connect',
      'provider',
      result.account.id,
      `Connected Telegram User Session (${result.account.label})`,
      req.auth!.email,
    );
    res.json({
      status: 'connected',
      account: toPublicProviderAccount(result.account),
      user: result.user,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Two-step verification failed' });
  }
});

app.get('/api/v1/storage/github/repos', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const providerId = req.query['mode'] === 'pat' ? 'github_pat' : 'github_oauth';
  const acc =
    getActiveAccount(req.auth!.uid, providerId) ||
    getActiveAccount(req.auth!.uid, providerId === 'github_pat' ? 'github_oauth' : 'github_pat');
  if (!acc || !acc.encryptedSecret) {
    res.status(400).json({ error: 'Connect GitHub OAuth or PAT first' });
    return;
  }
  const token = decryptSecret(acc.encryptedSecret);
  if (!token) {
    res.status(500).json({ error: 'Stored token unavailable' });
    return;
  }
  try {
    const result = await listGitHubRepos(token);
    if (result.rateLimit) {
      acc.rateLimit = result.rateLimit;
      acc.lastCheckedAt = new Date().toISOString();
      saveStore();
    }
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'GitHub repo query failed' });
  }
});

app.get('/api/v1/storage/github/browse', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const repo = typeof req.query['repo'] === 'string' ? req.query['repo'] : '';
  const subPath = typeof req.query['path'] === 'string' ? req.query['path'] : '';
  const acc =
    getActiveAccount(req.auth!.uid, 'github_pat') || getActiveAccount(req.auth!.uid, 'github_oauth');
  if (!acc || !acc.encryptedSecret) {
    res.status(400).json({ error: 'Connect GitHub first' });
    return;
  }
  const token = decryptSecret(acc.encryptedSecret);
  if (!token) {
    res.status(500).json({ error: 'Stored token unavailable' });
    return;
  }
  try {
    const result = await browseGitHubRepo(token, repo, subPath);
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Browse failed' });
  }
});

app.get('/api/v1/storage/github/rate-limit', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const acc =
    getActiveAccount(req.auth!.uid, 'github_pat') || getActiveAccount(req.auth!.uid, 'github_oauth');
  if (!acc || !acc.encryptedSecret) {
    res.status(400).json({ error: 'No GitHub account connected' });
    return;
  }
  const token = decryptSecret(acc.encryptedSecret);
  if (!token) {
    res.status(500).json({ error: 'Token unavailable' });
    return;
  }
  const r = await fetch('https://api.github.com/rate_limit', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'FileForge/1.0' },
  });
  const rateLimit = extractGitHubRateLimit(r);
  if (rateLimit) {
    acc.rateLimit = rateLimit;
    acc.lastCheckedAt = new Date().toISOString();
    saveStore();
  }
  res.json({ rateLimit });
});

app.post('/api/v1/storage/telegram-bot/test', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const acc = getActiveAccount(req.auth!.uid, 'telegram_bot');
  const rawToken =
    typeof req.body?.token === 'string' && req.body.token.trim()
      ? req.body.token.trim()
      : acc?.encryptedSecret
        ? decryptSecret(acc.encryptedSecret)
        : null;
  if (!rawToken) {
    res.status(400).json({ error: 'Provide a bot token or connect one first' });
    return;
  }
  try {
    const bot = await verifyTelegramBot(rawToken);
    res.json({ ok: true, bot });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Bot check failed' });
  }
});

app.post('/api/v1/storage/telegram-bot/notify', requireApiAuth, async (req: AuthenticatedRequest, res: Response) => {
  const acc = getActiveAccount(req.auth!.uid, 'telegram_bot');
  if (!acc || !acc.encryptedSecret) {
    res.status(400).json({ error: 'Telegram Bot is not connected' });
    return;
  }
  const chatId = String(req.body?.chatId || acc.config['defaultChatId'] || '').trim();
  const message = String(req.body?.message || 'FileForge connection test succeeded.').trim();
  if (!chatId) {
    res.status(400).json({ error: 'Specify a Telegram Chat ID' });
    return;
  }
  const token = decryptSecret(acc.encryptedSecret);
  if (!token) {
    res.status(500).json({ error: 'Bot token unavailable' });
    return;
  }
  try {
    const sent = await sendTelegramBotMessage(token, chatId, message);
    res.json({ ok: true, messageId: sent?.message_id });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to send notification' });
  }
});

// ---------------------------------------------------------------------------
// Upload Jobs
// ---------------------------------------------------------------------------
app.get('/api/v1/upload-jobs', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const jobs = store.uploadJobs.filter((j) => j.ownerId === req.auth!.uid).slice(0, 50);
  res.json({ jobs });
});

app.get('/api/v1/upload-jobs/:id', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const job = store.uploadJobs.find((j) => j.id === req.params['id'] && j.ownerId === req.auth!.uid);
  if (!job) {
    res.status(404).json({ error: 'Upload job not found' });
    return;
  }
  res.json({ job });
});

// ---------------------------------------------------------------------------
// External API Clients & Tokens
// ---------------------------------------------------------------------------
app.get('/api/v1/apps', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const ownerId = req.auth!.uid;
  const apps = store.apiClients
    .filter((c) => c.ownerId === ownerId)
    .map((client) => ({
      ...client,
      tokens: store.apiTokens
        .filter((t) => t.clientId === client.id && t.ownerId === ownerId)
        .map(toPublicApiToken),
    }));
  res.json({ apps });
});

app.post('/api/v1/apps', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const { name, platform, description } = req.body ?? {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'Application name is required' });
    return;
  }
  const allowedPlatforms = ['android', 'windows', 'macos', 'ios', 'web', 'cli', 'other'];
  const client: ApiClientRecord = {
    id: generateId('app'),
    ownerId: req.auth!.uid,
    name: name.trim().slice(0, 80),
    platform: allowedPlatforms.includes(platform) ? platform : 'other',
    description: typeof description === 'string' ? description.trim().slice(0, 240) : '',
    createdAt: new Date().toISOString(),
  };
  const store = getStore();
  store.apiClients.unshift(client);
  saveStore();
  addAuditLog(req.auth!.uid, 'app.register', 'app', client.id, `Registered app "${client.name}" (${client.platform})`, req.auth!.email);
  res.status(201).json({ app: { ...client, tokens: [] } });
});

app.post('/api/v1/apps/register', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  // Alias matching requested spec route
  const { name, platform, description } = req.body ?? {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'Application name is required' });
    return;
  }
  const allowedPlatforms = ['android', 'windows', 'macos', 'ios', 'web', 'cli', 'other'];
  const client: ApiClientRecord = {
    id: generateId('app'),
    ownerId: req.auth!.uid,
    name: name.trim().slice(0, 80),
    platform: allowedPlatforms.includes(platform) ? platform : 'other',
    description: typeof description === 'string' ? description.trim().slice(0, 240) : '',
    createdAt: new Date().toISOString(),
  };
  const store = getStore();
  store.apiClients.unshift(client);
  saveStore();
  res.status(201).json({ app: { ...client, tokens: [] } });
});

app.delete('/api/v1/apps/:id', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const idx = store.apiClients.findIndex((c) => c.id === req.params['id'] && c.ownerId === req.auth!.uid);
  if (idx < 0) {
    res.status(404).json({ error: 'App not found' });
    return;
  }
  const [removed] = store.apiClients.splice(idx, 1);
  store.apiTokens = store.apiTokens.filter((t) => t.clientId !== removed.id);
  saveStore();
  addAuditLog(req.auth!.uid, 'app.delete', 'app', removed.id, `Removed app "${removed.name}"`, req.auth!.email);
  res.json({ ok: true });
});

app.post('/api/v1/apps/:id/tokens', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const client = store.apiClients.find((c) => c.id === req.params['id'] && c.ownerId === req.auth!.uid);
  if (!client) {
    res.status(404).json({ error: 'App not found' });
    return;
  }
  const label = typeof req.body?.label === 'string' && req.body.label.trim() ? req.body.label.trim() : `${client.name} token`;
  const scopes = Array.isArray(req.body?.scopes) && req.body.scopes.length > 0
    ? req.body.scopes.map(String)
    : ['files:read', 'files:write', 'links:write'];
  const expiresInDays = Number(req.body?.expiresInDays || 0);
  const { plainToken, prefix, tokenHash } = generateApiToken();

  const tokenRecord = {
    id: generateId('tok'),
    ownerId: req.auth!.uid,
    clientId: client.id,
    label: label.slice(0, 80),
    prefix,
    tokenHash,
    scopes,
    expiresAt: expiresInDays > 0 ? new Date(Date.now() + expiresInDays * 86400 * 1000).toISOString() : null,
    lastUsedAt: null,
    revoked: false,
    createdAt: new Date().toISOString(),
  };
  store.apiTokens.unshift(tokenRecord);
  saveStore();
  addAuditLog(req.auth!.uid, 'token.create', 'token', tokenRecord.id, `Issued API token "${label}" for ${client.name}`, req.auth!.email);

  res.status(201).json({
    token: toPublicApiToken(tokenRecord),
    plainToken,
  });
});

app.delete('/api/v1/tokens/:id', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const tok = store.apiTokens.find((t) => t.id === req.params['id'] && t.ownerId === req.auth!.uid);
  if (!tok) {
    res.status(404).json({ error: 'Token not found' });
    return;
  }
  tok.revoked = true;
  saveStore();
  addAuditLog(req.auth!.uid, 'token.revoke', 'token', tok.id, `Revoked API token "${tok.label}"`, req.auth!.email);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Settings & Audit Logs
// ---------------------------------------------------------------------------
app.get('/api/v1/settings', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({ settings: getOrCreateSettings(req.auth!.uid) });
});

app.patch('/api/v1/settings', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const settings = getOrCreateSettings(req.auth!.uid);
  const body = req.body ?? {};
  if (['dark', 'light', 'system'].includes(body.theme)) settings.theme = body.theme;
  if (typeof body.reducedMotion === 'boolean') settings.reducedMotion = body.reducedMotion;
  if (
    ['auto', 'local', 'github_oauth', 'github_pat', 'telegram_bot', 'telegram_mtproto'].includes(
      body.defaultProvider,
    )
  ) {
    settings.defaultProvider = body.defaultProvider;
  }
  if (body.defaultAlbumId === null || typeof body.defaultAlbumId === 'string') {
    settings.defaultAlbumId = body.defaultAlbumId || null;
  }
  if (typeof body.uploadConcurrency === 'number') {
    settings.uploadConcurrency = Math.max(1, Math.min(8, Math.round(body.uploadConcurrency)));
  }
  if (typeof body.maxRetries === 'number') {
    settings.maxRetries = Math.max(0, Math.min(5, Math.round(body.maxRetries)));
  }
  if (body.smartRouting && typeof body.smartRouting === 'object') {
    settings.smartRouting = {
      ...settings.smartRouting,
      ...body.smartRouting,
    };
  }
  settings.updatedAt = new Date().toISOString();
  saveStore();
  res.json({ settings });
});

app.get('/api/v1/audit-logs', requireApiAuth, (req: AuthenticatedRequest, res: Response) => {
  const store = getStore();
  const logs = store.auditLogs.filter((l) => l.ownerId === req.auth!.uid).slice(0, 100);
  res.json({ logs });
});

// ---------------------------------------------------------------------------
// Vite Dev Middleware / Production Static Server
// ---------------------------------------------------------------------------
async function startServer() {
  const cleaned = cleanupExpiredChunks();
  if (cleaned > 0) {
    console.log(`[FileForge] Cleaned up ${cleaned} stale chunk file(s)`);
  }
  setInterval(() => {
    cleanupExpiredChunks();
  }, 60 * 60 * 1000).unref();

  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`FileForge server listening on http://0.0.0.0:${port}`);
    // Pre-warm GitHub Release cache in the background for instant first upload
    const s = getStore();
    for (const acc of s.providerAccounts) {
      if ((acc.providerId === 'github_pat' || acc.providerId === 'github_oauth') && acc.status === 'connected') {
        void warmGitHubVaultCache(acc);
      }
    }
  });
  // Keep persistent proxy connections warm across chunk waves (Node default is only 5s!)
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 300_000;
}

startServer();
