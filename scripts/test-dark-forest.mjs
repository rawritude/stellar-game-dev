#!/usr/bin/env node
/**
 * HEX & DAGGER — Automated Dark Forest Fog-of-War, 24x24 Frontier & Scale Regression Suite
 *
 * Runs 10 end-to-end checks against a live World Node (spawning a fresh 24x24 Frontier shard):
 *   1. Zero-Leak Sparse Fog & Endpoints (HTTP realm/events/sep50 deed 403 + silent raw WS)
 *   2. Closed 0g Blind requestScout Oracle & Fogged postBounty (HTTP 400)
 *   3. Scan Energy (12 -> 11 -> 10), Explored Memory (no amnesia) & Rift Seismic Echo
 *   4. Warband Shared Fog Cartography (ally sees new scans, outsider Eve does not)
 *   5. 24x24 Extended Coordinate Groth16 Stealth March (q >= 16 / r >= 16, Num2Bits(5))
 *   6. Spawn Grace Veil Deflection & Offensive Break
 *   7. Simultaneous Siege Self-Battle Fix (back-to-back marches -> reinforced === true)
 *   8. Galaxy Ladder & Paginated Lords API (recommendedRealmId, softCap=24, pagination)
 *   9. Warband Tactical Beacons & Global Expose 15g (Zero-Leak + Cooldown + Secret Redaction)
 *  10. HMAC Cartographer Map Chart Export / Import & Tamper Rejection
 *
 * Usage:
 *   pnpm test:dark-forest
 *   pnpm --filter @hex-and-dagger/node exec tsx ../../scripts/test-dark-forest.mjs
 *   HEX_OBSERVER_KEY=<same as the node> HEX_NODE_URL=http://localhost:3001 node scripts/test-dark-forest.mjs
 */

import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Resolve workspace dependencies from apps/node so this runs from any cwd.
const nodeRequire = createRequire(path.join(ROOT_DIR, 'apps/node/package.json'));
const { Keypair } = nodeRequire('@stellar/stellar-sdk');
const WebSocket = nodeRequire('ws');

const {
  computeHexDistance,
  proveGarrisonCommit,
  proveStealthMarch,
  randomFieldSalt,
} = await import(path.join(ROOT_DIR, 'circuits/prover.mjs'));

const NODE_URL = (process.env.HEX_NODE_URL || 'http://localhost:3001').replace(/\/+$/, '');

// The suite compares what lords see with the real map, so the node must be started with the same key.
const OBSERVER_KEY = process.env.HEX_OBSERVER_KEY ?? '';
if (OBSERVER_KEY.length < 16) {
  console.error('Set HEX_OBSERVER_KEY (16+ characters) here and on the World Node to run this suite.');
  process.exit(1);
}
const WS_URL = NODE_URL.replace(/^http/, 'ws') + '/ws';
const EXPLORE_PACE_MS = 490;
const COMPASS_DIRS = new Set(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
const ECHO_INTENSITIES = new Set(['strong', 'faint']);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function coordKey(q, r) {
  return `${q},${r}`;
}

function totalUnits(squad) {
  if (!squad) return 0;
  return (
    (squad.vanguard ?? 0) +
    (squad.ranger ?? 0) +
    (squad.arcanist ?? 0) +
    (squad.raider ?? 0)
  );
}

// Exact rectangular odd-r offset geometry matching @hex-and-dagger/game-core and stealth_march.circom.
const ODD_R_DIRS_EVEN = [
  [1, 0],
  [-1, 0],
  [0, -1],
  [-1, -1],
  [0, 1],
  [-1, 1],
];
const ODD_R_DIRS_ODD = [
  [1, 0],
  [-1, 0],
  [1, -1],
  [0, -1],
  [1, 1],
  [0, 1],
];

// Note: computeHexDistance from circuits/prover.mjs uses exact odd-r -> axial math.

function hexNeighbors(q, r, gridSize) {
  const dirs = (r & 1) === 0 ? ODD_R_DIRS_EVEN : ODD_R_DIRS_ODD;
  const out = [];
  for (const [dq, dr] of dirs) {
    const nq = q + dq;
    const nr = r + dr;
    if (nq >= 0 && nq < gridSize && nr >= 0 && nr < gridSize) {
      out.push({ q: nq, r: nr });
    }
  }
  return out;
}

const walletsByAddress = new Map();
function makeWallet(label) {
  const kp = Keypair.random();
  const wallet = { kp, address: kp.publicKey(), label };
  walletsByAddress.set(wallet.address, wallet);
  return wallet;
}

function buildSignedRequest(realmId, wallet, body = {}) {
  const fullBody = {
    realmId,
    address: wallet.address,
    ...body,
  };
  const serializedBody = JSON.stringify(fullBody);
  const timestamp = String(Date.now());
  const payload = Buffer.from(`${timestamp}:${serializedBody}`, 'utf8');
  const signature = wallet.kp.sign(payload).toString('base64');
  const headers = {
    'Content-Type': 'application/json',
    'x-stellar-address': wallet.address,
    'x-stellar-timestamp': timestamp,
    'x-stellar-signature': signature,
  };
  return { fullBody, serializedBody, headers };
}

async function signedPost(realmId, wallet, action, body = {}) {
  const req = buildSignedRequest(realmId, wallet, body);
  const res = await fetch(`${NODE_URL}/api/action/${action}`, {
    method: 'POST',
    headers: req.headers,
    body: req.serializedBody,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { res, status: res.status, data };
}

async function signedRealmPost(realmId, wallet, endpoint, body = {}) {
  const req = buildSignedRequest(realmId, wallet, body);
  const res = await fetch(`${NODE_URL}/api/realm/${realmId}/${endpoint}`, {
    method: 'POST',
    headers: req.headers,
    body: req.serializedBody,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { res, status: res.status, data };
}

/** Reads with a wallet's view token, or the whole map with the observer key when `headers` says so. */
async function getJson(urlPath, headers = {}) {
  const res = await fetch(`${NODE_URL}${urlPath}`, { headers });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { res, status: res.status, data };
}

const viewTokens = new Map();
async function viewHeaders(address) {
  if (!viewTokens.has(address)) {
    const res = await signedPost(1, walletsByAddress.get(address), 'view-token');
    assert.equal(res.status, 200, `view-token failed (${res.status}): ${res.data.error}`);
    viewTokens.set(address, res.data.token);
  }
  return { 'x-hex-view-token': viewTokens.get(address) };
}

async function getRealm(realmId, opts = {}) {
  const params = new URLSearchParams({ realmId: String(realmId) });
  if (opts.viewer) params.set('viewer', opts.viewer);
  if (opts.sparse) params.set('sparse', '1');
  const headers = opts.viewer ? await viewHeaders(opts.viewer) : { 'x-hex-observer-key': OBSERVER_KEY };
  const { status, data } = await getJson(`/api/realm?${params.toString()}`, headers);
  assert.equal(status, 200, `GET /api/realm?${params} failed (${status}): ${JSON.stringify(data)}`);
  return data;
}

function getActiveRiftCoords(realm) {
  return new Set(
    (realm.rifts ?? []).filter((rf) => rf.status !== 'collapsed').map((rf) => coordKey(rf.q, rf.r)),
  );
}

function extractEventCoords(payload) {
  if (!payload || typeof payload !== 'object') return [];
  const coords = [];
  if (typeof payload.q === 'number' && typeof payload.r === 'number') {
    coords.push({ q: payload.q, r: payload.r });
  }
  if (typeof payload.targetQ === 'number' && typeof payload.targetR === 'number') {
    coords.push({ q: payload.targetQ, r: payload.targetR });
  }
  if (typeof payload.fromQ === 'number' && typeof payload.fromR === 'number') {
    coords.push({ q: payload.fromQ, r: payload.fromR });
  }
  return coords;
}

function assertValidRiftEcho(riftEcho, contextLabel) {
  if (riftEcho === null) return;
  assert.equal(
    typeof riftEcho,
    'object',
    `${contextLabel}: riftEcho must be null or object, got ${typeof riftEcho}`,
  );
  assert.ok(
    Number.isInteger(riftEcho.distance) && riftEcho.distance >= 1,
    `${contextLabel}: invalid riftEcho.distance=${riftEcho.distance}`,
  );
  assert.ok(
    COMPASS_DIRS.has(riftEcho.direction),
    `${contextLabel}: invalid riftEcho.direction=${riftEcho.direction}`,
  );
  assert.ok(
    ECHO_INTENSITIES.has(riftEcho.intensity),
    `${contextLabel}: invalid riftEcho.intensity=${riftEcho.intensity}`,
  );
}

async function registerLord(realmId, wallet) {
  const reg = await signedPost(realmId, wallet, 'register', {
    callsign: wallet.label,
    isAgent: true,
  });
  assert.equal(reg.status, 200, `register(${wallet.label}) failed (${reg.status}): ${reg.data.error}`);
  return reg.data;
}

async function claimStronghold(realmId, wallet, tile) {
  const squad = { vanguard: 3, ranger: 3, arcanist: 2, raider: 2 };
  const salt = randomFieldSalt();
  const proved = await proveGarrisonCommit({
    ...squad,
    trap: 0,
    salt,
    maxTotalUnits: 10,
  });
  const claim = await signedPost(realmId, wallet, 'claim-stronghold', {
    q: tile.q,
    r: tile.r,
    commitment: proved.commitment,
    threatTier: proved.threatTier,
    proof: proved.proof,
    publicSignals: proved.publicSignals,
    provingMs: proved.proveTimeMs,
  });
  assert.equal(
    claim.status,
    200,
    `claim-stronghold(${wallet.label} @ ${tile.q},${tile.r}) failed (${claim.status}): ${claim.data.error}`,
  );
  return { claim: claim.data, squad, salt, proved };
}

async function launchMarch(realmId, wallet, fromTile, targetTile, squad, maxSquadUnits = 10) {
  const salt = randomFieldSalt();
  const proved = await proveStealthMarch({
    targetQ: targetTile.q,
    targetR: targetTile.r,
    vanguard: squad.vanguard,
    ranger: squad.ranger,
    arcanist: squad.arcanist,
    raider: squad.raider,
    salt,
    originQ: fromTile.q,
    originR: fromTile.r,
    maxRange: 4,
    maxSquadUnits,
  });
  const launch = await signedPost(realmId, wallet, 'launch-stealth-march', {
    fromQ: fromTile.q,
    fromR: fromTile.r,
    marchCommitment: proved.marchCommitment,
    squadSize: proved.squadSize,
    proof: proved.proof,
    publicSignals: proved.publicSignals,
    provingMs: proved.proveTimeMs,
  });
  assert.equal(
    launch.status,
    200,
    `launch-stealth-march(${wallet.label} ${fromTile.q},${fromTile.r}->${targetTile.q},${targetTile.r}) failed (${launch.status}): ${launch.data.error}`,
  );
  return {
    march: launch.data.march,
    targetTile,
    squad,
    salt,
    proved,
  };
}

async function waitAndRevealMarch(realmId, wallet, launched) {
  const waitMs = Math.max(0, launched.march.etaAt - Date.now() + 140);
  if (waitMs > 0) {
    await sleep(waitMs);
  }
  const reveal = await signedPost(realmId, wallet, 'reveal-march', {
    marchId: launched.march.id,
    targetQ: launched.targetTile.q,
    targetR: launched.targetTile.r,
    squad: launched.squad,
    salt: launched.salt,
  });
  assert.equal(
    reveal.status,
    200,
    `reveal-march(${wallet.label} ${launched.march.id}) failed (${reveal.status}): ${reveal.data.error}`,
  );
  return reveal.data;
}

function checkRawWsSilent(waitMs = 600) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    let settled = false;
    const messageTypes = [];

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      finish(null, messageTypes);
    }, waitMs);

    ws.on('error', (err) => finish(err));
    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString());
        if (parsed?.type) messageTypes.push(parsed.type);
        if (parsed?.type === 'snapshot') {
          finish(
            new Error(
              `Raw WebSocket without subscribe leaked a snapshot message (realmId=${parsed.realmId})`,
            ),
          );
        }
      } catch {
        // ignore non-JSON frames
      }
    });
  });
}

function findFrontierNeutralHexes(fullRealm, knownKeys, excludedKeys = new Set(), count = 2) {
  const riftKeys = getActiveRiftCoords(fullRealm);
  const candidates = fullRealm.tiles.filter((tile) => {
    const key = coordKey(tile.q, tile.r);
    if (knownKeys.has(key) || excludedKeys.has(key)) return false;
    if (tile.owner !== null || riftKeys.has(key)) return false;
    return hexNeighbors(tile.q, tile.r, fullRealm.gridSize).some((n) =>
      knownKeys.has(coordKey(n.q, n.r)),
    );
  });

  // Prefer tiles with non-zero neutralGuards so Check #3 deterministically validates no amnesia.
  candidates.sort((a, b) => totalUnits(b.neutralGuards) - totalUnits(a.neutralGuards));
  assert.ok(
    candidates.length >= count,
    `Expected at least ${count} frontier neutral hexes, found ${candidates.length}`,
  );
  return candidates.slice(0, count);
}

function findExtendedCoordPair(fullRealm, reservedKeys) {
  const riftKeys = getActiveRiftCoords(fullRealm);
  const tileMap = new Map(fullRealm.tiles.map((t) => [coordKey(t.q, t.r), t]));
  const openTiles = fullRealm.tiles.filter(
    (t) =>
      t.q >= 17 &&
      t.r >= 17 &&
      t.q + 1 < fullRealm.gridSize &&
      t.owner === null &&
      !riftKeys.has(coordKey(t.q, t.r)) &&
      !reservedKeys.has(coordKey(t.q, t.r)),
  );
  for (const origin of openTiles) {
    const adj = tileMap.get(coordKey(origin.q + 1, origin.r));
    if (
      adj &&
      adj.owner === null &&
      !riftKeys.has(coordKey(adj.q, adj.r)) &&
      !reservedKeys.has(coordKey(adj.q, adj.r)) &&
      computeHexDistance(origin.q, origin.r, adj.q, adj.r) === 1
    ) {
      return { origin, target: adj };
    }
  }
  throw new Error('Could not find an open extended-coord pair (q>=17, r>=17) with adjacent (q+1, r)');
}

function findSpawnVeilAndSiegeTiles(fullRealm, reservedKeys) {
  const riftKeys = getActiveRiftCoords(fullRealm);
  const tileMap = new Map(fullRealm.tiles.map((t) => [coordKey(t.q, t.r), t]));
  const isCleanNeutral = (t) =>
    t && t.owner === null && !riftKeys.has(coordKey(t.q, t.r)) && !reservedKeys.has(coordKey(t.q, t.r));

  const openList = fullRealm.tiles.filter((t) => isCleanNeutral(t));

  for (const atkTile of openList) {
    // Keep Attacker comfortably separated from earlier actors.
    const farFromReserved = Array.from(reservedKeys).every((rk) => {
      const [rq, rr] = rk.split(',').map(Number);
      return computeHexDistance(atkTile.q, atkTile.r, rq, rr) >= 4;
    });
    if (!farFromReserved) continue;

    const defTile = openList.find(
      (cand) =>
        (cand.q !== atkTile.q || cand.r !== atkTile.r) &&
        computeHexDistance(atkTile.q, atkTile.r, cand.q, cand.r) === 2,
    );
    if (!defTile) continue;

    const nearAtk = fullRealm.tiles
      .filter((t) => {
        if (!isCleanNeutral(t)) return false;
        if (coordKey(t.q, t.r) === coordKey(atkTile.q, atkTile.r)) return false;
        if (coordKey(t.q, t.r) === coordKey(defTile.q, defTile.r)) return false;
        const d = computeHexDistance(atkTile.q, atkTile.r, t.q, t.r);
        return d >= 1 && d <= 4;
      })
      .sort((a, b) => {
        const aPeaks = a.biome === 'peaks' ? 1 : 0;
        const bPeaks = b.biome === 'peaks' ? 1 : 0;
        if (aPeaks !== bPeaks) return aPeaks - bPeaks;
        return totalUnits(a.neutralGuards) - totalUnits(b.neutralGuards);
      });

    const weakTile = nearAtk.find((t) => totalUnits(t.neutralGuards) <= 3);
    if (!weakTile) continue;

    const defTarget = hexNeighbors(defTile.q, defTile.r, fullRealm.gridSize)
      .map((n) => tileMap.get(coordKey(n.q, n.r)))
      .find(
        (t) =>
          isCleanNeutral(t) &&
          coordKey(t.q, t.r) !== coordKey(atkTile.q, atkTile.r) &&
          coordKey(t.q, t.r) !== coordKey(weakTile.q, weakTile.r),
      );
    if (!defTarget) continue;

    return { atkTile, defTile, weakTile, defTarget };
  }

  throw new Error('Could not find suitable open tiles for Spawn Grace Veil & Simultaneous Siege tests');
}

async function runSuite() {
  const startedAt = Date.now();
  console.log('========================================================================');
  console.log('  HEX & DAGGER — Dark Forest Fog, 24x24 Frontier & Scale QA Suite');
  console.log(`  Target: ${NODE_URL}`);
  console.log('========================================================================\n');

  const health = await getJson('/api/health');
  assert.equal(health.status, 200, `World Node unreachable at ${NODE_URL}/api/health`);

  const alice = makeWallet('DF-Alice');
  const bob = makeWallet('DF-Bob');
  const eve = makeWallet('DF-Eve');
  const charlie = makeWallet('DF-Charlie');
  const attacker = makeWallet('DF-Attacker');
  const defender = makeWallet('DF-Defender');

  let shardId = 0;
  let aliceTile = null;
  let aliceSnapAfterClaim = null;
  let lastAliceExploreAt = 0;
  let aliceWarbandId = null;

  const results = [];
  async function check(id, name, fn) {
    try {
      const detail = await fn();
      results.push({ id, name, ok: true, detail });
      console.log(`[PASS] ${id}. ${name}${detail ? ` — ${detail}` : ''}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ id, name, ok: false, detail: msg });
      console.log(`[FAIL] ${id}. ${name} — ${msg}`);
    }
  }

  // 1. Zero-Leak Sparse Fog & Endpoints
  await check(1, 'Zero-Leak Sparse Fog & Endpoints (24x24 Frontier)', async () => {
    const spawnRes = await fetch(`${NODE_URL}/api/realms/spawn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Shard DF-QA 24x24', gridSize: 24 }),
    });
    const spawnData = await spawnRes.json();
    assert.equal(
      spawnRes.status,
      200,
      `POST /api/realms/spawn failed (${spawnRes.status}): ${JSON.stringify(spawnData)}`,
    );
    shardId = spawnData.realm.realmId;
    assert.equal(spawnData.realm.gridSize, 24, `Expected gridSize=24, got ${spawnData.realm.gridSize}`);

    await registerLord(shardId, alice);
    await registerLord(shardId, bob);

    const aliceSnap = await getRealm(shardId, { viewer: alice.address, sparse: true });
    assert.equal(aliceSnap.fogMode, true, 'Expected fogMode === true');
    assert.equal(aliceSnap.sparseMode, true, 'Expected sparseMode === true');
    assert.equal(aliceSnap.gridSize, 24, `Expected gridSize === 24, got ${aliceSnap.gridSize}`);
    assert.ok(
      aliceSnap.tiles.length > 0 && aliceSnap.tiles.length < 576,
      `Expected sparse tiles.length in (0, 576), got ${aliceSnap.tiles.length}`,
    );
    const unexploredCount = aliceSnap.tiles.filter((t) => t.visibility === 'unexplored').length;
    assert.equal(unexploredCount, 0, `Expected 0 unexplored tiles in sparse payload, got ${unexploredCount}`);

    const knownKeys = new Set(aliceSnap.tiles.map((t) => coordKey(t.q, t.r)));
    assert.equal(
      knownKeys.has('0,0'),
      false,
      'Expected distant corner (0,0) to be unexplored for newly registered Alice',
    );

    const eventsRes = await getJson(`/api/events?realmId=${shardId}&viewer=${encodeURIComponent(alice.address)}`, await viewHeaders(alice.address));
    assert.equal(eventsRes.status, 200, `GET /api/events failed (${eventsRes.status})`);
    for (const evt of eventsRes.data.events ?? []) {
      const coords = extractEventCoords(evt.payload);
      if (coords.length > 0) {
        const hasVisible = coords.some(({ q, r }) => knownKeys.has(coordKey(q, r)));
        assert.ok(hasVisible, `Leaked unexplored event coords to Alice: ${JSON.stringify(evt)}`);
      }
      if (evt.payload?.redacted) {
        assert.equal(evt.payload.q, undefined, 'Redacted rumor event leaked q');
        assert.equal(evt.payload.r, undefined, 'Redacted rumor event leaked r');
      }
    }

    const deedRes = await getJson(
      `/api/sep50/deed/0/0?realmId=${shardId}&viewer=${encodeURIComponent(alice.address)}`,
      await viewHeaders(alice.address),
    );
    assert.equal(
      deedRes.status,
      403,
      `Expected HTTP 403 for unexplored SEP-50 deed (0,0), got ${deedRes.status}`,
    );

    const wsTypes = await checkRawWsSilent(600);
    assert.equal(wsTypes.includes('snapshot'), false, 'Raw WS pushed snapshot without subscribe');

    return `shard #${shardId}, tiles=${aliceSnap.tiles.length}/576, deed=403, wsTypes=[${wsTypes.join(',') || 'none'}]`;
  });

  // 2. Closed 0g Blind requestScout Oracle & Fogged postBounty
  await check(2, 'Closed 0g Blind requestScout Oracle & Fogged postBounty', async () => {
    assert.ok(shardId > 0, 'Shard was not spawned in check #1');
    const aliceSparse = await getRealm(shardId, { viewer: alice.address, sparse: true });
    const riftKeys = getActiveRiftCoords(aliceSparse);
    aliceTile = aliceSparse.tiles.find(
      (t) =>
        t.visibility === 'visible' &&
        t.owner === null &&
        !riftKeys.has(coordKey(t.q, t.r)),
    );
    assert.ok(aliceTile, 'No open visible clearing hex available for Alice Stronghold');

    await claimStronghold(shardId, alice, aliceTile);
    aliceSnapAfterClaim = await getRealm(shardId, { viewer: alice.address, sparse: true });
    const knownKeys = new Set(aliceSnapAfterClaim.tiles.map((t) => coordKey(t.q, t.r)));
    assert.equal(knownKeys.has('0,0'), false, 'Expected (0,0) to remain unexplored after claim');

    const blindScout = await signedPost(shardId, alice, 'request-scout', {
      q: 0,
      r: 0,
      queryType: 0,
      threshold: 1,
      fogView: true,
    });
    assert.equal(
      blindScout.status,
      400,
      `Expected HTTP 400 for blind request-scout on (0,0), got ${blindScout.status}: ${JSON.stringify(blindScout.data)}`,
    );
    assert.match(
      String(blindScout.data.error ?? ''),
      /Explore this hex through the mist before scouting it/i,
      `Unexpected blind scout error: "${blindScout.data.error}"`,
    );

    const blindBounty = await signedPost(shardId, alice, 'post-bounty', {
      kind: 'scout_tile',
      targetQ: 0,
      targetR: 0,
      rewardGold: 10,
      fogView: true,
    });
    assert.equal(
      blindBounty.status,
      400,
      `Expected HTTP 400 for fogged post-bounty on (0,0), got ${blindBounty.status}: ${JSON.stringify(blindBounty.data)}`,
    );

    return `Alice keep=(${aliceTile.q},${aliceTile.r}), request-scout=400, post-bounty=400`;
  });

  // 3. Scan Energy, Explored Memory (No Amnesia) & Rift Seismic Echo
  await check(3, 'Scan Energy (12->11->10), Explored Memory & Rift Seismic Echo', async () => {
    assert.ok(aliceTile && aliceSnapAfterClaim, 'Alice Stronghold not claimed in check #2');
    const fullRealm = await getRealm(shardId);
    const knownKeys = new Set(aliceSnapAfterClaim.tiles.map((t) => coordKey(t.q, t.r)));
    const targets = findFrontierNeutralHexes(fullRealm, knownKeys, new Set(), 2);
    const expectedGuards0 = totalUnits(targets[0].neutralGuards);
    assert.ok(expectedGuards0 > 0, 'Expected selected neutral frontier tile to have non-zero neutralGuards');

    const scan1 = await signedPost(shardId, alice, 'explore-tile', {
      q: targets[0].q,
      r: targets[0].r,
      sparse: true,
    });
    lastAliceExploreAt = Date.now();
    assert.equal(scan1.status, 200, `explore-tile #1 failed (${scan1.status}): ${scan1.data.error}`);
    assert.equal(scan1.data.newlyExplored, true, 'Expected scan #1 newlyExplored=true');
    assert.equal(scan1.data.scanEnergy, 11, `Expected scanEnergy 12->11, got ${scan1.data.scanEnergy}`);
    assertValidRiftEcho(scan1.data.riftEcho, 'scan #1');

    await sleep(EXPLORE_PACE_MS);

    const scan2 = await signedPost(shardId, alice, 'explore-tile', {
      q: targets[1].q,
      r: targets[1].r,
      sparse: true,
    });
    lastAliceExploreAt = Date.now();
    assert.equal(scan2.status, 200, `explore-tile #2 failed (${scan2.status}): ${scan2.data.error}`);
    assert.equal(scan2.data.newlyExplored, true, 'Expected scan #2 newlyExplored=true');
    assert.equal(scan2.data.scanEnergy, 10, `Expected scanEnergy 11->10, got ${scan2.data.scanEnergy}`);
    assertValidRiftEcho(scan2.data.riftEcho, 'scan #2');

    const nextSnap = await getRealm(shardId, { viewer: alice.address, sparse: true });
    const remembered = nextSnap.tiles.find((t) => t.q === targets[0].q && t.r === targets[0].r);
    assert.ok(remembered, `Scanned tile (${targets[0].q},${targets[0].r}) missing from sparse snapshot`);
    const rememberedGuards = totalUnits(remembered.neutralGuards);
    assert.equal(
      rememberedGuards,
      expectedGuards0,
      `Expected retained neutralGuards=${expectedGuards0} on explored tile (${targets[0].q},${targets[0].r}), got ${rememberedGuards}`,
    );

    const echoText = scan1.data.riftEcho
      ? `${scan1.data.riftEcho.intensity} ${scan1.data.riftEcho.distance} ${scan1.data.riftEcho.direction}`
      : 'null';
    return `energy=12->${scan1.data.scanEnergy}->${scan2.data.scanEnergy}, guards=${rememberedGuards}, echo1=${echoText}`;
  });

  // 4. Warband Shared Fog Cartography
  await check(4, 'Warband Shared Fog Cartography (ally shares, Eve excluded)', async () => {
    assert.ok(aliceTile, 'Alice Stronghold not claimed');
    await registerLord(shardId, eve);

    const createWb = await signedPost(shardId, alice, 'create-warband', {
      name: 'DF-Cartographers',
    });
    assert.equal(createWb.status, 200, `create-warband failed (${createWb.status}): ${createWb.data.error}`);
    aliceWarbandId = createWb.data.warband.id;

    const fullRealm = await getRealm(shardId);
    const riftKeys = getActiveRiftCoords(fullRealm);
    const bobTile = fullRealm.tiles.find(
      (t) =>
        t.owner === null &&
        !riftKeys.has(coordKey(t.q, t.r)) &&
        computeHexDistance(aliceTile.q, aliceTile.r, t.q, t.r) >= 8,
    );
    assert.ok(bobTile, 'No distant open tile available for Bob Stronghold');

    await claimStronghold(shardId, bob, bobTile);
    const joinWb = await signedPost(shardId, bob, 'join-warband', {
      warbandId: aliceWarbandId,
    });
    assert.equal(joinWb.status, 200, `join-warband failed (${joinWb.status}): ${joinWb.data.error}`);

    const aliceSnap = await getRealm(shardId, { viewer: alice.address, sparse: true });
    const bobSnapBefore = await getRealm(shardId, { viewer: bob.address, sparse: true });
    const eveSnapBefore = await getRealm(shardId, { viewer: eve.address, sparse: true });

    const aliceKnown = new Set(aliceSnap.tiles.map((t) => coordKey(t.q, t.r)));
    const bobKnownBefore = new Set(bobSnapBefore.tiles.map((t) => coordKey(t.q, t.r)));
    const eveKnownBefore = new Set(eveSnapBefore.tiles.map((t) => coordKey(t.q, t.r)));
    const excludeKeys = new Set([...bobKnownBefore, ...eveKnownBefore]);

    const sharedTargets = findFrontierNeutralHexes(fullRealm, aliceKnown, excludeKeys, 2);

    const sinceLast = Date.now() - lastAliceExploreAt;
    if (sinceLast < EXPLORE_PACE_MS) {
      await sleep(EXPLORE_PACE_MS - sinceLast);
    }

    const s1 = await signedPost(shardId, alice, 'explore-tile', {
      q: sharedTargets[0].q,
      r: sharedTargets[0].r,
      sparse: true,
    });
    lastAliceExploreAt = Date.now();
    assert.equal(s1.status, 200, `Warband scan #1 failed (${s1.status}): ${s1.data.error}`);

    await sleep(EXPLORE_PACE_MS);

    const s2 = await signedPost(shardId, alice, 'explore-tile', {
      q: sharedTargets[1].q,
      r: sharedTargets[1].r,
      sparse: true,
    });
    lastAliceExploreAt = Date.now();
    assert.equal(s2.status, 200, `Warband scan #2 failed (${s2.status}): ${s2.data.error}`);

    const bobSnapAfter = await getRealm(shardId, { viewer: bob.address, sparse: true });
    const eveSnapAfter = await getRealm(shardId, { viewer: eve.address, sparse: true });
    const bobKeysAfter = new Set(bobSnapAfter.tiles.map((t) => coordKey(t.q, t.r)));
    const eveKeysAfter = new Set(eveSnapAfter.tiles.map((t) => coordKey(t.q, t.r)));

    for (const target of sharedTargets) {
      const k = coordKey(target.q, target.r);
      assert.equal(bobKeysAfter.has(k), true, `Expected ally Bob to immediately see shared hex (${k})`);
      assert.equal(eveKeysAfter.has(k), false, `Expected outsider Eve NOT to see Alice hex (${k})`);
    }

    return `shared=[(${sharedTargets[0].q},${sharedTargets[0].r}),(${sharedTargets[1].q},${sharedTargets[1].r})] -> Bob=YES, Eve=NO`;
  });

  // 5. 24x24 Extended Coordinate Groth16 Stealth March (q >= 17, r >= 17)
  await check(5, '24x24 Extended Coord Groth16 Stealth March (q>=17, r>=17)', async () => {
    const fullRealm = await getRealm(shardId);
    const reserved = new Set(
      fullRealm.tiles.filter((t) => t.owner !== null).map((t) => coordKey(t.q, t.r)),
    );
    const { origin, target } = findExtendedCoordPair(fullRealm, reserved);

    await registerLord(shardId, charlie);
    await claimStronghold(shardId, charlie, origin);

    const launched = await launchMarch(
      shardId,
      charlie,
      origin,
      target,
      { vanguard: 1, ranger: 1, arcanist: 0, raider: 0 },
      10,
    );
    const revealed = await waitAndRevealMarch(shardId, charlie, launched);
    assert.equal(revealed.march.revealedTargetQ, target.q, 'Unexpected revealedTargetQ');
    assert.equal(revealed.march.revealedTargetR, target.r, 'Unexpected revealedTargetR');
    assert.equal(revealed.march.status, 'resolved', `Expected resolved march, got ${revealed.march.status}`);

    return `(${origin.q},${origin.r})->(${target.q},${target.r}) Groth16 Num2Bits(5) verified`;
  });

  // Pre-launch Check #6 & #7 actors cleanly so Check #6 offensive break + Check #7 double siege overlap ETA waits.
  let siegePlan = null;
  let defOffensiveLaunchPromise = null;

  // 6. Spawn Grace Veil Deflection & Offensive Break
  await check(6, 'Spawn Grace Veil Deflection & Offensive Break', async () => {
    const fullRealm = await getRealm(shardId);
    const reserved = new Set(
      fullRealm.tiles.filter((t) => t.owner !== null).map((t) => coordKey(t.q, t.r)),
    );
    siegePlan = findSpawnVeilAndSiegeTiles(fullRealm, reserved);
    const { atkTile, defTile, defTarget } = siegePlan;

    await registerLord(shardId, attacker);
    await registerLord(shardId, defender);
    await claimStronghold(shardId, attacker, atkTile);
    const defClaim = await claimStronghold(shardId, defender, defTile);
    assert.ok(
      typeof defClaim.claim.tile.spawnShieldUntil === 'number' &&
        defClaim.claim.tile.spawnShieldUntil > Date.now(),
      'Expected Defender Stronghold to receive active spawnShieldUntil on claim',
    );

    const atkAtDef = await launchMarch(
      shardId,
      attacker,
      atkTile,
      defTile,
      { vanguard: 1, ranger: 0, arcanist: 0, raider: 0 },
      10,
    );
    const veilReveal = await waitAndRevealMarch(shardId, attacker, atkAtDef);
    assert.equal(
      veilReveal.deflectedBySpawnVeil,
      true,
      `Expected deflectedBySpawnVeil=true, got ${JSON.stringify(veilReveal.deflectedBySpawnVeil)}`,
    );

    const afterDeflect = await getRealm(shardId);
    const defNow = afterDeflect.tiles.find((t) => t.q === defTile.q && t.r === defTile.r);
    const atkNow = afterDeflect.tiles.find((t) => t.q === atkTile.q && t.r === atkTile.r);
    assert.equal(defNow.owner, defender.address, 'Defender must still own Stronghold after veil deflection');
    assert.equal(defNow.reserveUnits, 10, `Expected Defender reserve=10, got ${defNow.reserveUnits}`);
    assert.equal(atkNow.reserveUnits, 10, `Expected Attacker bounced back to 10, got ${atkNow.reserveUnits}`);

    // Wave 20 Spawn Grace Veil rule: peaceful neutral expansion preserves Defender's Spawn Veil.
    const defNeutral = await launchMarch(
      shardId,
      defender,
      defTile,
      defTarget,
      { vanguard: 1, ranger: 0, arcanist: 0, raider: 0 },
      10,
    );
    const defNeutralReveal = await waitAndRevealMarch(shardId, defender, defNeutral);
    assert.equal(defNeutralReveal.march.status, 'resolved', 'Expected Defender neutral march resolved');

    const afterNeutral = await getRealm(shardId);
    const defAfterNeutral = afterNeutral.tiles.find((t) => t.q === defTile.q && t.r === defTile.r);
    const shieldPreserved =
      typeof defAfterNeutral.spawnShieldUntil === 'number' && defAfterNeutral.spawnShieldUntil > Date.now();
    assert.equal(
      shieldPreserved,
      true,
      `Expected Defender spawnShieldUntil preserved after neutral expansion, got ${defAfterNeutral.spawnShieldUntil}`,
    );

    // Now Defender launches & reveals a hostile PvP march against Attacker -> clears Defender's own spawnShieldUntil!
    const defOffensive = await launchMarch(
      shardId,
      defender,
      defTile,
      atkTile,
      { vanguard: 1, ranger: 0, arcanist: 0, raider: 0 },
      defAfterNeutral.reserveUnits,
    );
    defOffensiveLaunchPromise = defOffensive;
    const defReveal = await waitAndRevealMarch(shardId, defender, defOffensive);
    assert.ok(
      defReveal.march.status === 'resolved' || defReveal.march.status === 'awaiting_defender_reveal',
      `Expected Defender offensive PvP march resolved or awaiting_defender_reveal, got ${defReveal.march.status}`,
    );

    const afterBreak = await getRealm(shardId);
    const defBroken = afterBreak.tiles.find((t) => t.q === defTile.q && t.r === defTile.r);
    const shieldStillActive =
      typeof defBroken.spawnShieldUntil === 'number' && defBroken.spawnShieldUntil > Date.now();
    assert.equal(
      shieldStillActive,
      false,
      `Expected Defender spawnShieldUntil cleared after PvP reveal, got ${defBroken.spawnShieldUntil}`,
    );

    return `deflected=true (def=${defNow.reserveUnits}, atk=${atkNow.reserveUnits}), neutral preserved veil, PvP break cleared shield`;
  });

  // 7. Simultaneous Siege Self-Battle Fix
  await check(7, 'Simultaneous Siege Self-Battle Fix (reinforced === true)', async () => {
    assert.ok(siegePlan, 'Siege plan not initialized in check #6');
    const { atkTile, weakTile } = siegePlan;
    const preSiegeRealm = await getRealm(shardId);
    const atkLive = preSiegeRealm.tiles.find((t) => t.q === atkTile.q && t.r === atkTile.r);
    const atkReserve = atkLive?.reserveUnits ?? 10;
    assert.ok(atkReserve >= 8, `Expected Attacker reserve >= 8 before Check #7, got ${atkReserve}`);

    const march1 = await launchMarch(
      shardId,
      attacker,
      atkTile,
      weakTile,
      { vanguard: 3, ranger: 2, arcanist: 1, raider: 0 },
      atkReserve,
    );
    await sleep(1000);
    const march2 = await launchMarch(
      shardId,
      attacker,
      atkTile,
      weakTile,
      { vanguard: 1, ranger: 1, arcanist: 0, raider: 0 },
      atkReserve - 6,
    );

    const reveal1 = await waitAndRevealMarch(shardId, attacker, march1);
    assert.equal(
      reveal1.tile?.owner,
      attacker.address,
      `Expected march #1 to capture neutral hex (${weakTile.q},${weakTile.r}), got owner=${reveal1.tile?.owner}`,
    );
    const reserveAfterCapture = reveal1.tile.reserveUnits;

    const reveal2 = await waitAndRevealMarch(shardId, attacker, march2);
    assert.equal(
      reveal2.reinforced,
      true,
      `Expected march #2 reinforced === true (no self-battle), got ${JSON.stringify({ reinforced: reveal2.reinforced, combat: reveal2.combat })}`,
    );
    assert.equal(reveal2.addedUnits, 2, `Expected addedUnits=2, got ${reveal2.addedUnits}`);
    assert.equal(
      reveal2.newReserve,
      reserveAfterCapture + 2,
      `Expected zero self-battle damage (${reserveAfterCapture} + 2), got ${reveal2.newReserve}`,
    );

    return `captured(${weakTile.q},${weakTile.r}) reserve=${reserveAfterCapture} -> reinforced +2 -> ${reveal2.newReserve}`;
  });

  // 8. Galaxy Ladder & Paginated Lords API
  await check(8, 'Galaxy Ladder & Paginated Lords API', async () => {
    const ladderPage = await getJson('/api/ladder?limit=10&offset=0');
    assert.equal(ladderPage.status, 200, `GET /api/ladder failed (${ladderPage.status})`);
    assert.equal(ladderPage.data.ok, true, 'Expected ladder ok=true');
    assert.ok(Array.isArray(ladderPage.data.entries), 'Expected ladder entries array');
    assert.ok(ladderPage.data.entries.length <= 10, `Expected <= 10 entries, got ${ladderPage.data.entries.length}`);
    assert.equal(ladderPage.data.limit, 10, 'Expected limit=10');
    assert.equal(ladderPage.data.offset, 0, 'Expected offset=0');
    assert.ok(ladderPage.data.total >= 4, `Expected ladder total >= 4, got ${ladderPage.data.total}`);
    ladderPage.data.entries.forEach((entry, idx) => {
      assert.equal(entry.rank, idx + 1, `Expected rank ${idx + 1}, got ${entry.rank}`);
    });

    const ladderSearch = await getJson('/api/ladder?search=Alice');
    assert.equal(ladderSearch.status, 200, `GET /api/ladder?search=Alice failed (${ladderSearch.status})`);
    assert.ok(
      ladderSearch.data.total >= 1 &&
        ladderSearch.data.entries.some((e) => String(e.callsign).toLowerCase().includes('alice')),
      `Expected Alice in ladder search results: ${JSON.stringify(ladderSearch.data)}`,
    );

    const lordsPage = await getJson(`/api/lords?realmId=${shardId}&limit=5`);
    assert.equal(lordsPage.status, 200, `GET /api/lords failed (${lordsPage.status})`);
    assert.equal(lordsPage.data.lords.length, 5, `Expected 5 lords on page, got ${lordsPage.data.lords.length}`);
    assert.ok(lordsPage.data.total >= 6, `Expected shard lords total >= 6, got ${lordsPage.data.total}`);
    assert.equal(lordsPage.data.limit, 5, 'Expected lords limit=5');

    const realmsRes = await getJson('/api/realms');
    assert.equal(realmsRes.status, 200, `GET /api/realms failed (${realmsRes.status})`);
    assert.equal(typeof realmsRes.data.recommendedRealmId, 'number', 'Expected numeric recommendedRealmId');
    assert.equal(realmsRes.data.softCap, 24, `Expected softCap=24, got ${realmsRes.data.softCap}`);
    assert.ok(
      realmsRes.data.realms.some((r) => r.realmId === realmsRes.data.recommendedRealmId),
      `recommendedRealmId=${realmsRes.data.recommendedRealmId} not present in realms list`,
    );

    return `ladder=${ladderPage.data.total}, searchAlice=${ladderSearch.data.total}, lords=${lordsPage.data.lords.length}/${lordsPage.data.total}, recShard=#${realmsRes.data.recommendedRealmId}, softCap=${realmsRes.data.softCap}`;
  });

  // 9. Warband Tactical Beacons & Global Expose 15g (Zero-Leak + Cooldown + Secret Redaction)
  await check(9, 'Warband Tactical Beacons & Global Expose 15g (Zero-Leak + Cooldown)', async () => {
    assert.ok(aliceTile, 'Alice Stronghold not claimed');
    const aliceSnapBefore = await getRealm(shardId, { viewer: alice.address, sparse: true });
    const eveSnapBefore = await getRealm(shardId, { viewer: eve.address, sparse: true });
    const aliceKnown = new Set(aliceSnapBefore.tiles.map((t) => coordKey(t.q, t.r)));
    const eveKnownBefore = new Set(eveSnapBefore.tiles.map((t) => coordKey(t.q, t.r)));

    // 9a: Alice places a 'rally' beacon on her Keep -> Warband ally Bob sees it, rival Eve does NOT
    const placeRes = await signedRealmPost(shardId, alice, 'beacon', {
      q: aliceTile.q,
      r: aliceTile.r,
      kind: 'rally',
      note: 'Hold the Keep',
      fogView: true,
      sparse: true,
    });
    assert.equal(placeRes.status, 200, `POST /beacon failed (${placeRes.status}): ${JSON.stringify(placeRes.data)}`);
    assert.equal(placeRes.data.ok, true, 'Expected beacon ok=true');
    const placedBeaconId = placeRes.data.beacon?.id;
    assert.ok(placedBeaconId, 'Expected placed beacon id');

    const bobSnap = await getRealm(shardId, { viewer: bob.address, sparse: true });
    const bobSeesBeacon = (bobSnap.beacons ?? []).some(
      (b) => b.id === placedBeaconId && b.q === aliceTile.q && b.r === aliceTile.r && b.kind === 'rally',
    );
    assert.equal(bobSeesBeacon, true, `Expected Warband ally Bob to see Alice beacon ${placedBeaconId}`);

    const eveBeaconsBefore = eveSnapBefore.beacons ?? [];
    assert.equal(
      eveBeaconsBefore.some((b) => b.id === placedBeaconId),
      false,
      'Eve snapshot before beacon unexpectedly contained beacon',
    );
    const eveSnapAfterBeacon = await getRealm(shardId, { viewer: eve.address, sparse: true });
    const eveSeesBeacon = (eveSnapAfterBeacon.beacons ?? []).some((b) => b.id === placedBeaconId);
    assert.equal(eveSeesBeacon, false, `Expected rival Eve NOT to see Alice Warband beacon ${placedBeaconId}`);

    // 9b: Placing a beacon on an unexplored distant hex must be rejected (400)
    const fullRealm = await getRealm(shardId);
    const unexploredForAlice =
      !aliceKnown.has('0,0')
        ? { q: 0, r: 0 }
        : fullRealm.tiles.find((t) => !aliceKnown.has(coordKey(t.q, t.r)));
    assert.ok(unexploredForAlice, 'Could not find an unexplored tile for Alice beacon rejection check');
    const badBeacon = await signedRealmPost(shardId, alice, 'beacon', {
      q: unexploredForAlice.q,
      r: unexploredForAlice.r,
      kind: 'danger',
      fogView: true,
    });
    assert.equal(
      badBeacon.status,
      400,
      `Expected HTTP 400 for beacon on unexplored (${unexploredForAlice.q},${unexploredForAlice.r}), got ${badBeacon.status}: ${JSON.stringify(badBeacon.data)}`,
    );

    // 9c: Alice exposes her Keep (preferring Keep so live ZK garrison secrets are tested; fallback to another Alice-explored hex Eve hasn't seen)
    const aliceKeepKey = coordKey(aliceTile.q, aliceTile.r);
    let exposeTarget = aliceTile;
    if (eveKnownBefore.has(aliceKeepKey)) {
      const alt = aliceSnapBefore.tiles.find((t) => !eveKnownBefore.has(coordKey(t.q, t.r)));
      assert.ok(alt, 'Could not find an Alice-explored tile unseen by Eve for expose test');
      exposeTarget = alt;
    }

    const aliceLiveBefore = aliceSnapBefore.tiles.find(
      (t) => t.q === exposeTarget.q && t.r === exposeTarget.r,
    );
    const goldBefore = aliceSnapBefore.lords[alice.address].gold;
    assert.ok(goldBefore >= 15, `Alice needs >= 15g to expose hex (has ${goldBefore}g)`);

    const exposeRes = await signedRealmPost(shardId, alice, 'expose', {
      q: exposeTarget.q,
      r: exposeTarget.r,
      fogView: true,
      sparse: true,
    });
    assert.equal(exposeRes.status, 200, `POST /expose failed (${exposeRes.status}): ${JSON.stringify(exposeRes.data)}`);
    assert.equal(exposeRes.data.ok, true, 'Expected expose ok=true');
    assert.equal(exposeRes.data.costGold, 15, `Expected costGold=15, got ${exposeRes.data.costGold}`);
    const goldAfter = exposeRes.data.snapshot?.lords?.[alice.address]?.gold;
    assert.equal(goldAfter, goldBefore - 15, `Expected Alice gold ${goldBefore - 15}g after expose, got ${goldAfter}g`);

    // Immediate second expose must hit the 60s cooldown (400)
    const cooldownRes = await signedRealmPost(shardId, alice, 'expose', {
      q: exposeTarget.q,
      r: exposeTarget.r,
      fogView: true,
    });
    assert.equal(
      cooldownRes.status,
      400,
      `Expected HTTP 400 on immediate second expose (cooldown), got ${cooldownRes.status}: ${JSON.stringify(cooldownRes.data)}`,
    );
    assert.match(
      String(cooldownRes.data.error ?? ''),
      /cooldown/i,
      `Expected cooldown error message, got "${cooldownRes.data.error}"`,
    );

    // Rival Eve (who had NOT explored that hex) now sees it as visibility='explored' + in exposedHexes, with secrets strictly redacted
    const eveSnapAfterExpose = await getRealm(shardId, { viewer: eve.address, sparse: true });
    const inExposedList = (eveSnapAfterExpose.exposedHexes ?? []).some(
      (e) => e.q === exposeTarget.q && e.r === exposeTarget.r,
    );
    assert.equal(
      inExposedList,
      true,
      `Expected (${exposeTarget.q},${exposeTarget.r}) in Eve snapshot.exposedHexes`,
    );

    const exposedTile = eveSnapAfterExpose.tiles.find(
      (t) => t.q === exposeTarget.q && t.r === exposeTarget.r,
    );
    assert.ok(exposedTile, `Expected exposed hex (${exposeTarget.q},${exposeTarget.r}) in Eve fog snapshot`);
    assert.equal(exposedTile.visibility, 'explored', `Expected visibility='explored', got ${exposedTile.visibility}`);
    assert.equal(exposedTile.garrisonCommitment, null, 'Exposed tile leaked garrisonCommitment');
    assert.equal(exposedTile.threatTier, 0, 'Exposed tile leaked threatTier');
    assert.equal(exposedTile.reserveUnits, 0, 'Exposed tile leaked reserveUnits');
    assert.equal(exposedTile.structures?.barracks ?? 0, 0, 'Exposed tile leaked structures.barracks');
    assert.equal(exposedTile.structures?.watchtower ?? 0, 0, 'Exposed tile leaked structures.watchtower');
    assert.equal(exposedTile.structures?.vault ?? 0, 0, 'Exposed tile leaked structures.vault');
    assert.deepEqual(exposedTile.recruitQueue, [], 'Exposed tile leaked recruitQueue');
    assert.equal(exposedTile.equippedRelicId, null, 'Exposed tile leaked equippedRelicId');
    if (exposeTarget.q === aliceTile.q && exposeTarget.r === aliceTile.r) {
      assert.equal(exposedTile.owner, alice.address, 'Exposed Keep should show owner');
      assert.ok(
        aliceLiveBefore?.garrisonCommitment !== null && (aliceLiveBefore?.reserveUnits ?? 0) > 0,
        'Expected Alice Keep to have live ZK commitment & reserve units to prove redaction',
      );
    }

    return `beacon(Bob=YES,Eve=NO,unexplored=400), expose(${exposeTarget.q},${exposeTarget.r}, -15g, cd=400, redacted=OK)`;
  });

  // 10. HMAC Cartographer Map Chart Export / Import & Tamper Rejection
  await check(10, 'HMAC Cartographer Map Chart Export / Import & Tamper Rejection', async () => {
    const exportRes = await signedRealmPost(shardId, alice, 'map-export', {});
    assert.equal(
      exportRes.status,
      200,
      `POST /map-export failed (${exportRes.status}): ${JSON.stringify(exportRes.data)}`,
    );
    const chart = exportRes.data.chart;
    assert.ok(chart && typeof chart === 'object', 'Expected chart object from map-export');
    assert.equal(chart.version, 1, `Expected chart.version=1, got ${chart.version}`);
    assert.equal(chart.realmId, shardId, `Expected chart.realmId=${shardId}, got ${chart.realmId}`);
    assert.ok(Array.isArray(chart.coords) && chart.coords.length > 0, 'Expected non-empty chart.coords');
    assert.match(String(chart.signature ?? ''), /^[0-9a-f]{64}$/i, 'Expected 64-char hex HMAC signature');

    // Tamper with chart.coords (append an unseen valid coordinate inside 0..23) -> MUST fail 400
    const chartCoordSet = new Set(chart.coords.map(([q, r]) => coordKey(q, r)));
    let fakeCoord = [0, 0];
    if (chartCoordSet.has('0,0')) {
      outer: for (let q = 0; q < 24; q++) {
        for (let r = 0; r < 24; r++) {
          if (!chartCoordSet.has(coordKey(q, r))) {
            fakeCoord = [q, r];
            break outer;
          }
        }
      }
    }
    const tamperedChart = {
      ...chart,
      coords: [...chart.coords, fakeCoord],
    };
    const tamperRes = await signedRealmPost(shardId, eve, 'map-import', {
      chart: tamperedChart,
      fogView: true,
      sparse: true,
    });
    assert.equal(
      tamperRes.status,
      400,
      `Expected HTTP 400 for tampered map chart, got ${tamperRes.status}: ${JSON.stringify(tamperRes.data)}`,
    );
    assert.match(
      String(tamperRes.data.error ?? ''),
      /signature|tamper/i,
      `Expected signature/tamper error message, got "${tamperRes.data.error}"`,
    );

    // Import unmodified valid chart as Eve -> HTTP 200, importedCount > 0, 0 scan energy spent
    const eveBefore = await getRealm(shardId, { viewer: eve.address, sparse: true });
    const eveEnergyBefore = eveBefore.lords[eve.address]?.scanEnergy;
    const importRes = await signedRealmPost(shardId, eve, 'map-import', {
      chart,
      fogView: true,
      sparse: true,
    });
    assert.equal(
      importRes.status,
      200,
      `POST /map-import failed (${importRes.status}): ${JSON.stringify(importRes.data)}`,
    );
    assert.equal(importRes.data.ok, true, 'Expected map-import ok=true');
    assert.ok(
      Number.isInteger(importRes.data.importedCount) && importRes.data.importedCount > 0,
      `Expected importedCount > 0, got ${importRes.data.importedCount}`,
    );

    const eveAfter = await getRealm(shardId, { viewer: eve.address, sparse: true });
    const eveKeysAfter = new Set(eveAfter.tiles.map((t) => coordKey(t.q, t.r)));
    for (const [q, r] of chart.coords) {
      assert.equal(
        eveKeysAfter.has(coordKey(q, r)),
        true,
        `Expected Eve snapshot to include imported coord (${q},${r})`,
      );
    }
    const eveEnergyAfter = eveAfter.lords[eve.address]?.scanEnergy;
    if (typeof eveEnergyBefore === 'number' && typeof eveEnergyAfter === 'number') {
      assert.equal(
        eveEnergyAfter,
        eveEnergyBefore,
        `Expected 0 scan energy spent on map-import (${eveEnergyBefore} -> ${eveEnergyAfter})`,
      );
    }

    return `coords=${chart.coords.length}, tampered=400, imported=${importRes.data.importedCount}, scanEnergy=${eveEnergyBefore ?? 'n/a'}->${eveEnergyAfter ?? 'n/a'}`;
  });

  // 11. Every way to read the map must respect the fog, whoever the client claims to be
  await check(11, 'Fog Bypass Attempts (anonymous, spoofed viewer, sockets, events, charts, purses)', async () => {
    // Charlie's Keep was never exposed; Alice's was, by check 9
    const { tiles } = await getRealm(shardId);
    const charlieTile = tiles.find((t) => t.owner === charlie.address && t.isStronghold);
    const charlieKey = coordKey(charlieTile.q, charlieTile.r);
    const seesCharlie = (snap) =>
      snap.tiles.some((t) => t.owner === charlie.address) || snap.recentEvents.some((e) => leaksCharlie(e.payload));
    const leaksCharlie = (payload) => extractEventCoords(payload).some((c) => coordKey(c.q, c.r) === charlieKey);
    const realmUrl = `/api/realm?realmId=${shardId}`;
    const asCharlie = `&viewer=${encodeURIComponent(charlie.address)}`;
    // Mallory shares no Warband or border with Charlie
    const mallory = makeWallet('DF-Mallory');
    await registerLord(shardId, mallory);
    const malloryHeaders = await viewHeaders(mallory.address);

    const anonymous = await getJson(realmUrl);
    assert.equal(anonymous.status, 200);
    assert.equal(anonymous.data.fogMode, true, 'Anonymous view must be fogged');
    assert.equal(seesCharlie(anonymous.data), false, 'Anonymous view leaked Charlie');
    const lit = anonymous.data.tiles.filter((t) => t.visibility !== 'unexplored').length;
    assert.ok(lit < 60, `Anonymous view shows ${lit} of ${anonymous.data.tiles.length} hexes`);
    assert.ok(
      anonymous.data.recentProofs.length > 0 && anonymous.data.recentProofs.every((p) => p.publicSignals.length === 0),
      'Proof signals contain march origins and must be hidden',
    );

    const forged = `${charlie.address}.${Date.now() + 60_000}.${Buffer.alloc(32, 7).toString('base64url')}`;
    const spoofed = await getJson(realmUrl + asCharlie);
    const stolen = await getJson(realmUrl + asCharlie, malloryHeaders);
    const forgedToken = await getJson(realmUrl, { 'x-hex-view-token': forged });
    const badObserver = await getJson(realmUrl, { 'x-hex-observer-key': 'x'.repeat(24) });
    assert.deepEqual(
      [spoofed.status, stolen.status, forgedToken.status, badObserver.status],
      [401, 403, 401, 403],
      'spoofed viewer / other lord\'s token / forged token / wrong observer key',
    );

    const events = await getJson(`/api/events?realmId=${shardId}`);
    assert.equal(events.data.events.some((e) => leaksCharlie(e.payload)), false, 'Anonymous events leaked Charlie');
    const deed = await getJson(`/api/sep50/deed/${charlieTile.q}/${charlieTile.r}?realmId=${shardId}`);
    assert.equal(deed.status, 403, 'Anonymous deed lookup must be refused');

    const lordsUrl = `/api/lords?realmId=${shardId}&search=${charlie.address}`;
    const purse = async (headers) => (await getJson(lordsUrl, headers)).data.lords[0].gold;
    assert.equal(await purse(), 0, 'Anonymous lord search leaked gold');
    assert.equal(await purse(malloryHeaders), 0, 'Rival lord search leaked gold');
    assert.ok((await purse(await viewHeaders(charlie.address))) > 0, 'Charlie must still see their own gold');
    const ladder = await getJson(`/api/ladder?search=${charlie.address}`);
    assert.equal(ladder.data.entries[0].gold, undefined, 'Ladder leaked gold');

    const subscribe = (fields) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(WS_URL);
        const timer = setTimeout(() => reject(new Error('No WebSocket reply to subscribe')), 4000);
        ws.on('error', reject);
        ws.on('open', () => ws.send(JSON.stringify({ type: 'subscribe', realmId: shardId, ...fields })));
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type !== 'snapshot' && msg.type !== 'error') return;
          clearTimeout(timer);
          ws.close();
          resolve(msg);
        });
      });
    const wsSpoof = await subscribe({ viewer: charlie.address });
    assert.deepEqual([wsSpoof.type, wsSpoof.status], ['error', 401], 'WebSocket viewer must be proved');
    const wsAnonymous = await subscribe({});
    assert.equal(seesCharlie(wsAnonymous.data), false, 'Anonymous WebSocket leaked Charlie');
    const wsCharlie = await subscribe({ viewToken: (await viewHeaders(charlie.address))['x-hex-view-token'] });
    assert.ok(seesCharlie(wsCharlie.data), 'Charlie must see their own hexes over WebSocket');

    // Actions used to return the whole map unless the client asked for fog
    const action = await signedPost(shardId, mallory, 'create-warband', { name: 'DF-Moles', fogView: false });
    assert.equal(action.status, 200, action.data.error);
    assert.equal(action.data.snapshot.fogMode, true, 'Action reply must be fogged');
    assert.equal(seesCharlie(action.data.snapshot), false, 'Action reply leaked Charlie');
    const beacon = await signedRealmPost(shardId, mallory, 'beacon?fog=0', {
      q: charlieTile.q, r: charlieTile.r, kind: 'danger', fogView: false,
    });
    assert.equal(beacon.status, 400, 'Beacon on an unexplored hex must fail with fog switched off');

    // A chart of the whole map, signed with the fallback key that used to be in the source
    const coords = Array.from({ length: 576 }, (_, i) => [i % 24, Math.floor(i / 24)]);
    const body = { v: 1, realmId: shardId, seasonNumber: 1, gridSize: 24, exportedBy: mallory.address, coords };
    const oldSecret = createHash('sha256').update('hex-and-dagger-map-chart-v1:local-node-key').digest('hex');
    const { v: version, ...rest } = body;
    const forgedChart = await signedRealmPost(shardId, mallory, 'map-import', {
      chart: { version, ...rest, signature: createHmac('sha256', oldSecret).update(JSON.stringify(body)).digest('hex') },
    });
    assert.equal(forgedChart.status, 400, 'Chart signed with the public key must be refused');

    return `anonymous=${lit}/576 hexes, spoof=401, stolen=403, forged=401, ws=401, deed=403, chart=400`;
  });

  const passed = results.filter((r) => r.ok).length;
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log('\n========================================================================');
  console.log(`  RESULT: ${passed}/${results.length} Dark Forest & Scale Checks PASSED (${elapsedSec}s)`);
  console.log('========================================================================');

  return passed === results.length ? 0 : 1;
}

let exitCode = 1;
try {
  exitCode = await runSuite();
} catch (err) {
  console.error('\n[DARK-FOREST QA SUITE ERROR]', err);
  exitCode = 1;
} finally {
  try {
    await globalThis.curve_bn128?.terminate?.();
  } catch {
    // ignore snarkjs teardown errors
  }
  process.exit(exitCode);
}
