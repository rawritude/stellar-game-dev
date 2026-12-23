import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';
import type { RealmSummary } from '@hex-and-dagger/game-core';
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
  isValidStellarAddress,
  registerSessionKey,
  requireStellarAuth,
  verifySignedAction,
} from './auth.js';
import { loadDeployedContracts } from './deployments.js';
import { ActionError, WorldEngine, type WorldEngineOptions } from './engine.js';
import {
  PersistenceManager,
  loadPersistedRealms,
  type PersistedRealmState,
  type PersistedWorldFile,
} from './persistence.js';
import { createRateLimiter } from './rateLimit.js';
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
const MAX_REALMS = 8;
const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];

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
});

const arenaDemoLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 3,
  label: 'arena demo',
});

const actionLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 240,
  label: 'action',
});

const TESTNET_RATE_LIMITED_ACTIONS = new Set([
  'testnet-fund',
  'testnet-build-tx',
  'testnet-submit-tx',
  'testnet-mint-relic',
]);

const app = express();
app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json({ limit: '2mb' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// ============================================================================
// Multi-Shard Realm Manager
// ============================================================================

const realms = new Map<number, WorldEngine>();
const clientRealms = new Map<WebSocket, number>();
const clientViewers = new Map<WebSocket, string | null>();
const broadcastTimers = new Map<number, ReturnType<typeof setTimeout>>();
const lastBroadcastAt = new Map<number, number>();
let lastRealmsFingerprint = '';
let nextRealmId = 1;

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

function getRealmSummaries(): RealmSummary[] {
  return Array.from(realms.values())
    .sort((a, b) => a.realmId - b.realmId)
    .map((r) => r.getSummary());
}

function getRecommendedRealmId(): number {
  const sorted = Array.from(realms.values()).sort((a, b) => a.realmId - b.realmId);
  const uncrowned = sorted.filter((r) => !r.hasCrownWinner());
  if (uncrowned.length > 0) {
    return uncrowned[uncrowned.length - 1].realmId;
  }
  return sorted[0]?.realmId ?? 1;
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
  });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

function broadcastSnapshotNow(realmId: number): void {
  const target = realms.get(realmId);
  if (!target) return;
  if (wss.clients.size === 0) return;

  const payloadCache = new Map<string, string>();
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN && (clientRealms.get(client) ?? 1) === realmId) {
      const viewer = clientViewers.get(client) ?? null;
      const cacheKey = viewer ?? '';
      let payload = payloadCache.get(cacheKey);
      if (payload === undefined) {
        payload = JSON.stringify({
          type: 'snapshot',
          realmId,
          data: target.getSnapshotForViewer(viewer),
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

function buildPersistedWorldFile(): PersistedWorldFile {
  return {
    version: 1,
    savedAt: Date.now(),
    nextRealmId,
    realms: Array.from(realms.values())
      .sort((a, b) => a.realmId - b.realmId)
      .map((r) => r.exportState()),
  };
}

function handleRealmStateChange(id: number): void {
  scheduleBroadcast(id);
  persistence.scheduleSave();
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
  persistence.scheduleSave();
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
) => Promise<unknown> | unknown;

const ACTION_HANDLERS: Record<string, ActionHandler> = {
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

    if (headerSig) {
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
  register: (engine, body) => engine.register(body as Parameters<WorldEngine['register']>[0]),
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
  'create-warband': (engine, body) =>
    engine.createWarband(body as Parameters<WorldEngine['createWarband']>[0]),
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
  'testnet-balance': async (engine, body) => {
    const address = typeof body.address === 'string' ? body.address.trim() : '';
    if (!address) {
      throw new ActionError('address is required', 400);
    }
    const ownedCoords = Array.isArray(body.ownedCoords)
      ? (body.ownedCoords as Array<{ q: number; r: number }>)
      : engine
          .getSnapshot()
          .tiles.filter((t) => t.owner === address)
          .slice(0, 12)
          .map((t) => ({ q: t.q, r: t.r }));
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
  forcedViewer?: string | null,
): Promise<{ realmId: number; result: unknown }> {
  const handler = ACTION_HANDLERS[actionName];
  if (!handler) {
    throw new ActionError(`Unknown action: ${actionName}`, 404);
  }
  const realmId = parseRealmId(payload.realmId ?? fallbackRealmId);
  const engine = getRealmEngine(realmId);
  const result = await handler(engine, payload, authMeta);

  if (actionName !== 'explore-tile' && result && typeof result === 'object' && 'snapshot' in result) {
    const rawAddr =
      typeof payload.address === 'string' && payload.address.trim()
        ? payload.address.trim()
        : typeof authMeta?.address === 'string' && authMeta.address.trim()
          ? authMeta.address.trim()
          : '';
    const fogRequested = payload.fogView === true && isValidStellarAddress(rawAddr);
    const viewer = fogRequested ? rawAddr : forcedViewer && isValidStellarAddress(forcedViewer) ? forcedViewer : null;
    if (viewer) {
      return {
        realmId,
        result: {
          ...(result as Record<string, unknown>),
          snapshot: engine.getSnapshotForViewer(viewer),
        },
      };
    }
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
const circuitArtifactBase64Cache = new Map<string, { mtimeMs: number; base64: string }>();
const webCircuitsDir = path.resolve(__dirname, '../../web/public/circuits');

function getCircuitArtifactBase64(filename: string): string | null {
  if (!ALLOWED_CIRCUIT_ARTIFACTS.has(filename)) return null;
  const fullPath = path.join(webCircuitsDir, filename);
  if (!fs.existsSync(fullPath)) return null;
  const stat = fs.statSync(fullPath);
  const cached = circuitArtifactBase64Cache.get(filename);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.base64;
  const b64 = fs.readFileSync(fullPath).toString('base64');
  circuitArtifactBase64Cache.set(filename, { mtimeMs: stat.mtimeMs, base64: b64 });
  return b64;
}

// ============================================================================
// WebSocket Transport (per-socket realm subscription)
// ============================================================================

wss.on('connection', (ws) => {
  const defaultRealmId = 1;
  clientRealms.set(ws, defaultRealmId);
  clientViewers.set(ws, null);

  ws.send(
    JSON.stringify({
      type: 'realms',
      data: getRealmSummaries(),
    }),
  );

  const primary = realms.get(defaultRealmId);
  if (primary) {
    ws.send(
      JSON.stringify({
        type: 'snapshot',
        realmId: defaultRealmId,
        data: primary.getSnapshot(),
      }),
    );
  }

  ws.on('close', () => {
    clientRealms.delete(ws);
    clientViewers.delete(ws);
  });

  ws.on('message', async (raw) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw.toString()) as Record<string, unknown>;
    } catch {
      return;
    }

    const sendReply = (reply: Record<string, unknown>) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(reply));
      }
    };

    if (msg?.type === 'subscribe') {
      try {
        const realmId = parseRealmId(msg.realmId);
        const target = getRealmEngine(realmId);
        const rawViewer = typeof msg.viewer === 'string' ? msg.viewer.trim() : '';
        const viewer = rawViewer && isValidStellarAddress(rawViewer) ? rawViewer : null;
        clientRealms.set(ws, realmId);
        clientViewers.set(ws, viewer);
        sendReply({
          type: 'snapshot',
          realmId,
          data: target.getSnapshotForViewer(viewer),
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
      const base64 = getCircuitArtifactBase64(filename);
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
      }
    }

    try {
      const { realmId, result } = await dispatchAction(
        action,
        payload,
        msg.realmId ?? clientRealms.get(ws),
        authMeta,
        clientViewers.get(ws) ?? null,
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
  });
});

app.get('/api/realms', (_req, res) => {
  res.json({
    realms: getRealmSummaries(),
    recommendedRealmId: getRecommendedRealmId(),
  });
});

app.post(
  '/api/realms/spawn',
  spawnRealmLimiter,
  wrap(async (req) => {
    if (realms.size >= MAX_REALMS) {
      throw new ActionError(`Maximum active shards reached (${MAX_REALMS})`, 409);
    }
    const body = (req.body ?? {}) as { name?: unknown; highStakes?: unknown };
    const highStakes = Boolean(body.highStakes);
    const id = nextRealmId++;
    const roman = ROMAN_NUMERALS[id - 1] ?? String(id);
    const rawName = typeof body.name === 'string' ? body.name.trim().slice(0, 48) : '';
    const name =
      rawName || (highStakes ? `Shard ${roman}: Crimson Riftlands` : `Shard ${roman}: Frontier Isles`);

    const engine = await createAndBootRealm({
      realmId: id,
      name,
      gridSize: 16,
      speedMultiplier: 2,
      bondCost: highStakes ? 90 : 60,
      riftTierBias: highStakes ? 'high_stakes' : 'balanced',
      stakesLabel: highStakes ? 'High-Stakes (90g Bond)' : 'Blitz (60g Bond)',
      maxActiveRifts: 6,
    });

    return {
      ok: true,
      realm: engine.getSummary(),
      realms: getRealmSummaries(),
      recommendedRealmId: getRecommendedRealmId(),
    };
  }),
);

app.get(
  '/api/realm',
  wrap((req) => {
    const realmId = parseRealmId(req.query.realmId);
    const rawViewer = typeof req.query.viewer === 'string' ? req.query.viewer.trim() : '';
    const viewer = rawViewer && isValidStellarAddress(rawViewer) ? rawViewer : null;
    return getRealmEngine(realmId).getSnapshotForViewer(viewer);
  }),
);

app.get(
  '/api/events',
  wrap((req) => {
    const realmId = parseRealmId(req.query.realmId);
    const since = Number(req.query.since) || 0;
    return { events: getRealmEngine(realmId).getEventsSince(since) };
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
    const snapshot = getRealmEngine(realmId).getSnapshot();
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

// Per-IP token-bucket rate limiting (3 req/min for arena demo, 20 req/min for Testnet tx routes, 240 req/min for all other actions)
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
  actionLimiter(req, res, next);
});

// Authenticated action endpoints (strict Stellar Ed25519 signature verification + replay protection)
app.use('/api/action', requireStellarAuth);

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

async function main(): Promise<void> {
  persistence.setProvider(buildPersistedWorldFile);

  const saved = loadPersistedRealms();
  if (saved && saved.realms.length > 0) {
    for (const savedRealm of saved.realms) {
      restoreRealmFromState(savedRealm);
    }
    if (saved.nextRealmId > nextRealmId) {
      nextRealmId = saved.nextRealmId;
    }
    broadcastRealmsNow(true);
    console.log(
      `[HEX & DAGGER Node] Restored ${realms.size} persisted shard(s) from ${persistence.filePath} (savedAt=${new Date(saved.savedAt).toISOString()})`,
    );
    if (realms.size > 0 && Array.from(realms.values()).every((r) => r.hasCrownWinner())) {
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
      persistence.flushNow();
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
    persistence.flushNow();
  }

  server.listen(PORT, () => {
    const firstRealm = realms.get(1) ?? realms.values().next().value;
    const drand = firstRealm?.getLatestDrand();
    console.log(
      `[HEX & DAGGER Node] Authoritative Multi-Shard World Node listening on http://localhost:${PORT} (WS /ws)`,
    );
    console.log(
      `[HEX & DAGGER Node] ${realms.size}× 16×16 Shards live | drand=${drand?.source ?? 'unknown'} round=#${drand?.round ?? 0} | Groth16 BN254 vkeys preloaded | persistence=${persistence.filePath}`,
    );
  });
}

function shutdown(): void {
  const saved = persistence.flushNow();
  if (saved) {
    console.log(`[HEX & DAGGER Node] Flushed ${realms.size} shard(s) to ${persistence.filePath}`);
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
