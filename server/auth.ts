import type { Request, Response, NextFunction } from 'express';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../firebase-applet-config.json';
import { sha256Hex } from './crypto.ts';
import { getStore, saveStore } from './store.ts';

const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId: firebaseConfig.projectId,
    });

// Only verifyIdToken(token) is used — requires zero IAM and works on Starter Tier.
const adminAuth = getAuth(adminApp);

export interface AuthenticatedRequest extends Request {
  auth?: {
    uid: string;
    email: string;
    name: string;
    mode: 'firebase' | 'api_token';
    tokenId?: string;
    scopes: string[];
  };
}

function getOwnerEmailAllowlist(): string[] | null {
  const raw = process.env['FILEFORGE_OWNER_EMAILS'];
  if (!raw || !raw.trim()) return null;
  const list = raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return list.length > 0 ? list : null;
}

export async function requireApiAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;
  let token = '';

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim();
  } else if (typeof req.query['token'] === 'string' && req.method === 'GET') {
    // Allow short-lived query token for <img> thumbnail / <video> / <audio> preview URLs only
    token = req.query['token'].trim();
  }

  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  // 1. Check external native app API tokens (ff_...)
  if (token.startsWith('ff_')) {
    const tokenHash = sha256Hex(token);
    const store = getStore();
    const record = store.apiTokens.find((t) => t.tokenHash === tokenHash);
    if (!record || record.revoked) {
      res.status(401).json({ error: 'Invalid or revoked API token' });
      return;
    }
    if (record.expiresAt && new Date(record.expiresAt).getTime() <= Date.now()) {
      res.status(401).json({ error: 'API token expired' });
      return;
    }
    record.lastUsedAt = new Date().toISOString();
    saveStore();
    req.auth = {
      uid: record.ownerId,
      email: 'api-client',
      name: record.label,
      mode: 'api_token',
      tokenId: record.id,
      scopes: record.scopes,
    };
    next();
    return;
  }

  // 2. Verify Firebase ID token via public Google certs (zero IAM needed)
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const email = (decoded.email ?? '').toLowerCase();
    if (!decoded.email_verified) {
      res.status(403).json({ error: 'Verified email required' });
      return;
    }
    const allowlist = getOwnerEmailAllowlist();
    if (allowlist && !allowlist.includes(email)) {
      res.status(403).json({ error: 'This private FileForge instance is restricted to the owner account' });
      return;
    }
    req.auth = {
      uid: decoded.uid,
      email,
      name: decoded.name || email || 'Owner',
      mode: 'firebase',
      scopes: ['*'],
    };
    next();
  } catch (err) {
    console.error('[FileForge Auth] ID token verification failed:', err instanceof Error ? err.message : err);
    res.status(401).json({ error: 'Invalid or expired session token' });
  }
}

export function hasScope(req: AuthenticatedRequest, required: string): boolean {
  const scopes = req.auth?.scopes ?? [];
  return scopes.includes('*') || scopes.includes(required);
}
