import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';
import {
  buildLandDeedMetadata,
  buildRelicMetadata,
  computeLandDeedTokenId,
  createDeterministicFallbackPulse,
  encodeDrandPulseForSoroban,
  encodeVerifyingKeyForSoroban,
  toDataUri,
  type SnarkjsVerifyingKey,
} from '@hex-and-dagger/stellar-bridge';
import { verifyOptionalStellarAuth } from './auth.js';
import { ActionError, WorldEngine } from './engine.js';
import { loadVkey, type CircuitName } from './zk.js';

const PORT = Number(process.env.PORT) || 3001;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '2mb' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

let broadcastTimer: ReturnType<typeof setTimeout> | null = null;
let lastBroadcastAt = 0;

function broadcastSnapshotNow(engine: WorldEngine): void {
  if (wss.clients.size === 0) return;
  const payload = JSON.stringify({
    type: 'snapshot',
    data: engine.getSnapshot(),
  });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
  lastBroadcastAt = Date.now();
}

function scheduleBroadcast(engine: WorldEngine): void {
  if (wss.clients.size === 0) return;
  const elapsed = Date.now() - lastBroadcastAt;
  if (elapsed >= 120) {
    if (broadcastTimer) {
      clearTimeout(broadcastTimer);
      broadcastTimer = null;
    }
    broadcastSnapshotNow(engine);
    return;
  }
  if (!broadcastTimer) {
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      broadcastSnapshotNow(engine);
    }, 120 - elapsed);
  }
}

const engine = new WorldEngine(() => scheduleBroadcast(engine));

type ActionHandler = (body: Record<string, any>) => Promise<unknown> | unknown;

const ACTION_HANDLERS: Record<string, ActionHandler> = {
  register: (body) => engine.register(body as Parameters<WorldEngine['register']>[0]),
  'claim-stronghold': (body) =>
    engine.claimStronghold(body as Parameters<WorldEngine['claimStronghold']>[0]),
  'upgrade-structure': (body) =>
    engine.upgradeStructure(body as Parameters<WorldEngine['upgradeStructure']>[0]),
  recruit: (body) => engine.recruit(body as Parameters<WorldEngine['recruit']>[0]),
  harvest: (body) => engine.harvest(body as Parameters<WorldEngine['harvest']>[0]),
  'commit-garrison': (body) =>
    engine.commitGarrison(body as Parameters<WorldEngine['commitGarrison']>[0]),
  'request-scout': (body) =>
    engine.requestScout(body as Parameters<WorldEngine['requestScout']>[0]),
  'respond-scout': (body) =>
    engine.respondScout(body as Parameters<WorldEngine['respondScout']>[0]),
  'launch-stealth-march': (body) =>
    engine.launchStealthMarch(body as Parameters<WorldEngine['launchStealthMarch']>[0]),
  'reveal-march': (body) => engine.revealMarch(body as Parameters<WorldEngine['revealMarch']>[0]),
  'resolve-battle': (body) =>
    engine.resolveBattle(body as Parameters<WorldEngine['resolveBattle']>[0]),
  'claim-rift-collapse': (body) =>
    engine.claimRiftCollapse(body as Parameters<WorldEngine['claimRiftCollapse']>[0]),
  'spawn-rift': () => engine.spawnRiftNow(),
  'create-warband': (body) =>
    engine.createWarband(body as Parameters<WorldEngine['createWarband']>[0]),
  'join-warband': (body) => engine.joinWarband(body as Parameters<WorldEngine['joinWarband']>[0]),
  'sign-treaty': (body) => engine.signTreaty(body as Parameters<WorldEngine['signTreaty']>[0]),
  'post-bounty': (body) => engine.postBounty(body as Parameters<WorldEngine['postBounty']>[0]),
  'claim-bounty': (body) => engine.claimBounty(body as Parameters<WorldEngine['claimBounty']>[0]),
  'equip-relic': (body) => engine.equipRelic(body as Parameters<WorldEngine['equipRelic']>[0]),
};

async function dispatchAction(
  actionName: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const handler = ACTION_HANDLERS[actionName];
  if (!handler) {
    throw new ActionError(`Unknown action: ${actionName}`, 404);
  }
  return handler(payload);
}

const ALLOWED_CIRCUIT_ARTIFACTS = new Set([
  'garrison_commit.wasm',
  'garrison_commit_final.zkey',
  'scout_response.wasm',
  'scout_response_final.zkey',
  'stealth_march.wasm',
  'stealth_march_final.zkey',
]);
const circuitArtifactBase64Cache = new Map<string, string>();
const webCircuitsDir = path.resolve(__dirname, '../../web/public/circuits');

function getCircuitArtifactBase64(filename: string): string | null {
  if (!ALLOWED_CIRCUIT_ARTIFACTS.has(filename)) return null;
  const cached = circuitArtifactBase64Cache.get(filename);
  if (cached) return cached;
  const fullPath = path.join(webCircuitsDir, filename);
  if (!fs.existsSync(fullPath)) return null;
  const b64 = fs.readFileSync(fullPath).toString('base64');
  circuitArtifactBase64Cache.set(filename, b64);
  return b64;
}

wss.on('connection', (ws) => {
  ws.send(
    JSON.stringify({
      type: 'snapshot',
      data: engine.getSnapshot(),
    }),
  );

  ws.on('message', async (raw) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw.toString()) as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg?.type === 'circuit_artifact') {
      const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
      const filename = typeof msg.filename === 'string' ? msg.filename : '';
      const base64 = getCircuitArtifactBase64(filename);
      if (ws.readyState === WebSocket.OPEN) {
        if (base64) {
          ws.send(
            JSON.stringify({
              type: 'circuit_artifact_result',
              requestId,
              ok: true,
              filename,
              base64,
            }),
          );
        } else {
          ws.send(
            JSON.stringify({
              type: 'circuit_artifact_result',
              requestId,
              ok: false,
              error: `Circuit artifact not found: ${filename}`,
            }),
          );
        }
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

    const sendReply = (reply: Record<string, unknown>) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(reply));
      }
    };

    try {
      const data = await dispatchAction(action, payload);
      sendReply({
        type: 'action_result',
        requestId,
        ok: true,
        data,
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

// Public read endpoints
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    realmId: 1,
    serverTime: Date.now(),
    latestDrand: engine.getLatestDrand(),
  });
});

app.get('/api/realm', (_req, res) => {
  res.json(engine.getSnapshot());
});

app.get('/api/events', (req, res) => {
  const since = Number(req.query.since) || 0;
  res.json({ events: engine.getEventsSince(since) });
});

// Stellar Standards endpoints (SEP-50 v0.2.0 metadata + Soroban CAP-59/CAP-74 payloads)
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

let cachedSorobanVkeys: Record<CircuitName, EncodedSorobanVkey> | null = null;

function getEncodedSorobanVkeys(): Record<CircuitName, EncodedSorobanVkey> {
  if (cachedSorobanVkeys) return cachedSorobanVkeys;
  const out = {} as Record<CircuitName, EncodedSorobanVkey>;
  for (const name of CIRCUIT_NAMES) {
    const rawVk = loadVkey(name) as unknown as SnarkjsVerifyingKey;
    const encoded = encodeVerifyingKeyForSoroban(rawVk);
    out[name] = {
      protocol: encoded.protocol,
      curve: encoded.curve,
      nPublic: encoded.nPublic,
      alpha: encoded.alpha.hex,
      beta: encoded.beta.hex,
      gamma: encoded.gamma.hex,
      delta: encoded.delta.hex,
      ic: encoded.ic.map((pt) => pt.hex),
    };
  }
  cachedSorobanVkeys = out;
  return out;
}

app.get('/api/sep50/deed/:q/:r', (req, res) => {
  const q = Number(req.params.q);
  const r = Number(req.params.r);
  const snapshot = engine.getSnapshot();
  if (
    !Number.isInteger(q) ||
    !Number.isInteger(r) ||
    q < 0 ||
    q >= snapshot.gridSize ||
    r < 0 ||
    r >= snapshot.gridSize
  ) {
    res.status(400).json({ ok: false, error: `Coordinates (${req.params.q}, ${req.params.r}) out of bounds` });
    return;
  }
  const tile = snapshot.tiles.find((t) => t.q === q && t.r === r);
  if (!tile) {
    res.status(404).json({ ok: false, error: `Tile (${q}, ${r}) not found` });
    return;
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
    res.json({
      tokenId,
      dataUri: toDataUri(metadata),
      metadata,
    });
    return;
  }
  res.json(metadata);
});

app.get('/api/sep50/relic/:tokenId', (req, res) => {
  const tokenId = Number(req.params.tokenId);
  if (!Number.isInteger(tokenId) || tokenId <= 0) {
    res.status(400).json({ ok: false, error: `Invalid relic tokenId: ${req.params.tokenId}` });
    return;
  }
  const snapshot = engine.getSnapshot();
  const relic = snapshot.relics.find((item) => item.tokenId === tokenId);
  if (!relic) {
    res.status(404).json({ ok: false, error: `Relic NFT #${tokenId} not found` });
    return;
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
    res.json({
      tokenId: relic.tokenId,
      dataUri: toDataUri(metadata),
      metadata,
    });
    return;
  }
  res.json(metadata);
});

app.get(
  '/api/soroban/drand',
  wrap(async () => {
    const latest = engine.getLatestDrand();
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

// Authenticated action endpoints (optional Stellar Ed25519 signature verification)
app.use('/api/action', verifyOptionalStellarAuth);

app.post(
  '/api/action/:name',
  wrap((req) => dispatchAction(String(req.params.name), (req.body ?? {}) as Record<string, unknown>)),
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
  await engine.init();
  server.listen(PORT, () => {
    const drand = engine.getLatestDrand();
    console.log(
      `[HEX & DAGGER Node] Authoritative World Node listening on http://localhost:${PORT} (WS /ws)`,
    );
    console.log(
      `[HEX & DAGGER Node] drand=${drand.source} round=#${drand.round} | Groth16 BN254 vkeys preloaded`,
    );
  });
}

function shutdown(): void {
  engine.stop();
  if (broadcastTimer) clearTimeout(broadcastTimer);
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
