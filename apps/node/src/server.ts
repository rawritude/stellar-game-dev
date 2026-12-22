import http from 'node:http';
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

wss.on('connection', (ws) => {
  ws.send(
    JSON.stringify({
      type: 'snapshot',
      data: engine.getSnapshot(),
    }),
  );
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

app.post('/api/action/register', wrap((req) => engine.register(req.body)));
app.post('/api/action/claim-stronghold', wrap((req) => engine.claimStronghold(req.body)));
app.post('/api/action/upgrade-structure', wrap((req) => engine.upgradeStructure(req.body)));
app.post('/api/action/recruit', wrap((req) => engine.recruit(req.body)));
app.post('/api/action/harvest', wrap((req) => engine.harvest(req.body)));
app.post('/api/action/commit-garrison', wrap((req) => engine.commitGarrison(req.body)));
app.post('/api/action/request-scout', wrap((req) => engine.requestScout(req.body)));
app.post('/api/action/respond-scout', wrap((req) => engine.respondScout(req.body)));
app.post('/api/action/launch-stealth-march', wrap((req) => engine.launchStealthMarch(req.body)));
app.post('/api/action/reveal-march', wrap((req) => engine.revealMarch(req.body)));
app.post('/api/action/resolve-battle', wrap((req) => engine.resolveBattle(req.body)));
app.post('/api/action/claim-rift-collapse', wrap((req) => engine.claimRiftCollapse(req.body)));
app.post('/api/action/spawn-rift', wrap(() => engine.spawnRiftNow()));
app.post('/api/action/create-warband', wrap((req) => engine.createWarband(req.body)));
app.post('/api/action/join-warband', wrap((req) => engine.joinWarband(req.body)));
app.post('/api/action/sign-treaty', wrap((req) => engine.signTreaty(req.body)));
app.post('/api/action/post-bounty', wrap((req) => engine.postBounty(req.body)));
app.post('/api/action/claim-bounty', wrap((req) => engine.claimBounty(req.body)));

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
