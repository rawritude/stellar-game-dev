import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';
import {
  PACE_RULES,
  type BeaconKind,
  type CartographerChart,
  type RealmSummary,
  type SeasonPace,
} from '@hex-and-dagger/game-core';
import {
  buildLandDeedMetadata,
  buildRelicMetadata,
  computeLandDeedTokenId,
  createDeterministicFallbackPulse,
  encodeDrandPulseForSoroban,
  encodeVerifyingKeyForSoroban,
  toDataUri,
  type SnarkjsProof,
  type SnarkjsVerifyingKey,
} from '@hex-and-dagger/stellar-bridge';
import { startLiveAgentArenaDemo } from './arenaDemo.js';
import {
  EXEMPT_ACTION_ROUTES,
  isObserverKey,
  issueViewToken,
  isValidStellarAddress,
  registerSessionKey,
  verifySessionApproval,
  requireStellarAuth,
  sanitizeDisplayText,
  verifySignedAction,
  verifyViewToken,
  type VerifySignedActionResult,
} from './auth.js';
import { loadDeployedContracts } from './deployments.js';
import { getDrandStats } from './drand.js';
import {
  ActionError,
  SHARD_SOFT_CAP as DEFAULT_SHARD_SOFT_CAP,
  WorldEngine,
  type LadderEntry,
  type WorldEngineOptions,
} from './engine.js';
import {
  DEFAULT_DATA_DIR,
  PersistenceManager,
  getRealmsIndexPath,
  getShardsDir,
  loadShardedRealmsState,
  saveRealmsIndexAsync,
  saveRealmsIndexAtomic,
  saveShardStateAsync,
  saveShardStateAtomic,
  type PersistedRealmState,
} from './persistence.js';
import {
  createRateLimiter,
  createSlidingWindowTracker,
  getClientIp,
  getVerifiedAddressOrIpKey,
} from './rateLimit.js';
import {
  buildTestnetTx,
  fundTestnetAccount,
  getTestnetBalance,
  mintTestnetRelicNft,
  submitSignedTestnetXdr,
  type TestnetBuildTxParams,
} from './sorobanExec.js';
import { verifyProofOnSorobanTestnet } from './sorobanVerify.js';
import { loadVkey, type CircuitName } from './zk.js';

const PORT = Number(process.env.PORT) || 3001;
const MAX_REALMS = Math.max(2, Number(process.env.HEX_MAX_REALMS || 64));
const SHARD_SOFT_CAP = Math.max(2, Number(process.env.HEX_SHARD_SOFT_CAP || DEFAULT_SHARD_SOFT_CAP));
const ROMAN_NUMERALS = [
  'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII',
  'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI',
];

function parseCorsOrigin(raw: string | undefined): string | string[] {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed === '*') return '*';
  const origins = trimmed
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (origins.length === 0) return '*';
  return origins.length === 1 ? origins[0] : origins;
}

const CORS_ORIGIN = parseCorsOrigin(process.env.CORS_ORIGIN);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const spawnRealmLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 10,
  label: 'realm spawn',
});

const testnetTxLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 20,
  label: 'testnet transaction',
  keyGenerator: getVerifiedAddressOrIpKey,
});

const arenaDemoLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 3,
  label: 'arena demo',
});

const actionIpDdosLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 2000,
  label: 'action IP guard',
  keyGenerator: (req) => `ip:${getClientIp(req)}`,
});

const actionAddressLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 240,
  label: 'action',
  keyGenerator: getVerifiedAddressOrIpKey,
});

const TESTNET_RATE_LIMITED_ACTIONS = new Set([
  'testnet-fund',
  'testnet-build-tx',
  'testnet-submit-tx',
  'testnet-mint-relic',
]);

const MAX_WS_PER_IP = 40;
const MAX_WS_MSGS_PER_10S = 60;

const app = express();
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  next();
});
app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json({ limit: '64kb' }));
// One lord's view of the map must never be served to another from a cache
app.use(['/api/realm', '/api/events', '/api/lords', '/api/sep50'], (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err && typeof err === 'object') {
    const e = err as { type?: string; status?: number; statusCode?: number };
    if (e.type === 'entity.too.large' || e.status === 413 || e.statusCode === 413) {
      res.status(413).json({
        ok: false,
        error: 'Request payload too large (max 64kb)',
      });
      return;
    }
    if (
      e.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError && (e.status === 400 || e.statusCode === 400))
    ) {
      res.status(400).json({
        ok: false,
        error: 'Malformed JSON request body',
      });
      return;
    }
  }
  next(err);
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
const wsConnectionsByIp = new Map<string, number>();

// ============================================================================
// Multi-Shard Realm Manager (Elastic Auto-Sharding)
// ============================================================================

const realms = new Map<number, WorldEngine>();
const clientRealms = new Map<WebSocket, number>();
const clientViewers = new Map<WebSocket, string | null>();
const clientSparse = new Map<WebSocket, boolean>();
const broadcastTimers = new Map<number, ReturnType<typeof setTimeout>>();
const lastBroadcastAt = new Map<number, number>();
let lastRealmsFingerprint = '';
let nextRealmId = 1;
let spawningOpenShard: Promise<WorldEngine | null> | null = null;

function parseRealmId(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new ActionError(`Invalid realmId: ${String(raw)}`, 400);
  }
  return n;
}

function getRealmEngine(realmId: number): WorldEngine {
  const target = realms.get(realmId);
  if (!target) {
    throw new ActionError(`Realm #${realmId} not found`, 404);
  }
  return target;
}

function getRealmSummaries(): Array<RealmSummary & { softCap: number; isCrowded: boolean }> {
  return Array.from(realms.values())
    .sort((a, b) => a.realmId - b.realmId)
    .map((r) => {
      const s = r.getSummary();
      return {
        ...s,
        softCap: SHARD_SOFT_CAP,
        isCrowded: s.lordCount >= SHARD_SOFT_CAP,
      };
    });
}

function getRecommendedRealmId(): number {
  const sorted = Array.from(realms.values()).sort((a, b) => a.realmId - b.realmId);
  const open = sorted.filter((r) => !r.hasCrownWinner());
  // Newcomers learn the game in minutes on a Blitz shard; a two-week season is a choice.
  const blitz = open.filter((r) => r.rules.id === 'blitz');
  const uncrowned = blitz.length > 0 ? blitz : open;
  if (uncrowned.length > 0) {
    const withCounts = uncrowned.map((r) => ({
      engine: r,
      lordCount: r.getSummary().lordCount,
    }));
    const underCap = withCounts.filter((entry) => entry.lordCount < SHARD_SOFT_CAP);
    const pool = underCap.length > 0 ? underCap : withCounts;
    pool.sort((a, b) => a.lordCount - b.lordCount || a.engine.realmId - b.engine.realmId);
    return pool[0].engine.realmId;
  }
  return sorted[0]?.realmId ?? 1;
}

async function ensureOpenShard(): Promise<WorldEngine | null> {
  const uncrowned = Array.from(realms.values()).filter((r) => !r.hasCrownWinner() && r.rules.id === 'blitz');
  const hasOpenUnderCap = uncrowned.some((r) => r.getSummary().lordCount < SHARD_SOFT_CAP);
  if (hasOpenUnderCap || realms.size >= MAX_REALMS) {
    return null;
  }
  if (spawningOpenShard) {
    return spawningOpenShard;
  }

  spawningOpenShard = (async () => {
    try {
      const id = nextRealmId++;
      const roman = ROMAN_NUMERALS[id - 1] ?? String(id);
      const engine = await createAndBootRealm({
        realmId: id,
        name: `Shard ${roman}: Frontier Mist`,
        gridSize: 16,
        speedMultiplier: 2,
        bondCost: 60,
        riftTierBias: 'balanced',
        stakesLabel: 'Blitz (60g Bond)',
        maxActiveRifts: 6,
      });
      console.log(
        `[HEX & DAGGER Node] Auto-spawned elastic shard "${engine.name}" (#${engine.realmId}) [softCap=${SHARD_SOFT_CAP}]`,
      );
      return engine;
    } catch (err) {
      console.error('[HEX & DAGGER Node] Elastic auto-shard spawn failed:', err);
      return null;
    } finally {
      spawningOpenShard = null;
    }
  })();

  return spawningOpenShard;
}

function computeRealmsFingerprint(summaries: RealmSummary[]): string {
  return summaries
    .map(
      (s) =>
        `${s.realmId}:${s.name}:${s.lordCount}:${s.ownedTileCount}:${s.activeRiftCount}:${s.stakesLabel}`,
    )
    .join('|');
}

function broadcastRealmsNow(force = false): void {
  if (wss.clients.size === 0) return;
  const summaries = getRealmSummaries();
  const fp = computeRealmsFingerprint(summaries);
  if (!force && fp === lastRealmsFingerprint) return;
  lastRealmsFingerprint = fp;

  const payload = JSON.stringify({
    type: 'realms',
    data: summaries,
    recommendedRealmId: getRecommendedRealmId(),
  });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

function broadcastSnapshotNow(realmId: number): void {
  const target = realms.get(realmId);
  if (!target || wss.clients.size === 0) return;

  // Skip work entirely if no open WebSocket client is subscribed to this shard
  let hasSubscriber = false;
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN && clientRealms.get(client) === realmId) {
      hasSubscriber = true;
      break;
    }
  }
  if (!hasSubscriber) return;

  // Warm cached base snapshot ONCE per tick/broadcast
  target.getSnapshot();

  const payloadCache = new Map<string, string>();
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN && clientRealms.get(client) === realmId) {
      const viewer = clientViewers.get(client) ?? null;
      const sparse = clientSparse.get(client) ?? false;
      const cacheKey = `${viewer ?? ''}:${sparse ? '1' : '0'}`;
      let payload = payloadCache.get(cacheKey);
      if (payload === undefined) {
        payload = JSON.stringify({
          type: 'snapshot',
          realmId,
          viewer,
          data: target.getSnapshotForViewer(viewer, sparse ? { sparse: true } : undefined),
        });
        payloadCache.set(cacheKey, payload);
      }
      client.send(payload);
    }
  }
  lastBroadcastAt.set(realmId, Date.now());
  broadcastRealmsNow(false);
}

function scheduleBroadcast(realmId: number): void {
  if (wss.clients.size === 0) return;
  const elapsed = Date.now() - (lastBroadcastAt.get(realmId) ?? 0);
  if (elapsed >= 120) {
    const existing = broadcastTimers.get(realmId);
    if (existing) {
      clearTimeout(existing);
      broadcastTimers.delete(realmId);
    }
    broadcastSnapshotNow(realmId);
    return;
  }
  if (!broadcastTimers.has(realmId)) {
    const handle = setTimeout(() => {
      broadcastTimers.delete(realmId);
      broadcastSnapshotNow(realmId);
    }, 120 - elapsed);
    broadcastTimers.set(realmId, handle);
  }
}

const persistence = new PersistenceManager();
const persistenceDataDir = DEFAULT_DATA_DIR;
const dirtyRealmIds = new Set<number>();
const inFlightRealmIds = new Set<number>();
let indexDirty = false;
let inFlightIndex = false;
let asyncSaveTimer: ReturnType<typeof setTimeout> | null = null;

function buildRealmsIndex() {
  return {
    version: 1 as const,
    savedAt: Date.now(),
    nextRealmId,
    realmIds: Array.from(realms.keys()).sort((a, b) => a - b),
  };
}

function markRealmDirty(realmId: number, markIndex = false): void {
  dirtyRealmIds.add(realmId);
  if (markIndex) {
    indexDirty = true;
  }
  scheduleAsyncSave();
}

async function flushDirtyShardsAsync(): Promise<void> {
  if (dirtyRealmIds.size === 0 && !indexDirty) return;

  const toSave = Array.from(dirtyRealmIds);
  const shouldSaveIndex = indexDirty;
  dirtyRealmIds.clear();
  indexDirty = false;

  const tasks: Promise<void>[] = [];

  for (const id of toSave) {
    const engine = realms.get(id);
    if (!engine) continue;
    inFlightRealmIds.add(id);
    const task = saveShardStateAsync(persistenceDataDir, id, engine.exportState())
      .catch((err) => {
        dirtyRealmIds.add(id);
        console.error(
          `[persistence] Async shard save failed for realm #${id}:`,
          err instanceof Error ? err.message : err,
        );
      })
      .finally(() => {
        inFlightRealmIds.delete(id);
      });
    tasks.push(task);
  }

  if (shouldSaveIndex) {
    inFlightIndex = true;
    const task = saveRealmsIndexAsync(persistenceDataDir, buildRealmsIndex())
      .catch((err) => {
        indexDirty = true;
        console.error(
          `[persistence] Async index save failed for ${getRealmsIndexPath(persistenceDataDir)}:`,
          err instanceof Error ? err.message : err,
        );
      })
      .finally(() => {
        inFlightIndex = false;
      });
    tasks.push(task);
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

function flushDirtyShardsSync(forceAll = false): number {
  if (asyncSaveTimer) {
    clearTimeout(asyncSaveTimer);
    asyncSaveTimer = null;
  }
  const toSave = new Set<number>(forceAll ? realms.keys() : [...dirtyRealmIds, ...inFlightRealmIds]);
  const shouldSaveIndex = forceAll || indexDirty || inFlightIndex;
  if (toSave.size === 0 && !shouldSaveIndex) return 0;

  dirtyRealmIds.clear();
  indexDirty = false;

  let written = 0;
  for (const id of toSave) {
    const engine = realms.get(id);
    if (!engine) continue;
    try {
      saveShardStateAtomic(persistenceDataDir, id, engine.exportState());
      written += 1;
    } catch (err) {
      dirtyRealmIds.add(id);
      console.error(
        `[persistence] Sync shutdown save failed for realm #${id}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  if (shouldSaveIndex) {
    try {
      saveRealmsIndexAtomic(persistenceDataDir, buildRealmsIndex());
    } catch (err) {
      indexDirty = true;
      console.error(
        `[persistence] Sync shutdown index save failed for ${getRealmsIndexPath(persistenceDataDir)}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return written;
}

function scheduleAsyncSave(): void {
  if (asyncSaveTimer) return;
  asyncSaveTimer = setTimeout(() => {
    asyncSaveTimer = null;
    void flushDirtyShardsAsync();
  }, persistence.debounceMs);
  asyncSaveTimer.unref?.();
}

function handleRealmStateChange(id: number): void {
  scheduleBroadcast(id);
  markRealmDirty(id, false);
}

function restoreRealmFromState(saved: PersistedRealmState): WorldEngine {
  const realmId = saved.realmId;
  if (realmId >= nextRealmId) {
    nextRealmId = realmId + 1;
  }
  const engine = new WorldEngine({
    realmId,
    name: saved.name,
    gridSize: saved.gridSize,
    speedMultiplier: saved.speedMultiplier,
    bondCost: saved.bondCost,
    riftTierBias: saved.riftTierBias,
    stakesLabel: saved.stakesLabel,
    maxActiveRifts: saved.maxActiveRifts,
    crownTargetEssence: saved.crownTargetEssence,
    pace: saved.pace,
    onStateChange: handleRealmStateChange,
  });
  engine.importState(saved);
  engine.start();
  realms.set(realmId, engine);
  return engine;
}

async function createAndBootRealm(opts: Omit<WorldEngineOptions, 'onStateChange'>): Promise<WorldEngine> {
  const realmId = opts.realmId ?? nextRealmId++;
  if (realmId >= nextRealmId) {
    nextRealmId = realmId + 1;
  }
  const engine = new WorldEngine({
    ...opts,
    realmId,
    onStateChange: handleRealmStateChange,
  });
  await engine.init();
  realms.set(realmId, engine);
  broadcastRealmsNow(true);
  markRealmDirty(realmId, true);
  return engine;
}

// ============================================================================
// Unified HTTP + WS Action Dispatcher
// ============================================================================

const ALLOWED_TESTNET_TX_ACTIONS = new Set<TestnetBuildTxParams['action']>([
  'verify_proof',
  'claim_stronghold',
  'commit_garrison',
  'launch_stealth_march',
  'upgrade_structure',
  'propose_treaty',
  'accept_treaty',
  'decline_treaty',
  'post_bounty',
  'cancel_bounty',
  'harvest_tile',
  'claim_rift_collapse',
  'submit_drand_pulse',
]);

interface ActionAuthMeta {
  address?: unknown;
  timestamp?: unknown;
  signature?: unknown;
}

const mintingRelics = new Set<string>();

type ActionHandler = (
  engine: WorldEngine,
  body: Record<string, any>,
  authMeta?: ActionAuthMeta,
  /** Address that signed the request, or that the connection proved. Never taken from the body alone. */
  viewer?: string | null,
) => Promise<unknown> | unknown;

const ACTION_HANDLERS: Record<string, ActionHandler> = {
  'view-token': (_engine, _body, _authMeta, viewer) => {
    if (!viewer) throw new ActionError('Sign this request to get a view token', 401);
    return { ok: true, ...issueViewToken(viewer) };
  },
  'register-session': (_engine, body, authMeta) => {
    const address = typeof body.address === 'string' ? body.address.trim() : '';
    const sessionPublicKey =
      typeof body.sessionPublicKey === 'string' ? body.sessionPublicKey.trim() : '';
    const expiresAt = Number(body.expiresAt);
    if (!address || !sessionPublicKey || !Number.isFinite(expiresAt)) {
      throw new ActionError('address, sessionPublicKey, and expiresAt are required', 400);
    }

    const headerSig =
      typeof authMeta?.signature === 'string' && authMeta.signature.trim()
        ? authMeta.signature.trim()
        : undefined;
    const bodySig =
      typeof body.signature === 'string' && body.signature.trim()
        ? body.signature.trim()
        : undefined;

    if (typeof body.walletSignature === 'string') {
      const { walletSignature } = body as { walletSignature: string };
      if (!verifySessionApproval({ address, sessionPublicKey, expiresAt, walletSignature })) {
        throw new ActionError('This wallet signed in a way the game cannot check. Try another wallet or Quick Play.', 401);
      }
    } else if (headerSig) {
      const verified = verifySignedAction({
        address: authMeta?.address ?? address,
        timestamp: authMeta?.timestamp,
        signature: headerSig,
        body,
        allowDelegation: false,
      });
      if (!verified.ok) {
        throw new ActionError(verified.error, verified.status);
      }
      if (verified.address !== address) {
        throw new ActionError('Address mismatch: cannot delegate session for another wallet', 403);
      }
    } else if (bodySig) {
      const { signature: _sig, timestamp: bodyTs, ...unsignedBody } = body;
      const verified = verifySignedAction({
        address,
        timestamp: bodyTs ?? authMeta?.timestamp,
        signature: bodySig,
        body: unsignedBody,
        allowDelegation: false,
      });
      if (!verified.ok) {
        throw new ActionError(verified.error, verified.status);
      }
    } else if (process.env.ALLOW_UNSIGNED_DEV !== '1') {
      throw new ActionError(
        'Session delegation requires a valid Ed25519 signature from the wallet address',
        401,
      );
    }

    try {
      const session = registerSessionKey({ address, sessionPublicKey, expiresAt });
      return { ok: true, session };
    } catch (err) {
      throw new ActionError(
        err instanceof Error ? err.message : 'Invalid session delegation parameters',
        400,
      );
    }
  },
  register: (engine, body) => {
    const addr = typeof body.address === 'string' ? body.address.trim() : '';
    const fallback = isValidStellarAddress(addr) ? `Lord-${addr.slice(0, 6)}` : 'Lord';
    const sanitizedCallsign =
      body.callsign !== undefined ? sanitizeDisplayText(body.callsign, 28, fallback) : undefined;
    return engine.register({
      ...(body as Parameters<WorldEngine['register']>[0]),
      ...(sanitizedCallsign !== undefined ? { callsign: sanitizedCallsign } : {}),
    });
  },
  'claim-stronghold': (engine, body) =>
    engine.claimStronghold(body as Parameters<WorldEngine['claimStronghold']>[0]),
  'upgrade-structure': (engine, body) =>
    engine.upgradeStructure(body as Parameters<WorldEngine['upgradeStructure']>[0]),
  'explore-tile': (engine, body) =>
    engine.exploreTile(body as Parameters<WorldEngine['exploreTile']>[0]),
  recruit: (engine, body) => engine.recruit(body as Parameters<WorldEngine['recruit']>[0]),
  harvest: (engine, body) => engine.harvest(body as Parameters<WorldEngine['harvest']>[0]),
  'harvest-all': (engine, body) =>
    engine.harvestAll(body as Parameters<WorldEngine['harvestAll']>[0]),
  'commit-garrison': (engine, body) =>
    engine.commitGarrison(body as Parameters<WorldEngine['commitGarrison']>[0]),
  'request-scout': (engine, body) =>
    engine.requestScout(body as Parameters<WorldEngine['requestScout']>[0]),
  'respond-scout': (engine, body) =>
    engine.respondScout(body as Parameters<WorldEngine['respondScout']>[0]),
  'launch-stealth-march': (engine, body) =>
    engine.launchStealthMarch(body as Parameters<WorldEngine['launchStealthMarch']>[0]),
  'reveal-march': (engine, body) =>
    engine.revealMarch(body as Parameters<WorldEngine['revealMarch']>[0]),
  'resolve-battle': (engine, body) =>
    engine.resolveBattle(body as Parameters<WorldEngine['resolveBattle']>[0]),
  'claim-rift-collapse': (engine, body) =>
    engine.claimRiftCollapse(body as Parameters<WorldEngine['claimRiftCollapse']>[0]),
  'delve-rift': (engine, body) =>
    engine.delveRift(body as Parameters<WorldEngine['delveRift']>[0]),
  'spawn-rift': (engine) => engine.spawnRiftNow(),
  'create-warband': (engine, body) => {
    const sanitizedName = sanitizeDisplayText(body.name, 32, '');
    if (!sanitizedName) {
      throw new ActionError('Warband name is required', 400);
    }
    return engine.createWarband({
      ...(body as Parameters<WorldEngine['createWarband']>[0]),
      name: sanitizedName,
    });
  },
  'join-warband': (engine, body) =>
    engine.joinWarband(body as Parameters<WorldEngine['joinWarband']>[0]),
  'sign-treaty': (engine, body) =>
    engine.signTreaty(body as Parameters<WorldEngine['signTreaty']>[0]),
  'accept-treaty': (engine, body) =>
    engine.acceptTreaty(body as Parameters<WorldEngine['acceptTreaty']>[0]),
  'decline-treaty': (engine, body) =>
    engine.declineTreaty(body as Parameters<WorldEngine['declineTreaty']>[0]),
  'post-bounty': (engine, body) =>
    engine.postBounty(body as Parameters<WorldEngine['postBounty']>[0]),
  'claim-bounty': (engine, body) =>
    engine.claimBounty(body as Parameters<WorldEngine['claimBounty']>[0]),
  'cancel-bounty': (engine, body) =>
    engine.cancelBounty(body as Parameters<WorldEngine['cancelBounty']>[0]),
  'place-beacon': (engine, body, authMeta) => {
    const addr =
      typeof authMeta?.address === 'string' && authMeta.address.trim()
        ? authMeta.address.trim()
        : typeof body.address === 'string'
          ? body.address.trim()
          : '';
    return engine.placeBeacon({
      address: addr,
      q: Number(body.q),
      r: Number(body.r),
      kind: body.kind as BeaconKind,
      note: typeof body.note === 'string' ? body.note : undefined,
      fogView: true,
    });
  },
  place_beacon: (engine, body, authMeta) =>
    ACTION_HANDLERS['place-beacon'](engine, body, authMeta),
  'broadcast-location': (engine, body, authMeta) => {
    const addr =
      typeof authMeta?.address === 'string' && authMeta.address.trim()
        ? authMeta.address.trim()
        : typeof body.address === 'string'
          ? body.address.trim()
          : '';
    return engine.broadcastLocation({
      address: addr,
      q: Number(body.q),
      r: Number(body.r),
      fogView: true,
    });
  },
  broadcast_location: (engine, body, authMeta) =>
    ACTION_HANDLERS['broadcast-location'](engine, body, authMeta),
  'export-map-chart': (engine, body, authMeta) => {
    const addr =
      typeof authMeta?.address === 'string' && authMeta.address.trim()
        ? authMeta.address.trim()
        : typeof body.address === 'string'
          ? body.address.trim()
          : '';
    return { ok: true, chart: engine.exportMapChart(addr) };
  },
  export_map_chart: (engine, body, authMeta) =>
    ACTION_HANDLERS['export-map-chart'](engine, body, authMeta),
  'import-map-chart': (engine, body, authMeta) => {
    const addr =
      typeof authMeta?.address === 'string' && authMeta.address.trim()
        ? authMeta.address.trim()
        : typeof body.address === 'string'
          ? body.address.trim()
          : '';
    return engine.importMapChart(addr, body.chart as CartographerChart, { fogView: true });
  },
  import_map_chart: (engine, body, authMeta) =>
    ACTION_HANDLERS['import-map-chart'](engine, body, authMeta),
  'equip-relic': (engine, body) =>
    engine.equipRelic(body as Parameters<WorldEngine['equipRelic']>[0]),
  'reset-season': (engine) => engine.resetSeason(),
  'verify-on-testnet': async (engine, body) => {
    const proofId = typeof body.proofId === 'string' ? body.proofId.trim() : '';
    if (!proofId) {
      throw new ActionError('proofId is required', 400);
    }
    const receipt = engine.getProofById(proofId);
    if (!receipt) {
      throw new ActionError(`Proof receipt "${proofId}" not found`, 404);
    }
    if (!receipt.proof) {
      throw new ActionError(
        `Proof receipt "${proofId}" does not retain raw Groth16 proof data (only the latest 15 proofs keep proof bodies)`,
        400,
      );
    }
    try {
      return await verifyProofOnSorobanTestnet({
        circuit: receipt.circuit,
        proof: receipt.proof as unknown as SnarkjsProof,
        publicSignals: receipt.publicSignals,
        proofId: receipt.id,
      });
    } catch (err) {
      throw new ActionError(
        err instanceof Error ? err.message : 'Soroban Testnet RPC verification failed',
        502,
      );
    }
  },
  'testnet-balance': async (engine, body, _authMeta, viewer) => {
    const address = typeof body.address === 'string' ? body.address.trim() : '';
    if (!address) {
      throw new ActionError('address is required', 400);
    }
    const ownedCoords = Array.isArray(body.ownedCoords)
      ? (body.ownedCoords as Array<{ q: number; r: number }>)
      : viewer === address
        ? engine
            .getSnapshot()
            .tiles.filter((t) => t.owner === address)
            .slice(0, 12)
            .map((t) => ({ q: t.q, r: t.r }))
        : [];
    try {
      return await getTestnetBalance({
        address,
        realmId: engine.realmId,
        ownedCoords,
      });
    } catch (err) {
      throw new ActionError(
        err instanceof Error ? err.message : 'Failed to fetch Stellar Testnet balance',
        502,
      );
    }
  },
  'testnet-fund': async (_engine, body) => {
    const address = typeof body.address === 'string' ? body.address.trim() : '';
    if (!address) {
      throw new ActionError('address is required', 400);
    }
    try {
      return await fundTestnetAccount(address);
    } catch (err) {
      throw new ActionError(
        err instanceof Error ? err.message : 'Failed to fund Stellar Testnet account via Friendbot',
        502,
      );
    }
  },
  'testnet-build-tx': async (_engine, body) => {
    const address = typeof body.address === 'string' ? body.address.trim() : '';
    const action = typeof body.action === 'string' ? body.action.trim() : '';
    const args =
      body.args && typeof body.args === 'object' && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {};
    if (!address) {
      throw new ActionError('address is required', 400);
    }
    if (!ALLOWED_TESTNET_TX_ACTIONS.has(action as TestnetBuildTxParams['action'])) {
      throw new ActionError(
        `Invalid testnet TX action "${action}". Expected one of: ${Array.from(ALLOWED_TESTNET_TX_ACTIONS).join(', ')}`,
        400,
      );
    }
    try {
      return await buildTestnetTx({
        action: action as TestnetBuildTxParams['action'],
        address,
        args,
      });
    } catch (err) {
      throw new ActionError(
        err instanceof Error ? err.message : 'Failed to build Stellar Testnet transaction',
        400,
      );
    }
  },
  'testnet-submit-tx': async (engine, body) => {
    const signedXdr = typeof body.signedXdr === 'string' ? body.signedXdr.trim() : '';
    const address = typeof body.address === 'string' ? body.address.trim() : '';
    const action = typeof body.action === 'string' && body.action.trim() ? body.action.trim() : undefined;
    const contractId =
      typeof body.contractId === 'string' && body.contractId.trim() ? body.contractId.trim() : undefined;

    if (!signedXdr) {
      throw new ActionError('signedXdr is required', 400);
    }
    if (!address) {
      throw new ActionError('address is required', 400);
    }
    try {
      const result = await submitSignedTestnetXdr(signedXdr, { action, contractId });
      const receipt = engine.recordOnChainTx({
        txHash: result.txHash,
        network: 'testnet',
        action: result.action ?? action ?? 'soroban_tx',
        address,
        contractId: result.contractId ?? contractId,
        ledger: result.ledger,
        explorerUrl: result.explorerUrl,
      });
      return {
        ...result,
        receipt,
        snapshot: engine.getSnapshot(),
      };
    } catch (err) {
      throw new ActionError(
        err instanceof Error ? err.message : 'Failed to submit signed Stellar Testnet transaction',
        502,
      );
    }
  },
  'testnet-mint-relic': async (engine, body) => {
    const recipient =
      typeof body.recipient === 'string' && body.recipient.trim()
        ? body.recipient.trim()
        : typeof body.address === 'string'
          ? body.address.trim()
          : '';
    if (!recipient) {
      throw new ActionError('recipient (or address) is required', 400);
    }

    const relicTokenId = Number(body.relicTokenId);
    if (!Number.isInteger(relicTokenId) || relicTokenId <= 0) {
      throw new ActionError('relicTokenId (positive integer) is required to mint a Relic NFT', 400);
    }

    const relic = engine.getRelicById(relicTokenId);
    if (!relic || relic.owner !== recipient) {
      throw new ActionError(`You do not own SEP-50 Relic #${relicTokenId}`, 403);
    }
    if (relic.onChainTxHash) {
      throw new ActionError(
        `SEP-50 Relic #${relicTokenId} has already been minted on-chain (tx ${relic.onChainTxHash})`,
        409,
      );
    }

    const mintLockKey = `${engine.realmId}:${relicTokenId}`;
    if (mintingRelics.has(mintLockKey)) {
      throw new ActionError(`SEP-50 Relic #${relicTokenId} is already being minted on-chain`, 409);
    }

    mintingRelics.add(mintLockKey);
    try {
      // Strictly use server-authoritative Relic attributes (never trust client-forged stats!)
      const result = await mintTestnetRelicNft({
        recipient,
        relicKind: relic.kind,
        name: relic.name,
        bonusDesc: relic.bonusText,
        realmId: engine.realmId,
        powerBonus: Math.max(1, Math.round(relic.powerBonusBps / 100)),
      });
      engine.markRelicMintedOnChain(relic.tokenId, result.txHash, result.tokenId);
      const receipt = engine.recordOnChainTx({
        txHash: result.txHash,
        network: 'testnet',
        action: 'mint_relic',
        address: recipient,
        contractId: result.contractId,
        ledger: result.ledger,
        explorerUrl: result.explorerUrl,
      });
      return {
        ...result,
        relicTokenId: relic.tokenId,
        receipt,
        snapshot: engine.getSnapshot(),
      };
    } catch (err) {
      throw new ActionError(
        err instanceof Error ? err.message : 'Failed to mint SEP-50 Relic NFT on Stellar Testnet',
        502,
      );
    } finally {
      mintingRelics.delete(mintLockKey);
    }
  },
  'arena-demo': (engine, body) => {
    const summary = engine.getSummary();
    if (summary.lordCount >= SHARD_SOFT_CAP) {
      throw new ActionError(
        `Shard #${engine.realmId} is already at capacity (${summary.lordCount}/${SHARD_SOFT_CAP} lords); cannot start arena demo`,
        409,
      );
    }
    const agentCount =
      typeof body.agentCount === 'number' && Number.isFinite(body.agentCount)
        ? body.agentCount
        : 3;
    const bound = server.address();
    const activePort = typeof bound === 'object' && bound ? bound.port : PORT;
    return startLiveAgentArenaDemo({
      port: activePort,
      realmId: engine.realmId,
      agentCount,
    });
  },
};

async function dispatchAction(
  actionName: string,
  payload: Record<string, unknown>,
  fallbackRealmId?: unknown,
  authMeta?: ActionAuthMeta,
  viewer: string | null = null,
): Promise<{ realmId: number; result: unknown }> {
  const handler = ACTION_HANDLERS[actionName];
  if (!handler) {
    throw new ActionError(`Unknown action: ${actionName}`, 404);
  }
  const realmId = parseRealmId(payload.realmId ?? fallbackRealmId);
  const engine = getRealmEngine(realmId);
  // Fog rules are the server's to enforce, whatever the client asked for
  const result = await handler(engine, { ...payload, fogView: true }, authMeta, viewer);

  if (actionName === 'register') {
    await ensureOpenShard();
  }

  // Engine actions return the whole map; what leaves the server is only what this lord may see
  if (actionName !== 'explore-tile' && result && typeof result === 'object' && 'snapshot' in result) {
    const snapshot = engine.getSnapshotForViewer(viewer, payload.sparse === true ? { sparse: true } : undefined);
    const visible: Record<string, unknown> = { ...result, snapshot };
    if (actionName === 'spawn-rift') {
      const spawned = visible.rift as { id: string };
      visible.rift = snapshot.rifts.find((rift) => rift.id === spawned.id) ?? null;
    }
    return { realmId, result: visible };
  }

  return { realmId, result };
}

// ============================================================================
// Circuit Artifact Serving Cache (for browser WS fallback)
// ============================================================================

const ALLOWED_CIRCUIT_ARTIFACTS = new Set([
  'garrison_commit.wasm',
  'garrison_commit_final.zkey',
  'garrison_commit_vk.json',
  'scout_response.wasm',
  'scout_response_final.zkey',
  'scout_response_vk.json',
  'stealth_march.wasm',
  'stealth_march_final.zkey',
  'stealth_march_vk.json',
]);
const CIRCUIT_CACHE_STAT_TTL_MS = 30_000;
const circuitArtifactBase64Cache = new Map<
  string,
  { mtimeMs: number; checkedAt: number; base64: string }
>();
const circuitArtifactInFlight = new Map<string, Promise<string | null>>();
const webCircuitsDir = path.resolve(__dirname, '../../web/public/circuits');

async function getCircuitArtifactBase64(filename: string): Promise<string | null> {
  if (!ALLOWED_CIRCUIT_ARTIFACTS.has(filename)) return null;
  const cached = circuitArtifactBase64Cache.get(filename);
  const now = Date.now();
  if (cached && now - cached.checkedAt < CIRCUIT_CACHE_STAT_TTL_MS) {
    return cached.base64;
  }

  const existing = circuitArtifactInFlight.get(filename);
  if (existing) return existing;

  const fullPath = path.join(webCircuitsDir, filename);
  const loadPromise = (async (): Promise<string | null> => {
    try {
      const stat = await fs.promises.stat(fullPath);
      const prev = circuitArtifactBase64Cache.get(filename);
      if (prev && prev.mtimeMs === stat.mtimeMs) {
        prev.checkedAt = Date.now();
        return prev.base64;
      }
      const buf = await fs.promises.readFile(fullPath);
      const b64 = buf.toString('base64');
      circuitArtifactBase64Cache.set(filename, {
        mtimeMs: stat.mtimeMs,
        checkedAt: Date.now(),
        base64: b64,
      });
      return b64;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        circuitArtifactBase64Cache.delete(filename);
        return null;
      }
      throw err;
    } finally {
      circuitArtifactInFlight.delete(filename);
    }
  })();

  circuitArtifactInFlight.set(filename, loadPromise);
  return loadPromise;
}

// ============================================================================
// WebSocket Transport (per-socket realm subscription + zero-leak fog init)
// ============================================================================

wss.on('connection', (ws, req) => {
  const clientIp = req.socket?.remoteAddress || 'unknown';
  const currentConnections = wsConnectionsByIp.get(clientIp) ?? 0;
  if (currentConnections >= MAX_WS_PER_IP) {
    ws.close(1008, 'Too many connections from IP');
    return;
  }
  wsConnectionsByIp.set(clientIp, currentConnections + 1);
  let ipReleased = false;
  const releaseIpSlot = () => {
    if (ipReleased) return;
    ipReleased = true;
    const count = wsConnectionsByIp.get(clientIp) ?? 1;
    if (count <= 1) {
      wsConnectionsByIp.delete(clientIp);
    } else {
      wsConnectionsByIp.set(clientIp, count - 1);
    }
  };
  ws.on('error', () => {
    releaseIpSlot();
  });

  const msgLimiter = createSlidingWindowTracker(10_000, MAX_WS_MSGS_PER_10S);

  ws.send(
    JSON.stringify({
      type: 'realms',
      data: getRealmSummaries(),
      recommendedRealmId: getRecommendedRealmId(),
    }),
  );

  // Nothing about a shard is sent until the client subscribes and says whose map it wants.
  ws.on('close', () => {
    releaseIpSlot();
    clientRealms.delete(ws);
    clientViewers.delete(ws);
    clientSparse.delete(ws);
  });

  ws.on('message', async (raw) => {
    const sendReply = (reply: Record<string, unknown>) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(reply));
      }
    };

    if (process.env.DISABLE_RATE_LIMIT !== '1' && !msgLimiter.allow()) {
      sendReply({
        type: 'error',
        status: 429,
        error: 'WebSocket rate limit exceeded',
        retryAfterSec: msgLimiter.retryAfterSec(),
      });
      return;
    }

    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw.toString());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        sendReply({
          type: 'error',
          status: 400,
          error: 'Malformed JSON WebSocket frame',
        });
        return;
      }
      msg = parsed as Record<string, unknown>;
    } catch {
      sendReply({
        type: 'error',
        status: 400,
        error: 'Malformed JSON WebSocket frame',
      });
      return;
    }

    if (msg?.type === 'subscribe') {
      try {
        const realmId = parseRealmId(msg.realmId);
        const target = getRealmEngine(realmId);
        const claimed = typeof msg.viewer === 'string' ? msg.viewer.trim() : '';
        const viewer = verifyViewToken(msg.viewToken);
        if ((claimed || msg.viewToken) && (!viewer || (claimed && claimed !== viewer))) {
          sendReply({
            type: 'error',
            status: 401,
            code: 'view_token',
            error: 'Seeing a lord\'s map needs a current view token (sign a view-token action)',
          });
          return;
        }
        const sparse = msg.sparse === true || msg.sparse === '1' || msg.sparse === 'true';
        clientRealms.set(ws, realmId);
        clientViewers.set(ws, viewer);
        clientSparse.set(ws, sparse);
        sendReply({
          type: 'snapshot',
          realmId,
          viewer,
          data: target.getSnapshotForViewer(viewer, sparse ? { sparse: true } : undefined),
        });
      } catch (err) {
        sendReply({
          type: 'error',
          error: err instanceof Error ? err.message : 'Invalid realm subscription',
        });
      }
      return;
    }

    if (msg?.type === 'circuit_artifact') {
      const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
      const filename = typeof msg.filename === 'string' ? msg.filename : '';
      try {
        const base64 = await getCircuitArtifactBase64(filename);
        if (base64) {
          sendReply({
            type: 'circuit_artifact_result',
            requestId,
            ok: true,
            filename,
            base64,
          });
        } else {
          sendReply({
            type: 'circuit_artifact_result',
            requestId,
            ok: false,
            error: `Circuit artifact not found: ${filename}`,
          });
        }
      } catch (err) {
        sendReply({
          type: 'circuit_artifact_result',
          requestId,
          ok: false,
          error: err instanceof Error ? err.message : `Failed to load circuit artifact: ${filename}`,
        });
      }
      return;
    }

    if (msg?.type !== 'action') return;

    const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
    const action = typeof msg.action === 'string' ? msg.action : '';
    const payload =
      msg.payload && typeof msg.payload === 'object' && !Array.isArray(msg.payload)
        ? (msg.payload as Record<string, unknown>)
        : {};
    const authMeta =
      msg.auth && typeof msg.auth === 'object' && !Array.isArray(msg.auth)
        ? (msg.auth as ActionAuthMeta)
        : undefined;

    let actionViewer = clientViewers.get(ws) ?? null;
    if (!EXEMPT_ACTION_ROUTES.has(action)) {
      const hasSig =
        typeof authMeta?.signature === 'string' && authMeta.signature.trim().length > 0;
      if (hasSig || process.env.ALLOW_UNSIGNED_DEV !== '1') {
        const verified = verifySignedAction({
          address: authMeta?.address,
          timestamp: authMeta?.timestamp,
          signature: authMeta?.signature,
          body: payload,
        });
        if (!verified.ok) {
          sendReply({
            type: 'action_result',
            requestId,
            ok: false,
            status: verified.status,
            error: verified.error,
          });
          return;
        }
        actionViewer = verified.address;
      } else {
        actionViewer = getUnsignedDevAddress(payload);
      }
    }

    try {
      const { realmId, result } = await dispatchAction(
        action,
        payload,
        msg.realmId ?? clientRealms.get(ws),
        authMeta,
        actionViewer,
      );
      sendReply({
        type: 'action_result',
        requestId,
        realmId,
        ok: true,
        data: result,
      });
    } catch (err) {
      if (err instanceof ActionError) {
        sendReply({
          type: 'action_result',
          requestId,
          ok: false,
          error: err.message,
          ...(err.details ? { details: err.details } : {}),
        });
        return;
      }
      console.error(`[node] WS action "${action}" error:`, err);
      sendReply({
        type: 'action_result',
        requestId,
        ok: false,
        error: err instanceof Error ? err.message : 'Internal server error',
      });
    }
  });
});

interface RequestViewer {
  viewer: string | null;
  /** Holds HEX_OBSERVER_KEY, so the fog does not apply. */
  observer: boolean;
}

/** Whose map a read request may see. `?viewer=` alone proves nothing, so it needs a matching view token. */
function getRequestViewer(req: Request): RequestViewer {
  const observerKey = req.header('x-hex-observer-key');
  if (observerKey) {
    if (!isObserverKey(observerKey)) throw new ActionError('Invalid observer key', 403);
    return { viewer: null, observer: true };
  }
  const claimed = typeof req.query.viewer === 'string' ? req.query.viewer.trim() : '';
  const token = req.header('x-hex-view-token');
  if (!token && !claimed) return { viewer: null, observer: false };
  const viewer = verifyViewToken(token);
  if (!viewer) throw new ActionError('Seeing a lord\'s map needs a current view token (sign a view-token action)', 401);
  if (claimed && claimed !== viewer) throw new ActionError('This view token belongs to another lord', 403);
  return { viewer, observer: false };
}

/** Whoever signed the action; unsigned actions fall back to the view token they carry. */
function getActionViewer(req: Request): string | null {
  const auth = (req as Request & { stellarAuth?: VerifySignedActionResult }).stellarAuth;
  if (auth?.ok) return auth.address;
  const viewer = verifyViewToken(req.header('x-hex-view-token'));
  return viewer ?? getUnsignedDevAddress(req.body);
}

function getUnsignedDevAddress(body: unknown): string | null {
  const address = (body as { address?: unknown } | null)?.address;
  return process.env.ALLOW_UNSIGNED_DEV === '1' && isValidStellarAddress(address) ? address : null;
}

function wrap(handler: (req: Request) => Promise<unknown> | unknown) {
  return async (req: Request, res: Response) => {
    try {
      const result = await handler(req);
      res.json(result);
    } catch (err) {
      if (err instanceof ActionError) {
        res.status(err.status).json({
          ok: false,
          error: err.message,
          ...(err.details ?? {}),
        });
        return;
      }
      console.error('[node] Unhandled error:', err);
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Internal server error',
      });
    }
  };
}

// ============================================================================
// Public Read & Multi-Shard Management Endpoints
// ============================================================================

app.get('/api/health', (_req, res) => {
  const primary = getRealmEngine(1);
  res.json({
    ok: true,
    realmId: 1,
    realmCount: realms.size,
    serverTime: Date.now(),
    latestDrand: primary.getLatestDrand(),
    drandStats: getDrandStats(),
  });
});

app.get(
  '/api/realms',
  wrap(async () => {
    await ensureOpenShard();
    return {
      realms: getRealmSummaries(),
      recommendedRealmId: getRecommendedRealmId(),
      softCap: SHARD_SOFT_CAP,
      maxRealms: MAX_REALMS,
    };
  }),
);

app.post(
  '/api/realms/spawn',
  spawnRealmLimiter,
  wrap(async (req) => {
    if (realms.size >= MAX_REALMS) {
      throw new ActionError(`Maximum active shards reached (${MAX_REALMS})`, 409);
    }
    const body = (req.body ?? {}) as { name?: unknown; highStakes?: unknown; gridSize?: unknown; pace?: unknown };
    const highStakes = Boolean(body.highStakes);
    const pace: SeasonPace = body.pace === 'campaign' ? 'campaign' : 'blitz';
    let gridSize: 16 | 24 = 16;
    if (body.gridSize !== undefined && body.gridSize !== null && body.gridSize !== '') {
      const parsedSize = Number(body.gridSize);
      if (parsedSize !== 16 && parsedSize !== 24) {
        throw new ActionError('gridSize must be 16 or 24', 400);
      }
      gridSize = parsedSize;
    }
    const id = nextRealmId++;
    const roman = ROMAN_NUMERALS[id - 1] ?? String(id);
    const defaultName = highStakes
      ? `Shard ${roman}: Crimson Riftlands`
      : `Shard ${roman}: Frontier Isles`;
    const name = sanitizeDisplayText(body.name, 48, defaultName);

    const engine = await createAndBootRealm({
      realmId: id,
      name,
      gridSize,
      speedMultiplier: 2,
      bondCost: highStakes ? 90 : 60,
      riftTierBias: highStakes ? 'high_stakes' : 'balanced',
      stakesLabel: highStakes
        ? `High-Stakes (${gridSize}×${gridSize}, 90g Bond)`
        : `${PACE_RULES[pace].label} (${gridSize}×${gridSize}, 60g Bond)`,
      maxActiveRifts: gridSize === 24 ? 10 : 6,
      pace,
    });

    return {
      ok: true,
      realm: {
        ...engine.getSummary(),
        softCap: SHARD_SOFT_CAP,
        isCrowded: engine.getSummary().lordCount >= SHARD_SOFT_CAP,
      },
      realms: getRealmSummaries(),
      recommendedRealmId: getRecommendedRealmId(),
    };
  }),
);

app.get(
  '/api/realm',
  wrap((req) => {
    const realmId = parseRealmId(req.query.realmId);
    const { viewer, observer } = getRequestViewer(req);
    const sparse = req.query.sparse === '1' || req.query.sparse === 'true';
    const engine = getRealmEngine(realmId);
    return observer ? engine.getSnapshot() : engine.getSnapshotForViewer(viewer, sparse ? { sparse: true } : undefined);
  }),
);

app.post(
  '/api/realm/:id/beacon',
  actionIpDdosLimiter,
  requireStellarAuth,
  actionAddressLimiter,
  wrap(async (req) => {
    const realmId = parseRealmId(req.params.id);
    const engine = getRealmEngine(realmId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const authAddr = req.header('x-stellar-address')?.trim();
    const rawAddr = authAddr || (typeof body.address === 'string' ? body.address.trim() : '');
    const sparse = req.query.sparse === '1' || req.query.sparse === 'true' || body.sparse === true;
    const res = engine.placeBeacon({
      address: rawAddr,
      q: Number(body.q),
      r: Number(body.r),
      kind: body.kind as BeaconKind,
      note: typeof body.note === 'string' ? body.note : undefined,
      fogView: true,
    });
    return {
      ...res,
      snapshot: engine.getSnapshotForViewer(getActionViewer(req), sparse ? { sparse: true } : undefined),
    };
  }),
);

app.post(
  '/api/realm/:id/expose',
  actionIpDdosLimiter,
  requireStellarAuth,
  actionAddressLimiter,
  wrap(async (req) => {
    const realmId = parseRealmId(req.params.id);
    const engine = getRealmEngine(realmId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const authAddr = req.header('x-stellar-address')?.trim();
    const rawAddr = authAddr || (typeof body.address === 'string' ? body.address.trim() : '');
    const sparse = req.query.sparse === '1' || req.query.sparse === 'true' || body.sparse === true;
    const res = engine.broadcastLocation({
      address: rawAddr,
      q: Number(body.q),
      r: Number(body.r),
      fogView: true,
    });
    return {
      ...res,
      snapshot: engine.getSnapshotForViewer(getActionViewer(req), sparse ? { sparse: true } : undefined),
    };
  }),
);

app.post(
  '/api/realm/:id/map-export',
  actionIpDdosLimiter,
  requireStellarAuth,
  actionAddressLimiter,
  wrap(async (req) => {
    const realmId = parseRealmId(req.params.id);
    const engine = getRealmEngine(realmId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const authAddr = req.header('x-stellar-address')?.trim();
    const rawAddr = authAddr || (typeof body.address === 'string' ? body.address.trim() : '');
    const chart = engine.exportMapChart(rawAddr);
    return { ok: true, chart };
  }),
);

app.post(
  '/api/realm/:id/map-import',
  actionIpDdosLimiter,
  requireStellarAuth,
  actionAddressLimiter,
  wrap(async (req) => {
    const realmId = parseRealmId(req.params.id);
    const engine = getRealmEngine(realmId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const authAddr = req.header('x-stellar-address')?.trim();
    const rawAddr = authAddr || (typeof body.address === 'string' ? body.address.trim() : '');
    const sparse = req.query.sparse === '1' || req.query.sparse === 'true' || body.sparse === true;
    const res = engine.importMapChart(rawAddr, body.chart as CartographerChart, { fogView: true });
    return {
      ...res,
      snapshot: engine.getSnapshotForViewer(getActionViewer(req), sparse ? { sparse: true } : undefined),
    };
  }),
);

app.get(
  '/api/events',
  wrap((req) => {
    const realmId = parseRealmId(req.query.realmId);
    const since = Number(req.query.since) || 0;
    const { viewer, observer } = getRequestViewer(req);
    const engine = getRealmEngine(realmId);
    return { events: observer ? engine.getEventsSince(since) : engine.getEventsForViewer(since, viewer) };
  }),
);

app.get(
  '/api/lords',
  wrap((req) => {
    const realmId = parseRealmId(req.query.realmId);
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const limit = Number(req.query.limit ?? 25);
    const offset = Number(req.query.offset ?? 0);
    return getRealmEngine(realmId).getPaginatedLords(search, limit, offset, getRequestViewer(req).viewer);
  }),
);

app.get(
  '/api/ladder',
  wrap((req) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const rawLimit = Number(req.query.limit ?? 25);
    const rawOffset = Number(req.query.offset ?? 0);
    const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 25));
    const offset = Math.max(0, Number.isFinite(rawOffset) ? Math.floor(rawOffset) : 0);

    const byAddress = new Map<string, LadderEntry & { shardCount: number; bestShardEssence: number }>();
    for (const engine of realms.values()) {
      for (const entry of engine.getLadderEntries()) {
        const existing = byAddress.get(entry.address);
        if (!existing) {
          byAddress.set(entry.address, {
            ...entry,
            shardCount: 1,
            bestShardEssence: entry.essence,
          });
        } else {
          existing.essence += entry.essence;
          existing.tiles += entry.tiles;
          existing.relics += entry.relics;
          existing.victories += entry.victories;
          existing.riftsClaimed += entry.riftsClaimed;
          existing.crownWins += entry.crownWins;
          existing.oathbreaker = existing.oathbreaker || entry.oathbreaker;
          existing.shardCount += 1;
          if (
            entry.essence > existing.bestShardEssence ||
            (entry.essence === existing.bestShardEssence && entry.joinedAt > existing.joinedAt)
          ) {
            existing.bestShardEssence = entry.essence;
            existing.realmId = entry.realmId;
            existing.realmName = entry.realmName;
            existing.callsign = entry.callsign;
            existing.color = entry.color;
            existing.joinedAt = entry.joinedAt;
          }
        }
      }
    }

    const all = Array.from(byAddress.values()).map(({ bestShardEssence: _best, ...rest }) => rest);
    const filtered = search
      ? all.filter(
          (item) =>
            item.callsign.toLowerCase().includes(search) ||
            item.address.toLowerCase().includes(search),
        )
      : all;

    filtered.sort((a, b) => {
      if (b.crownWins !== a.crownWins) return b.crownWins - a.crownWins;
      if (b.essence !== a.essence) return b.essence - a.essence;
      if (b.victories !== a.victories) return b.victories - a.victories;
      return b.tiles - a.tiles;
    });

    const ranked = filtered.slice(offset, offset + limit).map((item, idx) => ({
      rank: offset + idx + 1,
      ...item,
      deeds: item.tiles,
      shardId: item.realmId,
      shardName: item.realmName,
    }));

    return {
      ok: true,
      entries: ranked,
      total: filtered.length,
      limit,
      offset,
      shardCount: realms.size,
    };
  }),
);

app.get('/api/contracts', (_req, res) => {
  const testnet = loadDeployedContracts('testnet');
  const futurenet = loadDeployedContracts('futurenet');
  res.json({
    ok: true,
    deployed: testnet !== null,
    testnet,
    futurenet,
    deployedContracts: testnet,
  });
});

// ============================================================================
// Stellar Standards Endpoints (SEP-50 v0.2.0 metadata + Soroban CAP-59/CAP-74)
// ============================================================================

const CIRCUIT_NAMES: readonly CircuitName[] = [
  'garrison_commit',
  'scout_response',
  'stealth_march',
];

interface EncodedSorobanVkey {
  protocol: string;
  curve: string;
  nPublic: number;
  alpha: string;
  beta: string;
  gamma: string;
  delta: string;
  ic: string[];
}

const cachedSorobanVkeys = new Map<CircuitName, { keyJson: string; encoded: EncodedSorobanVkey }>();

function getEncodedSorobanVkeys(): Record<CircuitName, EncodedSorobanVkey> {
  const out = {} as Record<CircuitName, EncodedSorobanVkey>;
  for (const name of CIRCUIT_NAMES) {
    const rawVk = loadVkey(name) as unknown as SnarkjsVerifyingKey;
    const keyJson = JSON.stringify(rawVk);
    const cached = cachedSorobanVkeys.get(name);
    if (cached && cached.keyJson === keyJson) {
      out[name] = cached.encoded;
      continue;
    }
    const encoded = encodeVerifyingKeyForSoroban(rawVk);
    const entry: EncodedSorobanVkey = {
      protocol: encoded.protocol,
      curve: encoded.curve,
      nPublic: encoded.nPublic,
      alpha: encoded.alpha.hex,
      beta: encoded.beta.hex,
      gamma: encoded.gamma.hex,
      delta: encoded.delta.hex,
      ic: encoded.ic.map((pt) => pt.hex),
    };
    cachedSorobanVkeys.set(name, { keyJson, encoded: entry });
    out[name] = entry;
  }
  return out;
}

app.get(
  '/api/sep50/deed/:q/:r',
  wrap((req) => {
    const realmId = parseRealmId(req.query.realmId);
    const { viewer, observer } = getRequestViewer(req);
    const engine = getRealmEngine(realmId);
    const snapshot = observer ? engine.getSnapshot() : engine.getSnapshotForViewer(viewer);
    const q = Number(req.params.q);
    const r = Number(req.params.r);
    if (
      !Number.isInteger(q) ||
      !Number.isInteger(r) ||
      q < 0 ||
      q >= snapshot.gridSize ||
      r < 0 ||
      r >= snapshot.gridSize
    ) {
      throw new ActionError(`Coordinates (${req.params.q}, ${req.params.r}) out of bounds`, 400);
    }
    const tile = snapshot.tiles.find((t) => t.q === q && t.r === r);
    if (!tile) {
      throw new ActionError(`Tile (${q}, ${r}) not found`, 404);
    }
    if (tile.visibility === 'unexplored') {
      throw new ActionError('Explore this hex through the mist before inspecting its deed metadata', 403);
    }
    const tokenId = tile.deedTokenId ?? computeLandDeedTokenId(snapshot.realmId, tile.q, tile.r);
    const metadata = buildLandDeedMetadata({
      shardId: snapshot.realmId,
      q: tile.q,
      r: tile.r,
      biome: tile.biome,
      keepLevel: tile.structures.keep,
      barracksLevel: tile.structures.barracks,
      watchtowerLevel: tile.structures.watchtower,
      vaultLevel: tile.structures.vault,
      tokenId,
      threatTier: tile.threatTier,
    });

    if (req.query.envelope === '1') {
      return {
        tokenId,
        dataUri: toDataUri(metadata),
        metadata,
      };
    }
    return metadata;
  }),
);

app.get(
  '/api/sep50/relic/:tokenId',
  wrap((req) => {
    const realmId = parseRealmId(req.query.realmId);
    const snapshot = getRealmEngine(realmId).getSnapshot();
    const tokenId = Number(req.params.tokenId);
    if (!Number.isInteger(tokenId) || tokenId <= 0) {
      throw new ActionError(`Invalid relic tokenId: ${req.params.tokenId}`, 400);
    }
    const relic = snapshot.relics.find((item) => item.tokenId === tokenId);
    if (!relic) {
      throw new ActionError(`Relic NFT #${tokenId} not found`, 404);
    }
    const rift = snapshot.rifts.find((item) => item.id === relic.mintedFromRiftId);
    const metadata = buildRelicMetadata({
      relicKind: relic.kind,
      powerBonusBps: relic.powerBonusBps,
      mintedFromRiftId: relic.mintedFromRiftId,
      drandRound: rift?.drandRound ?? snapshot.latestDrand.round,
      tokenId: relic.tokenId,
      name: relic.name,
    });

    if (req.query.envelope === '1') {
      return {
        tokenId: relic.tokenId,
        dataUri: toDataUri(metadata),
        metadata,
      };
    }
    return metadata;
  }),
);

app.get(
  '/api/soroban/drand',
  wrap(async () => {
    const latest = getRealmEngine(1).getLatestDrand();
    const isBlsCompressed = /^[0-9a-fA-F]{96}$/.test(latest.signature);
    const pulse = isBlsCompressed
      ? latest
      : await createDeterministicFallbackPulse(latest.round, latest.timestamp);
    const encoded = encodeDrandPulseForSoroban(pulse);

    return {
      chainHash: encoded.chainHash,
      round: encoded.round,
      roundBeHex: encoded.roundBeHex,
      randomnessHex: encoded.randomnessHex,
      signatureHex: encoded.signatureHex,
      signatureG1UncompressedHex: encoded.signatureG1UncompressedHex,
      dstHex: encoded.dstHex,
      source: encoded.source,
      timestamp: encoded.timestamp,
      contractCall: 'rift-oracle::submit_drand_pulse',
    };
  }),
);

app.get(
  '/api/soroban/vkeys',
  wrap(() => ({
    standard: 'Soroban Protocol 25 CAP-74 BN254',
    contract: 'zk-veil',
    circuits: getEncodedSorobanVkeys(),
  })),
);

// Outer per-IP DDoS guard (2000 req/min/IP) runs BEFORE Ed25519 signature verification
app.use('/api/action', actionIpDdosLimiter);

// Authenticated action endpoints (strict Stellar Ed25519 signature verification + replay protection)
app.use('/api/action', requireStellarAuth);

// Inner per-verified-address token-bucket rate limiting (240 req/min per Stellar address, 20/min Testnet tx, 3/min arena demo)
app.use('/api/action', (req, res, next) => {
  const actionName = req.path.replace(/^\/+/, '').split('/')[0] ?? '';
  if (actionName === 'arena-demo') {
    arenaDemoLimiter(req, res, next);
    return;
  }
  if (TESTNET_RATE_LIMITED_ACTIONS.has(actionName)) {
    testnetTxLimiter(req, res, next);
    return;
  }
  actionAddressLimiter(req, res, next);
});

app.post(
  '/api/action/:name',
  wrap(async (req) => {
    const authMeta: ActionAuthMeta = {
      address: req.header('x-stellar-address'),
      timestamp: req.header('x-stellar-timestamp'),
      signature: req.header('x-stellar-signature'),
    };
    const { result } = await dispatchAction(
      String(req.params.name),
      (req.body ?? {}) as Record<string, unknown>,
      req.query.realmId,
      authMeta,
      getActionViewer(req),
    );
    return result;
  }),
);

// Single-origin static hosting when apps/web/dist is built
const webDistDir = path.resolve(__dirname, '../../web/dist');
const webIndexHtml = path.join(webDistDir, 'index.html');
if (fs.existsSync(webIndexHtml)) {
  app.use(express.static(webDistDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
      next();
      return;
    }
    res.sendFile(webIndexHtml);
  });
}

/** Keeps one two-week season open alongside the Blitz shards. */
async function ensureCampaignShard(): Promise<void> {
  if (realms.size >= MAX_REALMS || Array.from(realms.values()).some((r) => r.rules.id === 'campaign')) return;
  const id = nextRealmId++;
  await createAndBootRealm({
    realmId: id,
    name: `Shard ${ROMAN_NUMERALS[id - 1] ?? String(id)}: The Long Frontier`,
    gridSize: 24,
    speedMultiplier: 2,
    bondCost: 60,
    riftTierBias: 'balanced',
    stakesLabel: 'Two-week season (60g Bond)',
    maxActiveRifts: 10,
    pace: 'campaign',
  });
}

async function main(): Promise<void> {
  const saved = loadShardedRealmsState(persistenceDataDir, persistence.filePath);
  if (saved && saved.realms.length > 0) {
    for (const savedRealm of saved.realms) {
      restoreRealmFromState(savedRealm);
    }
    if (saved.nextRealmId > nextRealmId) {
      nextRealmId = saved.nextRealmId;
    }
    broadcastRealmsNow(true);
    console.log(
      `[HEX & DAGGER Node] Restored ${realms.size} persisted shard(s) from ${getShardsDir(persistenceDataDir)} (savedAt=${new Date(saved.savedAt).toISOString()})`,
    );
    if (realms.size > 0 && Array.from(realms.values()).every((r) => r.hasCrownWinner() || r.rules.id !== 'blitz')) {
      const id = nextRealmId++;
      const roman = ROMAN_NUMERALS[id - 1] ?? String(id);
      const fresh = await createAndBootRealm({
        realmId: id,
        name: `Shard ${roman}: Frontier Mist`,
        gridSize: 16,
        speedMultiplier: 2,
        bondCost: 60,
        riftTierBias: 'balanced',
        stakesLabel: 'Blitz (60g Bond)',
        maxActiveRifts: 6,
      });
      flushDirtyShardsSync(false);
      console.log(
        `[HEX & DAGGER Node] All restored shards were crowned — auto-spawned fresh uncrowned shard "${fresh.name}" (#${fresh.realmId})`,
      );
    }
  } else {
    if (process.env.RESET_PERSISTENCE === '1') {
      console.log('[HEX & DAGGER Node] RESET_PERSISTENCE=1 set — booting fresh shards');
    }
    await createAndBootRealm({
      realmId: 1,
      name: 'Shard I: Shattered Meadows',
      gridSize: 16,
      speedMultiplier: 2,
      bondCost: 60,
      riftTierBias: 'balanced',
      stakesLabel: 'Blitz (60g Bond)',
      maxActiveRifts: 6,
    });

    await createAndBootRealm({
      realmId: 2,
      name: 'Shard II: Abyssal Frontier',
      gridSize: 16,
      speedMultiplier: 2,
      bondCost: 90,
      riftTierBias: 'high_stakes',
      stakesLabel: 'High-Stakes (90g Bond)',
      maxActiveRifts: 6,
    });
    flushDirtyShardsSync(false);
  }

  await ensureCampaignShard();
  flushDirtyShardsSync(false);

  server.listen(PORT, () => {
    const firstRealm = realms.get(1) ?? realms.values().next().value;
    const drand = firstRealm?.getLatestDrand();
    console.log(
      `[HEX & DAGGER Node] Authoritative Multi-Shard World Node listening on http://localhost:${PORT} (WS /ws)`,
    );
    console.log(
      `[HEX & DAGGER Node] ${realms.size} Shard(s) live (softCap=${SHARD_SOFT_CAP}, maxRealms=${MAX_REALMS}) | drand=${drand?.source ?? 'unknown'} round=#${drand?.round ?? 0} | Groth16 BN254 vkeys preloaded | shards=${getShardsDir(persistenceDataDir)}`,
    );
  });
}

function shutdown(): void {
  const flushed = flushDirtyShardsSync(false);
  if (flushed > 0) {
    console.log(`[HEX & DAGGER Node] Flushed ${flushed} dirty shard(s) to ${getShardsDir(persistenceDataDir)}`);
  }
  for (const r of realms.values()) {
    r.stop();
  }
  for (const timer of broadcastTimers.values()) {
    clearTimeout(timer);
  }
  broadcastTimers.clear();
  wss.close();
  server.closeAllConnections?.();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((err) => {
  console.error('[HEX & DAGGER Node] Fatal boot error:', err);
  process.exit(1);
});
