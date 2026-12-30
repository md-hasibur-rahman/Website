import { authFetch, getAuthToken } from './firebase';
import type {
  AlbumItem,
  ApiClientItem,
  ApiTokenItem,
  AuditLogItem,
  DefaultProviderSetting,
  FileItem,
  FileStats,
  LinkItem,
  LinkMode,
  ProviderAccount,
  ProviderStatus,
  UserSettings,
} from './types';

async function readJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function generateClientThumbnail(file: File): Promise<Blob | null> {
  const mime = (file.type || '').toLowerCase();
  const isImage = mime.startsWith('image/') && !mime.includes('svg');
  const isVideo = mime.startsWith('video/');
  if (!isImage && !isVideo) return null;

  return new Promise((resolve) => {
    let settled = false;
    let url = '';
    const finish = (blob: Blob | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
      resolve(blob);
    };

    // Never let thumbnail extraction stall an upload
    const timer = window.setTimeout(() => finish(null), 2500);

    try {
      url = URL.createObjectURL(file);
    } catch {
      finish(null);
      return;
    }

    if (isImage) {
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 640;
          const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round((img.width || 1) * scale));
          canvas.height = Math.max(1, Math.round((img.height || 1) * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            finish(null);
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((blob) => finish(blob), 'image/webp', 0.82);
        } catch {
          finish(null);
        }
      };
      img.onerror = () => finish(null);
      img.src = url;
      return;
    }

    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.onloadeddata = () => {
      try {
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        video.currentTime = Math.min(1, Math.max(0, dur * 0.1 || 0));
      } catch {
        finish(null);
      }
    };
    video.onseeked = () => {
      try {
        const maxDim = 640;
        const vw = video.videoWidth || 320;
        const vh = video.videoHeight || 180;
        const scale = Math.min(1, maxDim / Math.max(vw, vh));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vw * scale));
        canvas.height = Math.max(1, Math.round(vh * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => finish(blob), 'image/webp', 0.8);
      } catch {
        finish(null);
      }
    };
    video.onerror = () => finish(null);
    video.src = url;
  });
}

export async function listFiles(params: {
  category?: string;
  albumId?: string;
  q?: string;
  sort?: string;
  page?: number;
  limit?: number;
}) {
  const qs = new URLSearchParams();
  if (params.category) qs.set('category', params.category);
  if (params.albumId) qs.set('albumId', params.albumId);
  if (params.q) qs.set('q', params.q);
  if (params.sort) qs.set('sort', params.sort);
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  const res = await authFetch(`/api/v1/files?${qs.toString()}`);
  return readJson<{
    files: FileItem[];
    pagination: { page: number; limit: number; total: number; hasMore: boolean };
    stats: FileStats;
  }>(res);
}

export async function getFileDetail(fileId: string) {
  const res = await authFetch(`/api/v1/files/${encodeURIComponent(fileId)}`);
  return readJson<{ file: FileItem; links: LinkItem[] }>(res);
}

export async function updateFile(fileId: string, body: { name?: string; albumId?: string | null }) {
  const res = await authFetch(`/api/v1/files/${encodeURIComponent(fileId)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return readJson<{ file: FileItem }>(res);
}

export async function deleteFile(fileId: string) {
  const res = await authFetch(`/api/v1/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
  });
  return readJson<{ ok: boolean }>(res);
}

export async function rerunFilePreview(fileId: string) {
  const res = await authFetch(`/api/v1/files/${encodeURIComponent(fileId)}/preview`, {
    method: 'POST',
  });
  return readJson<{ file: FileItem }>(res);
}

export async function bulkFileAction(body: {
  action: 'move' | 'delete';
  fileIds: string[];
  albumId?: string | null;
}) {
  const res = await authFetch('/api/v1/files/bulk', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return readJson<{ ok: boolean; count: number }>(res);
}

function friendlyNetworkError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Network error');
  if (/failed to fetch|networkerror|load failed/i.test(raw)) {
    return 'Connection interrupted. Please check your internet and tap Retry.';
  }
  return raw;
}

function uploadRawChunkXhr(params: {
  url: string;
  body: Blob;
  contentType: string;
  token: string;
  onBytes: (loaded: number) => void;
  registerXhr: (xhr: XMLHttpRequest) => void;
  unregisterXhr: (xhr: XMLHttpRequest) => void;
}): Promise<{
  status: number;
  data: {
    completed?: boolean;
    finalizing?: boolean;
    jobId?: string | null;
    file?: FileItem;
    duplicate?: { id: string; name: string } | null;
    error?: string;
  };
}> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    params.registerXhr(xhr);
    // Hard safety cap of 5 min; real detection uses the 45s *inactivity* stall watchdog below
    // so a healthy upload on a slower link is NEVER killed at 85% and restarted from zero!
    xhr.timeout = 300_000;

    let settled = false;
    let stallTimer = window.setTimeout(() => {
      if (!settled) {
        try {
          xhr.abort();
        } catch {
          // ignore
        }
        settled = true;
        params.unregisterXhr(xhr);
        reject(new Error('Chunk upload stalled (no progress for 45s)'));
      }
    }, 45_000);

    const resetStall = () => {
      window.clearTimeout(stallTimer);
      stallTimer = window.setTimeout(() => {
        if (!settled) {
          try {
            xhr.abort();
          } catch {
            // ignore
          }
          settled = true;
          params.unregisterXhr(xhr);
          reject(new Error('Chunk upload stalled (no progress for 45s)'));
        }
      }, 45_000);
    };

    const cleanup = () => {
      window.clearTimeout(stallTimer);
      params.unregisterXhr(xhr);
    };

    xhr.upload.onprogress = (ev) => {
      resetStall();
      if (ev.lengthComputable) params.onBytes(ev.loaded);
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = {};
      }
      resolve({ status: xhr.status, data });
    };

    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Network error during chunk upload'));
    };
    xhr.ontimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Chunk upload timed out'));
    };
    xhr.onabort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Upload cancelled'));
    };

    xhr.open('PUT', params.url);
    xhr.setRequestHeader('Authorization', `Bearer ${params.token}`);
    xhr.setRequestHeader('Content-Type', params.contentType);
    xhr.send(params.body);
  });
}

async function pollUploadJob(params: {
  jobId: string;
  onProgress: (pct: number, speedBps: number, etaSec: number | null, stageMessage?: string | null) => void;
  isAborted: () => boolean;
}): Promise<{ file: FileItem; duplicate: { id: string; name: string } | null }> {
  let consecutiveErrors = 0;
  let firstPoll = true;

  while (true) {
    if (params.isAborted()) throw new Error('Upload cancelled');
    await new Promise((r) => setTimeout(r, firstPoll ? 200 : 600));
    firstPoll = false;
    if (params.isAborted()) throw new Error('Upload cancelled');

    try {
      const res = await authFetch(`/api/v1/files/upload/jobs/${encodeURIComponent(params.jobId)}`);
      if (!res.ok) {
        consecutiveErrors += 1;
        if (consecutiveErrors >= 8) {
          throw new Error(`Could not check upload status (HTTP ${res.status})`);
        }
        continue;
      }
      consecutiveErrors = 0;

      const data = (await res.json()) as {
        job: {
          status: string;
          progressPct: number;
          bytesUploaded: number;
          sizeBytes: number;
          speedBps: number;
          stageMessage: string | null;
          errorMessage: string | null;
        };
        completed: boolean;
        failed: boolean;
        file?: FileItem | null;
        duplicate?: { id: string; name: string } | null;
      };

      const speed = data.job.speedBps || 0;
      const rem = Math.max(0, (data.job.sizeBytes || 0) - (data.job.bytesUploaded || 0));
      const eta = speed > 0 ? Math.ceil(rem / speed) : null;
      // Map server finalize progress cleanly into the 60%–99% visual bar
      const mappedPct = data.completed
        ? 100
        : Math.min(99, Math.max(60, Math.round(60 + (data.job.progressPct || 0) * 0.39)));
      params.onProgress(mappedPct, speed, eta, data.job.stageMessage);

      if (data.completed && data.file) {
        return { file: data.file, duplicate: data.duplicate ?? null };
      }
      if (data.failed) {
        throw new Error(data.job.errorMessage || 'Storage upload failed');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg === 'Upload cancelled' ||
        msg.includes('Storage upload failed') ||
        msg.includes('Could not check upload status')
      ) {
        throw err;
      }
      consecutiveErrors += 1;
      if (consecutiveErrors >= 10) {
        throw new Error(friendlyNetworkError(err));
      }
    }
  }
}

interface SavedResumeSession {
  sessionId: string;
  chunkSize: number;
  totalChunks: number;
  savedAt: number;
}

function getResumeKey(file: File, providerId: DefaultProviderSetting): string {
  return `ff_resume_${file.name}_${file.size}_${file.lastModified}_${providerId}`;
}

function loadResumeSession(key: string): SavedResumeSession | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedResumeSession;
    if (!parsed?.sessionId || !parsed.chunkSize || !parsed.totalChunks) return null;
    if (Date.now() - parsed.savedAt > 20 * 60 * 60 * 1000) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveResumeSession(key: string, data: SavedResumeSession): void {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

function clearResumeSession(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

export async function uploadFileWithProgress(params: {
  file: File;
  providerId: DefaultProviderSetting;
  albumId: string | null;
  onProgress: (pct: number, speedBps: number, etaSec: number | null, stageMessage?: string | null) => void;
  registerAbort?: (abort: () => void) => void;
}): Promise<{ file: FileItem; duplicate: { id: string; name: string } | null }> {
  let token = await getAuthToken();
  // Start thumbnail generation in parallel so it NEVER delays starting the upload!
  const thumbPromise = generateClientThumbnail(params.file);

  // Adaptive zero-FormData raw binary chunked streaming for files > 4 MB
  // Sized to avoid browser 6-connection caps, proxy buffering stalls, and timeout retry storms!
  const CHUNK_THRESHOLD = 4 * 1024 * 1024;

  if (params.file.size > CHUNK_THRESHOLD) {
    const CHUNK_SIZE = params.file.size > 32 * 1024 * 1024 ? 2 * 1024 * 1024 : 1 * 1024 * 1024;
    const MAX_LANES = 6; // Strictly matches browser HTTP/1.1 per-origin cap
    const totalChunks = Math.ceil(params.file.size / CHUNK_SIZE);
    const resumeKey = getResumeKey(params.file, params.providerId);

    let sessionId = '';
    const alreadyUploaded = new Set<number>();
    let aborted = false;
    const activeXhrs = new Set<XMLHttpRequest>();
    params.registerAbort?.(() => {
      aborted = true;
      for (const x of activeXhrs) {
        try {
          x.abort();
        } catch {
          // ignore
        }
      }
    });

    // Try resuming an existing server session for the exact same file before creating a new one
    const saved = loadResumeSession(resumeKey);
    if (saved && saved.chunkSize === CHUNK_SIZE && saved.totalChunks === totalChunks) {
      try {
        const statusRes = await authFetch(
          `/api/v1/files/upload/${encodeURIComponent(saved.sessionId)}`,
        );
        if (statusRes.ok) {
          const st = (await statusRes.json()) as {
            sessionId: string;
            finalizing: boolean;
            jobId: string | null;
            uploadedChunks: number[];
          };
          if (st.finalizing && st.jobId) {
            params.onProgress(60, 0, null, 'Resuming finalization…');
            const done = await pollUploadJob({
              jobId: st.jobId,
              onProgress: params.onProgress,
              isAborted: () => aborted,
            });
            clearResumeSession(resumeKey);
            return done;
          }
          sessionId = st.sessionId;
          for (const idx of st.uploadedChunks ?? []) {
            if (idx >= 0 && idx < totalChunks) alreadyUploaded.add(idx);
          }
        } else {
          clearResumeSession(resumeKey);
        }
      } catch {
        // Fall through to creating a fresh session
      }
    }

    if (!sessionId) {
      let initRes: Response;
      try {
        initRes = await authFetch('/api/v1/files/upload/init', {
          method: 'POST',
          body: JSON.stringify({
            fileName: params.file.name,
            mimeType: params.file.type || 'application/octet-stream',
            sizeBytes: params.file.size,
            totalChunks,
            providerId: params.providerId,
            albumId: params.albumId,
          }),
        });
      } catch (err) {
        throw new Error(friendlyNetworkError(err));
      }
      const { session } = await readJson<{ session: { id: string } }>(initRes);
      sessionId = session.id;
      saveResumeSession(resumeKey, {
        sessionId,
        chunkSize: CHUNK_SIZE,
        totalChunks,
        savedAt: Date.now(),
      });
    }

    // Fire off raw thumbnail upload in parallel as soon as it's ready
    const thumbUploadPromise = thumbPromise
      .then(async (thumb) => {
        if (!thumb || aborted) return;
        try {
          await uploadRawChunkXhr({
            url: `/api/v1/files/upload/${encodeURIComponent(sessionId)}/thumb`,
            body: thumb,
            contentType: thumb.type || 'image/webp',
            token,
            onBytes: () => {},
            registerXhr: (x) => activeXhrs.add(x),
            unregisterXhr: (x) => activeXhrs.delete(x),
          });
        } catch {
          // Non-fatal: server extracts icons/previews automatically if thumbnail fails
        }
      })
      .catch(() => {});

    const chunkLoaded = new Array<number>(totalChunks).fill(0);
    let confirmedChunks = alreadyUploaded.size;
    let initialBytes = 0;
    for (const idx of alreadyUploaded) {
      const s = idx * CHUNK_SIZE;
      const e = Math.min(params.file.size, s + CHUNK_SIZE);
      chunkLoaded[idx] = e - s;
      initialBytes += e - s;
    }

    const startTime = Date.now();
    let lastEmit = 0;
    let lastSampleTime = startTime;
    let lastSampleBytes = initialBytes;
    let emaSpeedBps = 0;
    const speedWindow: Array<{ t: number; bytes: number }> = [{ t: startTime, bytes: initialBytes }];

    // AIMD dynamic concurrency: starts gently at 3 lanes (prevents proxy buffering & retry storms),
    // scales up to 6 on fast links, drops to 2 on congested links!
    let targetLanes = totalChunks <= 4 ? totalChunks : 3;
    let activeWorkers = 0;
    const pendingIndices: number[] = [];
    for (let i = 0; i < totalChunks; i++) {
      if (!alreadyUploaded.has(i)) pendingIndices.push(i);
    }

    const emitChunkProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 120) return;
      lastEmit = now;

      let totalLoaded = 0;
      for (let k = 0; k < chunkLoaded.length; k++) totalLoaded += chunkLoaded[k];

      const deltaBytes = Math.max(0, totalLoaded - lastSampleBytes);
      const deltaSec = (now - lastSampleTime) / 1000;
      if (deltaSec >= 0.2) {
        const instSpeed = deltaBytes / deltaSec;
        emaSpeedBps = emaSpeedBps > 0 ? emaSpeedBps * 0.65 + instSpeed * 0.35 : instSpeed;
        lastSampleTime = now;
        lastSampleBytes = totalLoaded;
      }

      speedWindow.push({ t: now, bytes: totalLoaded });
      while (speedWindow.length > 2 && now - speedWindow[0].t > 3500) {
        speedWindow.shift();
      }
      const oldest = speedWindow[0];
      const windowSec = Math.max(0.15, (now - oldest.t) / 1000);
      const windowSpeed = Math.max(0, totalLoaded - oldest.bytes) / windowSec;
      const overallSpeed =
        Math.max(0, totalLoaded - initialBytes) / Math.max(0.15, (now - startTime) / 1000);
      const speed =
        emaSpeedBps > 0 ? emaSpeedBps * 0.6 + windowSpeed * 0.4 : windowSpeed || overallSpeed;

      const remaining = Math.max(0, params.file.size - totalLoaded);
      const rawPct = Math.min(100, Math.round((totalLoaded / params.file.size) * 100));
      // Map client->server transfer into 0%–60%, leaving 60%–100% for live remote storage upload
      const pct = Math.min(60, Math.round((totalLoaded / params.file.size) * 60));
      params.onProgress(
        pct,
        speed,
        speed > 0 ? Math.ceil(remaining / speed) : null,
        `Chunk ${confirmedChunks}/${totalChunks} (${rawPct}%)`,
      );
    };

    if (alreadyUploaded.size > 0) emitChunkProgress(true);

    let finalizeJobId: string | null = null;
    let completedResult: { file: FileItem; duplicate: { id: string; name: string } | null } | null = null;
    let firstError: Error | null = null;

    const uploadChunkWithRetry = async (i: number) => {
      const start = i * CHUNK_SIZE;
      const end = Math.min(params.file.size, start + CHUNK_SIZE);
      const slice = params.file.slice(start, end);
      const chunkBytes = end - start;

      if (i === totalChunks - 1) {
        await Promise.race([thumbUploadPromise, new Promise((r) => setTimeout(r, 1200))]);
      }

      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (aborted || firstError) throw new Error(aborted ? 'Upload cancelled' : firstError!.message);
        const chunkStart = Date.now();

        try {
          const { status, data } = await uploadRawChunkXhr({
            url: `/api/v1/files/upload/${encodeURIComponent(sessionId)}/raw/${i}`,
            body: slice,
            contentType: 'application/octet-stream',
            token,
            onBytes: (loaded) => {
              chunkLoaded[i] = Math.min(chunkBytes, loaded);
              emitChunkProgress();
            },
            registerXhr: (x) => activeXhrs.add(x),
            unregisterXhr: (x) => activeXhrs.delete(x),
          });

          if (status === 401 && attempt < 3) {
            token = await getAuthToken();
            continue;
          }
          if (status >= 200 && status < 300) {
            const elapsedSec = Math.max(0.05, (Date.now() - chunkStart) / 1000);
            const chunkSpeedBps = chunkBytes / elapsedSec;
            // AIMD adaptation based on REAL confirmed server arrival speed!
            if (chunkSpeedBps > 800 * 1024 && targetLanes < MAX_LANES) {
              targetLanes += 1;
            } else if (chunkSpeedBps < 180 * 1024 && targetLanes > 2) {
              targetLanes -= 1;
            }

            chunkLoaded[i] = chunkBytes;
            confirmedChunks = Math.min(totalChunks, confirmedChunks + 1);
            emitChunkProgress(true);
            if (data.finalizing && data.jobId) {
              finalizeJobId = data.jobId;
            } else if (data.completed && data.file) {
              completedResult = { file: data.file, duplicate: data.duplicate ?? null };
            }
            return;
          }
          if (attempt < 3 && (status === 408 || status === 429 || status >= 500)) {
            targetLanes = Math.max(2, targetLanes - 1);
            chunkLoaded[i] = 0;
            await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
            continue;
          }
          throw new Error(data.error || `Chunk upload failed (HTTP ${status})`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (aborted || msg === 'Upload cancelled') throw new Error('Upload cancelled');
          targetLanes = Math.max(2, targetLanes - 1);
          if (attempt < 3) {
            chunkLoaded[i] = 0;
            await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
            continue;
          }
          throw new Error(friendlyNetworkError(err));
        }
      }
    };

    await new Promise<void>((resolve) => {
      const pump = () => {
        if (aborted || firstError || finalizeJobId || completedResult) {
          if (activeWorkers === 0) resolve();
          return;
        }
        while (activeWorkers < targetLanes && pendingIndices.length > 0) {
          const idx = pendingIndices.shift()!;
          activeWorkers += 1;
          uploadChunkWithRetry(idx)
            .catch((err) => {
              if (!firstError) {
                firstError = err instanceof Error ? err : new Error(String(err));
                for (const x of activeXhrs) {
                  try {
                    x.abort();
                  } catch {
                    // ignore
                  }
                }
              }
            })
            .finally(() => {
              activeWorkers -= 1;
              if (pendingIndices.length === 0 && activeWorkers === 0) {
                resolve();
              } else {
                pump();
              }
            });
        }
        if (pendingIndices.length === 0 && activeWorkers === 0) {
          resolve();
        }
      };
      pump();
    });

    if (aborted) throw new Error('Upload cancelled');
    if (firstError) throw firstError;
    if (completedResult) {
      clearResumeSession(resumeKey);
      return completedResult;
    }

    // Guaranteed idempotent recovery: if no chunk response carried jobId (e.g. dropped proxy response),
    // ask the server to finalize or return the active jobId, re-uploading any missing chunk automatically.
    for (let recoverAttempt = 0; recoverAttempt < 3 && !finalizeJobId && !completedResult; recoverAttempt += 1) {
      if (aborted) throw new Error('Upload cancelled');
      try {
        const completeRes = await authFetch(
          `/api/v1/files/upload/${encodeURIComponent(sessionId)}/complete`,
          { method: 'POST' },
        );
        if (completeRes.ok) {
          const cData = (await completeRes.json()) as {
            finalizing?: boolean;
            jobId?: string | null;
            missingChunks?: number[];
          };
          if (cData.finalizing && cData.jobId) {
            finalizeJobId = cData.jobId;
            break;
          }
          if (Array.isArray(cData.missingChunks) && cData.missingChunks.length > 0) {
            await Promise.all(cData.missingChunks.map((idx) => uploadChunkWithRetry(idx)));
            if (finalizeJobId || completedResult) break;
            continue;
          }
        }
      } catch {
        // retry recovery below
      }
      await new Promise((r) => setTimeout(r, 400 * (recoverAttempt + 1)));
    }

    if (aborted) throw new Error('Upload cancelled');
    if (completedResult) {
      clearResumeSession(resumeKey);
      return completedResult;
    }

    if (finalizeJobId) {
      params.onProgress(60, 0, null, 'Finalizing on server…');
      const finalRes = await pollUploadJob({
        jobId: finalizeJobId,
        onProgress: params.onProgress,
        isAborted: () => aborted,
      });
      clearResumeSession(resumeKey);
      return finalRes;
    }

    throw new Error('Could not confirm upload finalization. Please check Gallery before retrying.');
  }

  // Fast direct single-request upload for files <= 4 MB
  const thumbnail = await thumbPromise;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.timeout = 120_000;
    params.registerAbort?.(() => xhr.abort());
    const startTime = Date.now();

    xhr.upload.onprogress = (ev) => {
      if (!ev.lengthComputable) return;
      const pct = Math.round((ev.loaded / ev.total) * 95);
      const elapsedSec = Math.max(0.08, (Date.now() - startTime) / 1000);
      const speed = ev.loaded / elapsedSec;
      const remaining = ev.total - ev.loaded;
      params.onProgress(
        pct,
        speed,
        speed > 0 ? Math.ceil(remaining / speed) : null,
        ev.loaded >= ev.total ? 'Saving to vault…' : 'Uploading…',
      );
    };

    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(data as { file: FileItem; duplicate: { id: string; name: string } | null });
        } else {
          reject(new Error(data.error || `Upload failed (${xhr.status})`));
        }
      } catch {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error('Connection interrupted during upload. Please retry.'));
    xhr.ontimeout = () => reject(new Error('Upload timed out. Please retry.'));
    xhr.onabort = () => reject(new Error('Upload cancelled'));

    const form = new FormData();
    form.append('file', params.file, params.file.name);
    if (thumbnail) {
      form.append('thumbnail', thumbnail, 'thumb.webp');
    }
    form.append('providerId', params.providerId);
    if (params.albumId) form.append('albumId', params.albumId);

    xhr.open('POST', '/api/v1/files/upload');
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.send(form);
  });
}

export async function inspectUniversalMetadata(file: File) {
  const token = await getAuthToken();
  const form = new FormData();
  form.append('file', file, file.name);
  const res = await fetch('/api/v1/metadata/extract', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  return readJson<{
    name: string;
    sizeBytes: number;
    checksumSha256: string;
    category: string;
    detectedMime: string;
    detectedSignature: string;
    signatureVerified: boolean;
    hasExtractedIcon: boolean;
    extractedIconMime: string | null;
    metadata: FileItem['metadata'];
  }>(res);
}

export async function listAlbums() {
  const res = await authFetch('/api/v1/albums');
  return readJson<{ albums: AlbumItem[] }>(res);
}

export async function createAlbum(body: { name: string; description?: string; isFolder?: boolean }) {
  const res = await authFetch('/api/v1/albums', { method: 'POST', body: JSON.stringify(body) });
  return readJson<{ album: AlbumItem }>(res);
}

export async function updateAlbum(id: string, body: { name?: string; description?: string }) {
  const res = await authFetch(`/api/v1/albums/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return readJson<{ album: AlbumItem }>(res);
}

export async function deleteAlbum(id: string) {
  const res = await authFetch(`/api/v1/albums/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return readJson<{ ok: boolean }>(res);
}

export async function listLinks() {
  const res = await authFetch('/api/v1/links');
  return readJson<{ links: LinkItem[] }>(res);
}

export async function createLink(body: {
  fileId: string;
  slug?: string;
  mode?: LinkMode;
  password?: string;
  expiresInHours?: number;
  maxDownloads?: number;
}) {
  const res = await authFetch('/api/v1/links', { method: 'POST', body: JSON.stringify(body) });
  return readJson<{ link: LinkItem }>(res);
}

export async function updateLink(
  id: string,
  body: { revoked?: boolean; regenerate?: boolean; slug?: string },
) {
  const res = await authFetch(`/api/v1/links/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return readJson<{ link: LinkItem }>(res);
}

export async function deleteLink(id: string) {
  const res = await authFetch(`/api/v1/links/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return readJson<{ ok: boolean }>(res);
}

export async function getStorageProviders() {
  const res = await authFetch('/api/v1/storage/providers');
  return readJson<{
    providers: ProviderStatus[];
    accounts: ProviderAccount[];
    env: { githubOAuthConfigured: boolean; telegramMtprotoCredsConfigured: boolean };
  }>(res);
}

export async function connectStorageProvider(body: {
  providerId: 'github_pat' | 'telegram_bot';
  secret: string;
  label?: string;
  config?: Record<string, string | number | boolean | null>;
}) {
  const res = await authFetch('/api/v1/storage/connect', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return readJson<{ account: ProviderAccount }>(res);
}

export async function updateStorageAccount(
  id: string,
  body: { label?: string; config?: Record<string, string | number | boolean | null> },
) {
  const res = await authFetch(`/api/v1/storage/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return readJson<{ account: ProviderAccount }>(res);
}

export async function disconnectStorageAccount(id: string) {
  const res = await authFetch(`/api/v1/storage/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return readJson<{ ok: boolean }>(res);
}

export async function fetchGitHubRepos(mode: 'oauth' | 'pat' = 'pat') {
  const res = await authFetch(`/api/v1/storage/github/repos?mode=${mode}`);
  return readJson<{
    repos: Array<{
      id: number;
      fullName: string;
      name: string;
      private: boolean;
      defaultBranch: string;
      sizeKb: number;
      updatedAt: string;
    }>;
    rateLimit: { remaining?: number; limit?: number; resetAt?: string } | null;
  }>(res);
}

export async function testTelegramBot(token?: string) {
  const res = await authFetch('/api/v1/storage/telegram-bot/test', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  return readJson<{ ok: boolean; bot: { id: number; username?: string; first_name?: string } }>(res);
}

export async function sendTelegramNotification(chatId?: string, message?: string) {
  const res = await authFetch('/api/v1/storage/telegram-bot/notify', {
    method: 'POST',
    body: JSON.stringify({ chatId, message }),
  });
  return readJson<{ ok: boolean; messageId?: number }>(res);
}

export async function sendMtprotoCode(body: {
  phoneNumber: string;
  apiId?: string;
  apiHash?: string;
}) {
  const res = await authFetch('/api/v1/storage/telegram-mtproto/send-code', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return readJson<{ sent: boolean; isCodeViaApp: boolean; phoneNumber: string }>(res);
}

export async function verifyMtprotoCode(code: string) {
  const res = await authFetch('/api/v1/storage/telegram-mtproto/verify-code', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
  return readJson<{
    status: 'needs_password' | 'connected';
    account?: ProviderAccount;
    user?: { id: string; username?: string; firstName?: string };
  }>(res);
}

export async function verifyMtprotoPassword(password: string) {
  const res = await authFetch('/api/v1/storage/telegram-mtproto/verify-password', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  return readJson<{
    status: 'connected';
    account: ProviderAccount;
    user: { id: string; username?: string; firstName?: string };
  }>(res);
}

export async function fetchGitHubOAuthUrl() {
  const res = await authFetch('/api/auth/url');
  return readJson<{ url: string }>(res);
}

export async function listApiApps() {
  const res = await authFetch('/api/v1/apps');
  return readJson<{ apps: ApiClientItem[] }>(res);
}

export async function registerApiApp(body: {
  name: string;
  platform: ApiClientItem['platform'];
  description?: string;
}) {
  const res = await authFetch('/api/v1/apps', { method: 'POST', body: JSON.stringify(body) });
  return readJson<{ app: ApiClientItem }>(res);
}

export async function deleteApiApp(id: string) {
  const res = await authFetch(`/api/v1/apps/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return readJson<{ ok: boolean }>(res);
}

export async function createApiToken(
  appId: string,
  body: { label: string; scopes: string[]; expiresInDays?: number },
) {
  const res = await authFetch(`/api/v1/apps/${encodeURIComponent(appId)}/tokens`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return readJson<{ token: ApiTokenItem; plainToken: string }>(res);
}

export async function revokeApiToken(tokenId: string) {
  const res = await authFetch(`/api/v1/tokens/${encodeURIComponent(tokenId)}`, { method: 'DELETE' });
  return readJson<{ ok: boolean }>(res);
}

export async function getSettings() {
  const res = await authFetch('/api/v1/settings');
  return readJson<{ settings: UserSettings }>(res);
}

export async function updateSettings(body: Partial<UserSettings>) {
  const res = await authFetch('/api/v1/settings', {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return readJson<{ settings: UserSettings }>(res);
}

export async function listAuditLogs() {
  const res = await authFetch('/api/v1/audit-logs');
  return readJson<{ logs: AuditLogItem[] }>(res);
}
