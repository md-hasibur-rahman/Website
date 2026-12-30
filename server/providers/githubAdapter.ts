import fs from 'node:fs';
import https from 'node:https';
import { decryptSecret } from '../crypto.ts';
import { saveStoreSoon } from '../store.ts';
import type { FileLocationRecord, ProviderAccountRecord } from '../types.ts';
import type {
  ProviderDownloadResult,
  ProviderStatusResult,
  ProviderUploadOptions,
  ProviderUploadResult,
  StorageProviderAdapter,
} from './types.ts';

const GITHUB_API = 'https://api.github.com';
const DEFAULT_STORAGE_REPO_NAME = 'fileforge-storage';
const DEFAULT_RELEASE_TAG = 'fileforge-assets';
const MAX_RELEASE_ASSETS = 900; // Stay safely under GitHub's 1000 assets-per-release limit
const RELEASE_CACHE_TTL_MS = 10 * 60 * 1000;

const keepAliveAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 16,
  maxFreeSockets: 8,
});

interface CachedVaultRelease {
  repo: string;
  branch: string;
  releaseId: number;
  tagName: string;
  uploadUrl: string;
  assetCount: number;
  cachedAt: number;
}

const vaultReleaseCache = new Map<string, CachedVaultRelease>();

function ghHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'FileForge/1.0',
  };
}

export function extractGitHubRateLimit(res: Response) {
  const remaining = res.headers.get('x-ratelimit-remaining');
  const limit = res.headers.get('x-ratelimit-limit');
  const reset = res.headers.get('x-ratelimit-reset');
  if (!remaining && !limit) return null;
  return {
    remaining: remaining ? Number(remaining) : undefined,
    limit: limit ? Number(limit) : undefined,
    resetAt: reset ? new Date(Number(reset) * 1000).toISOString() : undefined,
  };
}

export async function verifyGitHubToken(token: string) {
  const res = await fetch(`${GITHUB_API}/user`, { headers: ghHeaders(token) });
  const rateLimit = extractGitHubRateLimit(res);
  if (!res.ok) {
    throw new Error(`GitHub rejected token (HTTP ${res.status})`);
  }
  const user = (await res.json()) as {
    login: string;
    name?: string;
    avatar_url?: string;
    html_url?: string;
  };
  return { user, rateLimit };
}

export async function listGitHubRepos(token: string) {
  const res = await fetch(
    `${GITHUB_API}/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator`,
    { headers: ghHeaders(token) },
  );
  const rateLimit = extractGitHubRateLimit(res);
  if (!res.ok) {
    throw new Error(`Unable to list GitHub repositories (HTTP ${res.status})`);
  }
  const repos = (await res.json()) as Array<{
    id: number;
    full_name: string;
    name: string;
    private: boolean;
    default_branch: string;
    size: number;
    updated_at: string;
  }>;
  return {
    repos: repos.map((r) => ({
      id: r.id,
      fullName: r.full_name,
      name: r.name,
      private: r.private,
      defaultBranch: r.default_branch,
      sizeKb: r.size,
      updatedAt: r.updated_at,
    })),
    rateLimit,
  };
}

export async function browseGitHubRepo(token: string, repoFullName: string, subPath = '') {
  const cleanRepo = repoFullName.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(cleanRepo)) {
    throw new Error('Invalid repository name');
  }
  const cleanPath = subPath.replace(/^\/+/, '').replace(/\.\./g, '');
  const url = cleanPath
    ? `${GITHUB_API}/repos/${cleanRepo}/contents/${cleanPath}`
    : `${GITHUB_API}/repos/${cleanRepo}/contents`;
  const res = await fetch(url, { headers: ghHeaders(token) });
  const rateLimit = extractGitHubRateLimit(res);
  if (!res.ok) {
    throw new Error(`Failed to browse repository (HTTP ${res.status})`);
  }
  const data = await res.json();
  const list = Array.isArray(data) ? data : [data];
  return {
    entries: list.map((item: Record<string, unknown>) => ({
      name: String(item['name'] ?? ''),
      path: String(item['path'] ?? ''),
      type: String(item['type'] ?? 'file'),
      size: Number(item['size'] ?? 0),
      sha: String(item['sha'] ?? ''),
    })),
    rateLimit,
  };
}

function getTokenFromAccount(account?: ProviderAccountRecord | null): string {
  if (!account || !account.encryptedSecret) {
    throw new Error('GitHub credentials are not connected');
  }
  const token = decryptSecret(account.encryptedSecret);
  if (!token) {
    throw new Error('Stored GitHub credential could not be decrypted');
  }
  return token;
}

async function ensureStorageRepo(
  token: string,
  account: ProviderAccountRecord,
): Promise<{ repo: string; branch: string }> {
  const existingRepo = String(account.config['repo'] ?? '').trim();
  const existingBranch = String(account.config['branch'] ?? 'main').trim() || 'main';
  if (existingRepo && /^[\w.-]+\/[\w.-]+$/.test(existingRepo)) {
    return { repo: existingRepo, branch: existingBranch };
  }

  let login = String(account.config['login'] ?? '').trim();
  if (!login) {
    const { user } = await verifyGitHubToken(token);
    login = user.login;
    account.config['login'] = login;
  }

  const candidateFull = `${login}/${DEFAULT_STORAGE_REPO_NAME}`;
  // Reuse existing private vault repo if it already exists
  const checkRes = await fetch(`${GITHUB_API}/repos/${candidateFull}`, {
    headers: ghHeaders(token),
  });
  if (checkRes.ok) {
    const repoInfo = (await checkRes.json()) as { full_name: string; default_branch?: string };
    const branch = repoInfo.default_branch || 'main';
    account.config['repo'] = repoInfo.full_name;
    account.config['branch'] = branch;
    account.config['storageMode'] = 'releases';
    account.updatedAt = new Date().toISOString();
    saveStoreSoon(100);
    return { repo: repoInfo.full_name, branch };
  }

  // Auto-create a clean private repository (auto_init provides a single commit so Releases work)
  const createRes = await fetch(`${GITHUB_API}/user/repos`, {
    method: 'POST',
    headers: {
      ...ghHeaders(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: DEFAULT_STORAGE_REPO_NAME,
      description: 'Private FileForge release asset vault (uploaded files are stored in Releases).',
      private: true,
      auto_init: true,
      has_issues: false,
      has_wiki: false,
      has_projects: false,
    }),
  });
  if (!createRes.ok) {
    const text = await createRes.text().catch(() => '');
    throw new Error(
      `Could not auto-create GitHub repository "${DEFAULT_STORAGE_REPO_NAME}" (HTTP ${createRes.status}). Make sure your token has repo scope. ${text.slice(0, 120)}`,
    );
  }
  const created = (await createRes.json()) as { full_name: string; default_branch?: string };
  const branch = created.default_branch || 'main';
  account.config['repo'] = created.full_name;
  account.config['branch'] = branch;
  account.config['storageMode'] = 'releases';
  account.updatedAt = new Date().toISOString();
  saveStoreSoon(100);
  return { repo: created.full_name, branch };
}

interface GitHubReleaseInfo {
  id: number;
  tag_name: string;
  upload_url: string;
  assets?: Array<{ id: number }>;
}

async function ensureVaultReleaseCached(
  token: string,
  account: ProviderAccountRecord,
  forceRefresh = false,
): Promise<CachedVaultRelease> {
  const cached = vaultReleaseCache.get(account.id);
  if (
    !forceRefresh &&
    cached &&
    Date.now() - cached.cachedAt < RELEASE_CACHE_TTL_MS &&
    cached.assetCount < MAX_RELEASE_ASSETS
  ) {
    return cached;
  }

  const { repo, branch } = await ensureStorageRepo(token, account);
  const release = await ensureVaultRelease(token, repo, branch);
  const entry: CachedVaultRelease = {
    repo,
    branch,
    releaseId: release.id,
    tagName: release.tag_name,
    uploadUrl: release.upload_url,
    assetCount: release.assets?.length ?? 0,
    cachedAt: Date.now(),
  };
  vaultReleaseCache.set(account.id, entry);
  return entry;
}

async function ensureVaultRelease(
  token: string,
  repo: string,
  branch: string,
): Promise<GitHubReleaseInfo> {
  const listRes = await fetch(`${GITHUB_API}/repos/${repo}/releases?per_page=20`, {
    headers: ghHeaders(token),
  });
  if (listRes.ok) {
    const releases = (await listRes.json()) as GitHubReleaseInfo[];
    const usable = releases.find(
      (r) =>
        r.tag_name.startsWith(DEFAULT_RELEASE_TAG) &&
        (r.assets?.length ?? 0) < MAX_RELEASE_ASSETS,
    );
    if (usable) return usable;

    const existingTags = new Set(releases.map((r) => r.tag_name));
    let nextTag = DEFAULT_RELEASE_TAG;
    let idx = 2;
    while (existingTags.has(nextTag)) {
      nextTag = `${DEFAULT_RELEASE_TAG}-${idx}`;
      idx += 1;
    }
    return createRelease(token, repo, branch, nextTag);
  }

  return createRelease(token, repo, branch, DEFAULT_RELEASE_TAG);
}

async function createRelease(
  token: string,
  repo: string,
  branch: string,
  tagName: string,
): Promise<GitHubReleaseInfo> {
  const payload = JSON.stringify({
    tag_name: tagName,
    target_commitish: branch,
    name: tagName === DEFAULT_RELEASE_TAG ? 'FileForge Vault' : `FileForge Vault (${tagName})`,
    body: 'Automated private file storage managed by FileForge. Uploaded APKs, archives, and files are stored as release assets without cluttering the repository tree.',
    draft: false,
    prerelease: false,
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await fetch(`${GITHUB_API}/repos/${repo}/releases`, {
      method: 'POST',
      headers: {
        ...ghHeaders(token),
        'Content-Type': 'application/json',
      },
      body: payload,
    });
    if (res.ok) {
      return (await res.json()) as GitHubReleaseInfo;
    }
    if (attempt === 0 && (res.status === 422 || res.status === 404)) {
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to create GitHub Release "${tagName}" (HTTP ${res.status}): ${text.slice(0, 140)}`);
  }
  throw new Error('Failed to create GitHub Release');
}

function streamUploadAsset(params: {
  url: string;
  token: string;
  contentType: string;
  totalBytes: number;
  buffer: Buffer;
  filePath?: string;
  onProgress?: ProviderUploadOptions['onProgress'];
}): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const target = new URL(params.url);
    const startTime = Date.now();
    let sent = 0;
    let lastReport = 0;
    let settled = false;

    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = https.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        agent: keepAliveAgent,
        headers: {
          ...ghHeaders(params.token),
          'Content-Type': params.contentType,
          'Content-Length': String(params.totalBytes),
        },
        timeout: 180_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', (err) => finishErr(err));
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('GitHub Release upload timed out'));
    });
    req.on('error', (err) => finishErr(err));

    const report = (force = false) => {
      if (!params.onProgress) return;
      const now = Date.now();
      if (!force && now - lastReport < 120) return;
      lastReport = now;
      const elapsedSec = Math.max(0.05, (now - startTime) / 1000);
      params.onProgress(sent, params.totalBytes, sent / elapsedSec);
    };

    if (params.filePath && fs.existsSync(params.filePath)) {
      const rs = fs.createReadStream(params.filePath, { highWaterMark: 1024 * 1024 });
      rs.on('data', (chunk) => {
        sent += chunk.length;
        report();
      });
      rs.on('error', (err) => {
        req.destroy(err);
        finishErr(err);
      });
      rs.on('end', () => report(true));
      rs.pipe(req);
    } else {
      // Stream buffer in 1 MB slices for maximum throughput & responsive backpressure
      const SLICE = 1024 * 1024;
      let offset = 0;
      const writeNext = () => {
        while (offset < params.buffer.length) {
          const end = Math.min(params.buffer.length, offset + SLICE);
          const ok = req.write(params.buffer.subarray(offset, end));
          offset = end;
          sent = offset;
          report(offset === params.buffer.length);
          if (!ok) {
            req.once('drain', writeNext);
            return;
          }
        }
        req.end();
      };
      writeNext();
    }
  });
}

export async function warmGitHubVaultCache(account: ProviderAccountRecord): Promise<void> {
  try {
    if (!account || account.status !== 'connected' || !account.encryptedSecret) return;
    const token = getTokenFromAccount(account);
    await ensureVaultReleaseCached(token, account, false);
  } catch {
    // Non-fatal background warmup
  }
}

function createGitHubAdapter(providerId: 'github_oauth' | 'github_pat'): StorageProviderAdapter {
  return {
    providerId,

    async getStatus(account): Promise<ProviderStatusResult> {
      if (!account || account.status !== 'connected' || !account.encryptedSecret) {
        return {
          providerId,
          available:
            providerId === 'github_pat'
              ? true
              : Boolean(process.env['GITHUB_CLIENT_ID'] && process.env['GITHUB_CLIENT_SECRET']),
          connected: false,
          label: providerId === 'github_oauth' ? 'GitHub OAuth' : 'GitHub PAT',
          details:
            providerId === 'github_oauth' &&
            (!process.env['GITHUB_CLIENT_ID'] || !process.env['GITHUB_CLIENT_SECRET'])
              ? 'Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in Settings > Secrets to enable OAuth.'
              : 'Not connected yet.',
        };
      }
      return {
        providerId,
        available: true,
        connected: true,
        label: account.label,
        details: account.config['repo']
          ? `Releases ready · ${String(account.config['repo'])}`
          : 'Connected — auto-creates private repo & Releases on first upload.',
        rateLimit: account.rateLimit ?? null,
      };
    },

    async upload(fileId, fileName, mimeType, buffer, account, options): Promise<ProviderUploadResult> {
      if (!account) {
        throw new Error('GitHub credentials are not connected');
      }
      const token = getTokenFromAccount(account);
      const safeFile = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'file.bin';
      const assetName = `${fileId}_${safeFile}`;
      const contentType = mimeType || 'application/octet-stream';

      let lastErr: Error | null = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const forceRefresh = attempt > 0;
        const vault = await ensureVaultReleaseCached(token, account, forceRefresh);
        const uploadBase = vault.uploadUrl.replace(/\{\?.*\}$/, '');
        const uploadEndpoint = `${uploadBase}?name=${encodeURIComponent(assetName)}`;

        try {
          const res = await streamUploadAsset({
            url: uploadEndpoint,
            token,
            contentType,
            totalBytes: buffer.length,
            buffer,
            filePath: options?.filePath,
            onProgress: options?.onProgress,
          });

          const rlRem = res.headers['x-ratelimit-remaining'];
          const rlLim = res.headers['x-ratelimit-limit'];
          const rlReset = res.headers['x-ratelimit-reset'];
          if (rlRem || rlLim) {
            account.rateLimit = {
              remaining: rlRem ? Number(Array.isArray(rlRem) ? rlRem[0] : rlRem) : undefined,
              limit: rlLim ? Number(Array.isArray(rlLim) ? rlLim[0] : rlLim) : undefined,
              resetAt: rlReset
                ? new Date(Number(Array.isArray(rlReset) ? rlReset[0] : rlReset) * 1000).toISOString()
                : undefined,
            };
            account.lastCheckedAt = new Date().toISOString();
          }

          if (res.status >= 200 && res.status < 300) {
            vault.assetCount += 1;
            account.config['releaseTag'] = vault.tagName;
            account.config['storageMode'] = 'releases';
            saveStoreSoon(100);

            const asset = JSON.parse(res.body || '{}') as {
              id: number;
              name: string;
              content_type?: string;
              browser_download_url?: string;
            };

            return {
              remoteId: `${vault.repo}:asset:${asset.id}`,
              remotePath: `github-release://${vault.repo}/${vault.tagName}/${asset.name}`,
              remoteMeta: {
                kind: 'release_asset',
                repo: vault.repo,
                branch: vault.branch,
                releaseId: vault.releaseId,
                releaseTag: vault.tagName,
                assetId: asset.id,
                assetName: asset.name,
                browserDownloadUrl: asset.browser_download_url || null,
                contentType: asset.content_type || contentType,
              },
            };
          }

          // Retryable GitHub statuses (stale release cache, transient 5xx, rate burst)
          if (
            attempt < 2 &&
            (res.status === 404 || res.status === 422 || res.status === 408 || res.status >= 500)
          ) {
            vaultReleaseCache.delete(account.id);
            await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
            lastErr = new Error(`GitHub Release upload HTTP ${res.status}: ${res.body.slice(0, 140)}`);
            continue;
          }

          throw new Error(`GitHub Release upload failed (HTTP ${res.status}): ${res.body.slice(0, 160)}`);
        } catch (err) {
          lastErr = err instanceof Error ? err : new Error(String(err));
          if (attempt < 2) {
            vaultReleaseCache.delete(account.id);
            await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
            continue;
          }
          throw lastErr;
        }
      }
      throw lastErr || new Error('GitHub Release upload failed');
    },

    async download(location: FileLocationRecord, account): Promise<ProviderDownloadResult> {
      const token = getTokenFromAccount(account);
      const repo = String(location.remoteMeta?.['repo'] ?? '');

      // New GitHub Releases asset download path (works for private repos!)
      if (location.remoteMeta?.['kind'] === 'release_asset' && location.remoteMeta?.['assetId']) {
        const assetId = String(location.remoteMeta['assetId']);
        const res = await fetch(`${GITHUB_API}/repos/${repo}/releases/assets/${assetId}`, {
          headers: {
            ...ghHeaders(token),
            Accept: 'application/octet-stream',
          },
        });
        if (!res.ok) {
          throw new Error(`GitHub Release asset download failed (HTTP ${res.status})`);
        }
        const arr = await res.arrayBuffer();
        return {
          buffer: Buffer.from(arr),
          contentType:
            String(location.remoteMeta['contentType'] ?? '') ||
            res.headers.get('content-type') ||
            undefined,
        };
      }

      // Legacy Contents API download fallback
      const filePath = String(location.remoteMeta?.['path'] ?? '');
      const branch = String(location.remoteMeta?.['branch'] ?? 'main');
      if (!repo || !filePath) {
        throw new Error('GitHub file location metadata is incomplete');
      }
      const res = await fetch(
        `${GITHUB_API}/repos/${repo}/contents/${filePath}?ref=${encodeURIComponent(branch)}`,
        {
          headers: {
            ...ghHeaders(token),
            Accept: 'application/vnd.github.raw+json',
          },
        },
      );
      if (!res.ok) {
        throw new Error(`GitHub download failed (HTTP ${res.status})`);
      }
      const arr = await res.arrayBuffer();
      return {
        buffer: Buffer.from(arr),
        contentType: res.headers.get('content-type') || undefined,
      };
    },

    async delete(location: FileLocationRecord, account): Promise<void> {
      const token = getTokenFromAccount(account);
      const repo = String(location.remoteMeta?.['repo'] ?? '');

      if (location.remoteMeta?.['kind'] === 'release_asset' && location.remoteMeta?.['assetId']) {
        const assetId = String(location.remoteMeta['assetId']);
        const res = await fetch(`${GITHUB_API}/repos/${repo}/releases/assets/${assetId}`, {
          method: 'DELETE',
          headers: ghHeaders(token),
        });
        if (!res.ok && res.status !== 404) {
          throw new Error(`GitHub Release asset delete failed (HTTP ${res.status})`);
        }
        return;
      }

      const filePath = String(location.remoteMeta?.['path'] ?? '');
      const sha = String(location.remoteMeta?.['sha'] ?? '');
      const branch = String(location.remoteMeta?.['branch'] ?? 'main');
      if (!repo || !filePath || !sha) return;

      const res = await fetch(`${GITHUB_API}/repos/${repo}/contents/${filePath}`, {
        method: 'DELETE',
        headers: {
          ...ghHeaders(token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: `FileForge delete: ${filePath}`,
          sha,
          branch,
        }),
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`GitHub delete failed (HTTP ${res.status})`);
      }
    },
  };
}

export const githubOAuthAdapter = createGitHubAdapter('github_oauth');
export const githubPatAdapter = createGitHubAdapter('github_pat');
