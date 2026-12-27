import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { Keypair, StrKey, hash } from '@stellar/stellar-sdk';
import { sessionApprovalMessage } from '@hex-and-dagger/game-core';

export const MAX_CLOCK_SKEW_MS = 120_000;
const MAX_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
/** One lord may play from a few browsers at once. The oldest is dropped first. */
const MAX_SESSIONS_PER_LORD = 5;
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
const delegatedSessions = new Map<string, SessionDelegation[]>();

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
  for (const [addr, sessions] of delegatedSessions) {
    const live = sessions.filter((session) => session.expiresAt > now);
    if (live.length === 0) delegatedSessions.delete(addr);
    else if (live.length !== sessions.length) delegatedSessions.set(addr, live);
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
  const others = (delegatedSessions.get(address) ?? []).filter((s) => s.sessionPublicKey !== sessionPublicKey);
  delegatedSessions.set(address, [...others, { sessionPublicKey, expiresAt: cappedExpiresAt }].slice(-MAX_SESSIONS_PER_LORD));
  return { address, sessionPublicKey, expiresAt: cappedExpiresAt };
}

function getActiveSessionKeys(address: string): string[] {
  const now = Date.now();
  return (delegatedSessions.get(address) ?? [])
    .filter((session) => session.expiresAt > now)
    .map((session) => session.sessionPublicKey);
}

/** SEP-53: wallets sign the SHA-256 of a fixed prefix plus the message, never the raw text. */
function walletMessageHash(message: string): Buffer {
  return hash(Buffer.from(`Stellar Signed Message:\n${message}`, 'utf8'));
}

/**
 * True when the wallet at `address` approved this browser key until `expiresAt`. The approval can be sent
 * again after a node restart: it only helps whoever holds the browser key it names.
 */
export function verifySessionApproval(params: {
  address: string;
  sessionPublicKey: string;
  expiresAt: number;
  walletSignature: string;
}): boolean {
  const { address, sessionPublicKey, expiresAt, walletSignature } = params;
  const signature = decodeSignature(walletSignature);
  if (!signature || !isValidStellarAddress(address) || !isValidStellarAddress(sessionPublicKey)) return false;
  if (!Number.isSafeInteger(expiresAt) || Math.abs(expiresAt) > 8.64e15) return false;
  return Keypair.fromPublicKey(address).verify(
    walletMessageHash(sessionApprovalMessage({ address, sessionPublicKey, expiresAt })),
    signature,
  );
}

const VIEW_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
// New on every start: clients simply ask for another token when theirs stops working.
const viewTokenSecret = randomBytes(32);

function signViewToken(address: string, expiresAt: number): Buffer {
  return createHmac('sha256', viewTokenSecret).update(`view:${address}:${expiresAt}`).digest();
}

/** Proof that the holder signed in as `address`. It only unlocks reading that lord's map, never acting. */
export function issueViewToken(address: string, now = Date.now()): { address: string; token: string; expiresAt: number } {
  const expiresAt = now + VIEW_TOKEN_TTL_MS;
  return { address, token: `${address}.${expiresAt}.${signViewToken(address, expiresAt).toString('base64url')}`, expiresAt };
}

/** The address a view token belongs to, or null when it is forged, expired or from before a restart. */
export function verifyViewToken(token: unknown, now = Date.now()): string | null {
  if (typeof token !== 'string') return null;
  const [address, expiry, mac, ...rest] = token.trim().split('.');
  const expiresAt = Number(expiry);
  if (rest.length > 0 || !mac || !isValidStellarAddress(address) || !(expiresAt > now)) return null;
  const given = Buffer.from(mac, 'base64url');
  const expected = signViewToken(address, expiresAt);
  return given.length === expected.length && timingSafeEqual(given, expected) ? address : null;
}

const MIN_OBSERVER_KEY_LENGTH = 16;

/** Test suites and operators may read the whole map with HEX_OBSERVER_KEY. Without that variable nobody can. */
export function isObserverKey(key: unknown): boolean {
  const configured = process.env.HEX_OBSERVER_KEY ?? '';
  if (typeof key !== 'string' || configured.length < MIN_OBSERVER_KEY_LENGTH) return false;
  const digest = (value: string) => createHmac('sha256', viewTokenSecret).update(value).digest();
  return timingSafeEqual(digest(key), digest(configured));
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
      const candidates = sessionKey ? [sessionKey] : getActiveSessionKeys(address);
      const match = candidates.find(
        (key) => isValidStellarAddress(key) && Keypair.fromPublicKey(key).verify(payload, sigBuf),
      );
      if (match) {
        signerAddress = match;
        delegated = true;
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

