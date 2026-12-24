import type { Request, Response, NextFunction } from 'express';
import { Keypair, StrKey } from '@stellar/stellar-sdk';

export const MAX_CLOCK_SKEW_MS = 120_000;
const MAX_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_NONCE_CACHE = 50_000;

export const EXEMPT_ACTION_ROUTES = new Set<string>([
  'testnet-balance',
  'verify-proof-rpc',
  'verify-on-testnet',
  'arena-demo',
  'spawn-rift',
  'register-session',
]);

interface SessionDelegation {
  sessionPublicKey: string;
  expiresAt: number;
}

const seenSignatures = new Map<string, number>();
const delegatedSessions = new Map<string, SessionDelegation>();

export function isValidStellarAddress(address: unknown): address is string {
  return typeof address === 'string' && StrKey.isValidEd25519PublicKey(address);
}

/**
 * Strips ASCII control characters, Unicode bidirectional override characters,
 * and angle brackets (`<`, `>`), collapses whitespace, and caps length.
 */
export function sanitizeDisplayText(raw: unknown, maxLen: number, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/\s+/g, ' ')
    .replace(/[\x00-\x1F\x7F]/g, '')
    .replace(/[\u202A-\u202E\u2066-\u2069\u200E-\u200F]/g, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  const limit = Math.max(0, Math.floor(maxLen));
  const sliced = cleaned.slice(0, limit).trim();
  return sliced || fallback;
}

function pruneCaches(now = Date.now()): void {
  // Entries are inserted monotonically by `now`, so stop at the first fresh entry.
  for (const [key, recordedAt] of seenSignatures) {
    if (now - recordedAt > MAX_CLOCK_SKEW_MS) {
      seenSignatures.delete(key);
    } else {
      break;
    }
  }
  while (seenSignatures.size > MAX_NONCE_CACHE) {
    const oldestKey = seenSignatures.keys().next().value;
    if (oldestKey === undefined) break;
    seenSignatures.delete(oldestKey);
  }
  for (const [addr, session] of delegatedSessions) {
    if (session.expiresAt <= now) {
      delegatedSessions.delete(addr);
    }
  }
}

function recordNonce(replayKey: string, now: number): void {
  while (seenSignatures.size >= MAX_NONCE_CACHE) {
    const oldestKey = seenSignatures.keys().next().value;
    if (oldestKey === undefined) break;
    seenSignatures.delete(oldestKey);
  }
  seenSignatures.set(replayKey, now);
}

export function registerSessionKey(params: {
  address: string;
  sessionPublicKey: string;
  expiresAt: number;
}): { address: string; sessionPublicKey: string; expiresAt: number } {
  const { address, sessionPublicKey, expiresAt } = params;
  if (!isValidStellarAddress(address)) {
    throw new Error('Invalid Stellar address for session delegation');
  }
  if (!isValidStellarAddress(sessionPublicKey)) {
    throw new Error('Invalid sessionPublicKey (expected G... Ed25519 public key)');
  }
  const now = Date.now();
  const expNum = Number(expiresAt);
  if (!Number.isFinite(expNum) || expNum <= now) {
    throw new Error('expiresAt must be a future Unix timestamp in milliseconds');
  }
  const cappedExpiresAt = Math.min(Math.trunc(expNum), now + MAX_SESSION_TTL_MS);
  pruneCaches(now);
  delegatedSessions.set(address, { sessionPublicKey, expiresAt: cappedExpiresAt });
  return { address, sessionPublicKey, expiresAt: cappedExpiresAt };
}

export function getActiveSessionKey(address: string): string | undefined {
  const session = delegatedSessions.get(address);
  if (!session) return undefined;
  if (session.expiresAt <= Date.now()) {
    delegatedSessions.delete(address);
    return undefined;
  }
  return session.sessionPublicKey;
}

function decodeSignature(signature: string): Buffer | null {
  const trimmed = signature.trim();
  if (!trimmed) return null;
  const buf = /^[0-9a-fA-F]{128}$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');
  return buf.length === 64 ? buf : null;
}

export interface VerifySignedActionParams {
  address: unknown;
  timestamp: unknown;
  signature: unknown;
  body: unknown;
  sessionKey?: string;
  allowDelegation?: boolean;
  requireAddressMatch?: boolean;
}

export type VerifySignedActionResult =
  | {
      ok: true;
      address: string;
      signerAddress: string;
      delegated: boolean;
    }
  | {
      ok: false;
      status: 401 | 403;
      error: string;
    };

/**
 * Verifies an Ed25519 Stellar signed action over `${timestamp}:${JSON.stringify(body ?? {})}`.
 * Supports optional session key delegation and enforces a ±120s timestamp skew window
 * with a FIFO-bounded replay protection cache.
 */
export function verifySignedAction(params: VerifySignedActionParams): VerifySignedActionResult {
  const now = Date.now();
  pruneCaches(now);

  const { address, timestamp, signature, body, sessionKey } = params;
  const allowDelegation = params.allowDelegation ?? true;
  const requireAddressMatch = params.requireAddressMatch ?? true;

  if (!isValidStellarAddress(address)) {
    return {
      ok: false,
      status: 401,
      error: 'Invalid or missing Stellar Ed25519 address (x-stellar-address)',
    };
  }

  if (timestamp === undefined || timestamp === null || String(timestamp).trim() === '') {
    return {
      ok: false,
      status: 401,
      error: 'Missing x-stellar-timestamp header for signed request',
    };
  }

  const tsStr = String(timestamp).trim();
  const tsNum = Number(tsStr);
  if (!Number.isFinite(tsNum) || Math.abs(now - tsNum) > MAX_CLOCK_SKEW_MS) {
    return {
      ok: false,
      status: 401,
      error: 'Expired or invalid x-stellar-timestamp',
    };
  }

  if (typeof signature !== 'string' || !signature.trim()) {
    return {
      ok: false,
      status: 401,
      error: 'Missing x-stellar-signature header for signed request',
    };
  }

  const sigStr = signature.trim();
  const sigBuf = decodeSignature(sigStr);
  if (!sigBuf) {
    return {
      ok: false,
      status: 401,
      error: 'Invalid Stellar Ed25519 signature format',
    };
  }

  if (requireAddressMatch && body && typeof body === 'object' && !Array.isArray(body)) {
    const rec = body as Record<string, unknown>;
    if (rec.address !== undefined && rec.address !== null && String(rec.address).trim() !== '') {
      if (String(rec.address).trim() !== address) {
        return {
          ok: false,
          status: 403,
          error: 'Address mismatch: body.address does not match authenticated address',
        };
      }
    }
    if (rec.recipient !== undefined && rec.recipient !== null && String(rec.recipient).trim() !== '') {
      if (String(rec.recipient).trim() !== address) {
        return {
          ok: false,
          status: 403,
          error: 'Address mismatch: body.recipient does not match authenticated address',
        };
      }
    }
  }

  const payload = Buffer.from(`${tsStr}:${JSON.stringify(body ?? {})}`, 'utf8');

  let signerAddress: string | null = null;
  let delegated = false;

  try {
    if (Keypair.fromPublicKey(address).verify(payload, sigBuf)) {
      signerAddress = address;
    } else if (allowDelegation) {
      const candidateSession = sessionKey ?? getActiveSessionKey(address);
      if (candidateSession && isValidStellarAddress(candidateSession)) {
        if (Keypair.fromPublicKey(candidateSession).verify(payload, sigBuf)) {
          signerAddress = candidateSession;
          delegated = true;
        }
      }
    }
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: `Stellar signature verification failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!signerAddress) {
    return {
      ok: false,
      status: 401,
      error: 'Invalid Stellar Ed25519 signature',
    };
  }

  const replayKey = `${signerAddress}:${tsStr}:${sigStr}`;
  if (seenSignatures.has(replayKey)) {
    return {
      ok: false,
      status: 401,
      error: 'Replay detected',
    };
  }
  recordNonce(replayKey, now);

  return { ok: true, address, signerAddress, delegated };
}

/**
 * Strict Express middleware enforcing Ed25519 request signatures on all
 * Lord-mutating `/api/action/*` routes (unless `ALLOW_UNSIGNED_DEV === '1'`).
 */
export function requireStellarAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const actionName = req.path.replace(/^\/+/, '').split('/')[0] ?? '';
  if (EXEMPT_ACTION_ROUTES.has(actionName)) {
    next();
    return;
  }

  const signatureHeader = req.header('x-stellar-signature');
  if (!signatureHeader && process.env.ALLOW_UNSIGNED_DEV === '1') {
    next();
    return;
  }

  const addressHeader = req.header('x-stellar-address');
  const timestampHeader = req.header('x-stellar-timestamp');

  const result = verifySignedAction({
    address: addressHeader,
    timestamp: timestampHeader,
    signature: signatureHeader,
    body: req.body ?? {},
  });

  if (!result.ok) {
    res.status(result.status).json({
      ok: false,
      error: result.error,
    });
    return;
  }

  (req as Request & { stellarAuth?: VerifySignedActionResult }).stellarAuth = result;
  next();
}

