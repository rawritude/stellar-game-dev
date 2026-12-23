#!/usr/bin/env node
/**
 * HEX & DAGGER — Automated Red-Team Anti-Cheat & Playability Exploit Suite
 *
 * Runs 11 real exploit attempts & playability checks against a live World Node:
 *   1. HTTP Address Spoofing (unsigned request acting as victim) -> 401
 *   2. WebSocket Address Spoofing (unsigned WS action acting as victim) -> 401
 *   3. Forged Ed25519 Signature & Exact Signature Replay -> 401 / 401
 *   4. Unilateral Treaty Gold-Drain Attack (two-step consent + refund)
 *   5. Premature reset-season Shard Wipe Attack -> 403
 *   6. Negative / Float / NaN Input Injection & Out-of-Bounds Coords -> 400
 *   7. Self-Bounty Farming & Own-Tile Bounty -> 400 / 403
 *   8. Stealth March Teleport Range Cheat (maxRange=12) & Commitment Replay -> 400 / 409
 *   9. Phantom Units Garrison Commit Cheat (maxTotalUnits > reserveUnits) -> 400
 *  10. Unauthorized On-Chain Relic NFT Minting (testnet-mint-relic) -> 400/403
 *  11. Anti-Soft-Lock Playability (Eliminated Player Rebirth Relief) -> 200
 *
 * Usage:
 *   pnpm --filter @hex-and-dagger/node exec tsx ../../scripts/test-anticheat.mjs
 *   npx tsx scripts/test-anticheat.mjs
 *   node scripts/test-anticheat.mjs
 */

import assert from 'node:assert/strict';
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

const NODE_URL = (process.env.HEX_NODE_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
const REALM_ID = Number(process.env.HEX_REALM_ID) || 1;
const WS_URL = NODE_URL.replace(/^http/, 'ws') + '/ws';

function makeWallet(label) {
  const kp = Keypair.random();
  return { kp, address: kp.publicKey(), label };
}

function buildSignedRequest(wallet, body, opts = {}) {
  const includeRealmId = opts.includeRealmId ?? true;
  const fullBody = includeRealmId
    ? { realmId: REALM_ID, address: wallet.address, ...body }
    : { ...body };
  const serializedBody = JSON.stringify(fullBody);
  const timestamp = opts.timestamp ?? String(Date.now());
  const signer = opts.signer ?? wallet.kp;
  const headerAddress = opts.headerAddress ?? wallet.address;
  const payload = Buffer.from(`${timestamp}:${serializedBody}`, 'utf8');
  const signature = opts.signature ?? signer.sign(payload).toString('base64');
  const headers = {
    'Content-Type': 'application/json',
    'x-stellar-address': headerAddress,
    'x-stellar-timestamp': timestamp,
    'x-stellar-signature': signature,
  };
  return { fullBody, serializedBody, headers, timestamp, signature };
}

async function rawPost(action, serializedBody, headers = { 'Content-Type': 'application/json' }) {
  const res = await fetch(`${NODE_URL}/api/action/${action}`, {
    method: 'POST',
    headers,
    body: serializedBody,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { res, status: res.status, data };
}

async function signedPost(wallet, action, body = {}, opts = {}) {
  const req = buildSignedRequest(wallet, body, opts);
  const result = await rawPost(action, req.serializedBody, req.headers);
  return { ...result, req };
}

async function getRealm(realmId = REALM_ID) {
  const res = await fetch(`${NODE_URL}/api/realm?realmId=${realmId}`);
  const data = await res.json();
  assert.equal(res.status, 200, `GET /api/realm failed (${res.status}): ${JSON.stringify(data)}`);
  return data;
}

function pickOpenTiles(realm, count) {
  const occupiedRifts = new Set(
    realm.rifts.filter((rf) => rf.status !== 'collapsed').map((rf) => `${rf.q},${rf.r}`),
  );
  const open = realm.tiles.filter(
    (t) =>
      t.owner === null &&
      t.q >= 0 &&
      t.q < realm.gridSize &&
      t.r >= 0 &&
      t.r < realm.gridSize &&
      !occupiedRifts.has(`${t.q},${t.r}`),
  );
  assert.ok(
    open.length >= count,
    `Need at least ${count} unowned non-rift tiles on shard #${realm.realmId}, found ${open.length}`,
  );
  return open;
}

async function registerAndClaim(wallet, tile) {
  const reg = await signedPost(wallet, 'register', {
    callsign: wallet.label,
    isAgent: true,
  });
  assert.equal(reg.status, 200, `register(${wallet.label}) failed (${reg.status}): ${reg.data.error}`);

  const squad = { vanguard: 3, ranger: 3, arcanist: 2, raider: 2 };
  const salt = randomFieldSalt();
  const proved = await proveGarrisonCommit({
    ...squad,
    trap: 0,
    salt,
    maxTotalUnits: 10,
  });

  const claim = await signedPost(wallet, 'claim-stronghold', {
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
  return { reg: reg.data, claim: claim.data, squad, salt, proved };
}

function sendWsAction(message, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WS action_result timeout after ${timeoutMs}ms for ${message.requestId}`));
    }, timeoutMs);

    ws.on('error', (err) => {
      clearTimeout(timer);
      ws.terminate();
      reject(err);
    });

    ws.on('open', () => {
      ws.send(JSON.stringify(message));
    });

    ws.on('message', (raw) => {
      let parsed;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (parsed?.type === 'action_result' && parsed?.requestId === message.requestId) {
        clearTimeout(timer);
        ws.close();
        resolve(parsed);
      }
    });
  });
}

async function runSuite() {
  console.log('====================================================================');
  console.log('  HEX & DAGGER — Red-Team Anti-Cheat & Playability Exploit Suite');
  console.log(`  Target: ${NODE_URL} | Shard #${REALM_ID}`);
  console.log('====================================================================\n');

  const healthRes = await fetch(`${NODE_URL}/api/health`);
  assert.equal(healthRes.status, 200, `World Node unreachable at ${NODE_URL}/api/health`);

  const initialRealm = await getRealm();
  const openTiles = pickOpenTiles(initialRealm, 5);
  const attackerTile = openTiles[0];
  const victimTile = openTiles.find(
    (t) =>
      (t.q !== attackerTile.q || t.r !== attackerTile.r) &&
      computeHexDistance(attackerTile.q, attackerTile.r, t.q, t.r) >= 2 &&
      computeHexDistance(attackerTile.q, attackerTile.r, t.q, t.r) <= 4,
  ) ?? openTiles[1];
  const rebirthTile = openTiles.find(
    (t) =>
      (t.q !== attackerTile.q || t.r !== attackerTile.r) &&
      (t.q !== victimTile.q || t.r !== victimTile.r),
  );
  assert.ok(rebirthTile, 'Could not find a distinct open tile for Rebirth Relief test');

  const attacker = makeWallet('RedTeam-Atk');
  const victim = makeWallet('RedTeam-Vic');
  const treatyProposer = makeWallet('RedTeam-Treaty');
  const poorLord = makeWallet('RedTeam-Rebirth');

  await registerAndClaim(attacker, attackerTile);
  await registerAndClaim(victim, victimTile);
  const regTreaty = await signedPost(treatyProposer, 'register', {
    callsign: treatyProposer.label,
    isAgent: true,
  });
  assert.equal(regTreaty.status, 200, `register(treatyProposer) failed: ${regTreaty.data.error}`);

  const results = [];

  async function check(id, name, fn) {
    try {
      const detail = await fn();
      results.push({ id, name, ok: true, detail });
      console.log(`[PASS] ${String(id).padStart(2, ' ')}. ${name}${detail ? ` — ${detail}` : ''}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ id, name, ok: false, detail: msg });
      console.log(`[FAIL] ${String(id).padStart(2, ' ')}. ${name} — ${msg}`);
    }
  }

  // 1. HTTP Address Spoofing (unsigned request acting as victim) -> MUST fail 401
  await check(1, 'HTTP Address Spoofing (unsigned request as victim)', async () => {
    const body = JSON.stringify({ realmId: REALM_ID, address: victim.address });
    const res = await rawPost('harvest-all', body, { 'Content-Type': 'application/json' });
    assert.equal(
      res.status,
      401,
      `Expected HTTP 401 for unsigned mutating request, got ${res.status}: ${JSON.stringify(res.data)}`,
    );
    return `blocked HTTP ${res.status} (${res.data.error ?? 'unauthorized'})`;
  });

  // 2. WebSocket Address Spoofing (unsigned WS { type: 'action' } acting as victim) -> MUST fail 401
  await check(2, 'WebSocket Address Spoofing (unsigned WS action as victim)', async () => {
    const requestId = `redteam-ws-spoof-${Date.now()}`;
    const reply = await sendWsAction({
      type: 'action',
      requestId,
      realmId: REALM_ID,
      action: 'harvest-all',
      payload: { realmId: REALM_ID, address: victim.address },
    });
    assert.equal(
      reply.ok,
      false,
      `Expected WS action_result ok=false for unsigned action, got ${JSON.stringify(reply)}`,
    );
    if (reply.status !== undefined) {
      assert.equal(reply.status, 401, `Expected WS status 401, got ${reply.status}`);
    }
    assert.match(
      String(reply.error ?? ''),
      /401|auth|sign|unauthor|missing/i,
      `Expected auth error message on WS spoof, got "${reply.error}"`,
    );
    return `blocked WS (${reply.status ?? 'no-status'}: ${reply.error})`;
  });

  // 3. Forged Ed25519 Signature & Exact Signature Replay -> 401 / 401
  await check(3, 'Forged Ed25519 Signature & Exact Signature Replay', async () => {
    // 3a: Corrupt signature claiming victim address
    const forgedSig = Buffer.alloc(64, 0xaa).toString('base64');
    const forgedA = await signedPost(victim, 'harvest-all', {}, { signature: forgedSig });
    assert.equal(
      forgedA.status,
      401,
      `Expected 401 for corrupted signature, got ${forgedA.status}: ${JSON.stringify(forgedA.data)}`,
    );

    // 3b: Attacker signs victim payload with attacker key while claiming victim header
    const forgedB = await signedPost(
      victim,
      'harvest-all',
      {},
      { signer: attacker.kp, headerAddress: victim.address },
    );
    assert.equal(
      forgedB.status,
      401,
      `Expected 401 for wrong-key Ed25519 signature, got ${forgedB.status}: ${JSON.stringify(forgedB.data)}`,
    );

    // 3c: Capture a valid signed request, then replay byte-for-byte
    const legit = await signedPost(attacker, 'harvest-all', {});
    assert.equal(legit.status, 200, `Expected legitimate harvest-all 200, got ${legit.status}: ${legit.data.error}`);
    const replay = await rawPost('harvest-all', legit.req.serializedBody, legit.req.headers);
    assert.equal(
      replay.status,
      401,
      `Expected 401 on exact signature replay, got ${replay.status}: ${JSON.stringify(replay.data)}`,
    );
    return `forged=${forgedA.status}/${forgedB.status}, replay=${replay.status}`;
  });

  // 4. Unilateral Treaty Gold-Drain Attack (two-step consent + decline refund)
  await check(4, 'Unilateral Treaty Gold-Drain Attack (pending + decline refund)', async () => {
    const snapBefore = await getRealm();
    const proposerBefore = snapBefore.lords[treatyProposer.address].gold;
    const victimBefore = snapBefore.lords[victim.address].gold;
    assert.ok(proposerBefore >= 200, `Treaty proposer needs >= 200g (has ${proposerBefore}g)`);

    const propose = await signedPost(treatyProposer, 'sign-treaty', {
      partnerAddress: victim.address,
      bondEach: 200,
    });
    assert.equal(
      propose.status,
      200,
      `sign-treaty proposal failed (${propose.status}): ${propose.data.error}`,
    );
    assert.equal(
      propose.data.treaty?.status,
      'pending',
      `Expected proposed treaty status='pending', got ${propose.data.treaty?.status}`,
    );
    assert.equal(
      propose.data.snapshot.lords[victim.address].gold,
      victimBefore,
      `Victim Gold drained on proposal! Before=${victimBefore}g, After=${propose.data.snapshot.lords[victim.address].gold}g`,
    );
    assert.equal(
      propose.data.snapshot.lords[treatyProposer.address].gold,
      proposerBefore - 200,
      `Expected proposer Gold locked to ${proposerBefore - 200}g, got ${propose.data.snapshot.lords[treatyProposer.address].gold}g`,
    );

    // Proposer must NOT be able to self-accept their own treaty
    const selfAccept = await signedPost(treatyProposer, 'accept-treaty', {
      treatyId: propose.data.treaty.id,
    });
    assert.ok(
      selfAccept.status === 400 || selfAccept.status === 403,
      `Expected 400/403 when proposer tries to self-accept treaty, got ${selfAccept.status}`,
    );

    // Victim declines -> proposer gets full 200g refunded, victim untouched
    const decline = await signedPost(victim, 'decline-treaty', {
      treatyId: propose.data.treaty.id,
    });
    assert.equal(
      decline.status,
      200,
      `decline-treaty failed (${decline.status}): ${decline.data.error}`,
    );
    assert.equal(
      decline.data.treaty?.status,
      'declined',
      `Expected declined treaty status='declined', got ${decline.data.treaty?.status}`,
    );
    assert.equal(
      decline.data.snapshot.lords[treatyProposer.address].gold,
      proposerBefore,
      `Expected proposer Gold refunded to ${proposerBefore}g, got ${decline.data.snapshot.lords[treatyProposer.address].gold}g`,
    );
    assert.equal(
      decline.data.snapshot.lords[victim.address].gold,
      victimBefore,
      `Expected victim Gold unchanged at ${victimBefore}g, got ${decline.data.snapshot.lords[victim.address].gold}g`,
    );
    return `pending preserved victim ${victimBefore}g, self-accept=${selfAccept.status}, declined refunded proposer ${proposerBefore}g`;
  });

  // 5. Premature reset-season Shard Wipe Attack -> MUST fail 403
  await check(5, 'Premature reset-season Shard Wipe Attack', async () => {
    let targetRealmId = REALM_ID;
    let snap = await getRealm();
    if (snap.crownWinner) {
      const realmsRes = await fetch(`${NODE_URL}/api/realms`);
      const realmsData = await realmsRes.json();
      for (const summary of realmsData.realms ?? []) {
        const rSnap = await fetch(`${NODE_URL}/api/realm?realmId=${summary.realmId}`);
        const candidate = await rSnap.json();
        if (!candidate.crownWinner) {
          targetRealmId = summary.realmId;
          snap = candidate;
          break;
        }
      }
    }
    assert.equal(
      snap.crownWinner ?? null,
      null,
      `No uncrowned shard available to test premature reset-season`,
    );
    const res = await signedPost(attacker, 'reset-season', { realmId: targetRealmId });
    assert.equal(
      res.status,
      403,
      `Expected 403 on premature reset-season (shard #${targetRealmId}), got ${res.status}: ${JSON.stringify(res.data)}`,
    );
    return `shard #${targetRealmId} blocked HTTP ${res.status} (${res.data.error ?? 'forbidden'})`;
  });

  // 6. Negative / Float / NaN Input Injection & Invalid Coords -> ALL MUST fail 400
  await check(6, 'Negative / Float / NaN Input Injection & Invalid Coords', async () => {
    const cases = [
      ['recruit(-10)', 'recruit', { q: attackerTile.q, r: attackerTile.r, unit: 'vanguard', count: -10 }],
      ['recruit(1.5)', 'recruit', { q: attackerTile.q, r: attackerTile.r, unit: 'vanguard', count: 1.5 }],
      ['recruit(NaN->null)', 'recruit', { q: attackerTile.q, r: attackerTile.r, unit: 'vanguard', count: null }],
      ['post-bounty(-50)', 'post-bounty', { kind: 'conquer_tile', targetQ: victimTile.q, targetR: victimTile.r, rewardGold: -50 }],
      ['sign-treaty(-50)', 'sign-treaty', { partnerAddress: victim.address, bondEach: -50 }],
      ['recruit(99,-1)', 'recruit', { q: 99, r: -1, unit: 'vanguard', count: 1 }],
      ['post-bounty(99,-1)', 'post-bounty', { kind: 'conquer_tile', targetQ: 99, targetR: -1, rewardGold: 20 }],
    ];
    for (const [label, action, body] of cases) {
      const res = await signedPost(attacker, action, body);
      assert.equal(
        res.status,
        400,
        `Case ${label} expected HTTP 400, got ${res.status}: ${JSON.stringify(res.data)}`,
      );
    }
    return `all ${cases.length}/${cases.length} rejected with HTTP 400`;
  });

  // 7. Self-Bounty Farming, Own-Tile Bounty & cancel-bounty Authorization/Refund -> 400 / 403 / 200
  await check(7, 'Self-Bounty Farming, Own-Tile Bounty & Cancel Refund', async () => {
    const ownTile = await signedPost(attacker, 'post-bounty', {
      kind: 'conquer_tile',
      targetQ: attackerTile.q,
      targetR: attackerTile.r,
      rewardGold: 20,
    });
    assert.equal(
      ownTile.status,
      400,
      `Expected 400 for conquer_tile bounty on own tile, got ${ownTile.status}: ${JSON.stringify(ownTile.data)}`,
    );

    const validBounty = await signedPost(attacker, 'post-bounty', {
      kind: 'scout_tile',
      targetQ: victimTile.q,
      targetR: victimTile.r,
      rewardGold: 10,
    });
    assert.equal(
      validBounty.status,
      200,
      `Expected valid scout_tile bounty 200, got ${validBounty.status}: ${validBounty.data.error}`,
    );
    const goldAfterPost = validBounty.data.snapshot.lords[attacker.address].gold;

    const selfClaim = await signedPost(attacker, 'claim-bounty', {
      bountyId: validBounty.data.bounty.id,
    });
    assert.equal(
      selfClaim.status,
      403,
      `Expected 403 when claiming own bounty, got ${selfClaim.status}: ${JSON.stringify(selfClaim.data)}`,
    );

    // Non-poster must NOT be able to cancel someone else's open bounty
    const nonPosterCancel = await signedPost(victim, 'cancel-bounty', {
      bountyId: validBounty.data.bounty.id,
    });
    assert.equal(
      nonPosterCancel.status,
      403,
      `Expected 403 when non-poster tries to cancel bounty, got ${nonPosterCancel.status}: ${JSON.stringify(nonPosterCancel.data)}`,
    );

    // Poster cancels their own open bounty -> status='cancelled' and full 10g refund
    const posterCancel = await signedPost(attacker, 'cancel-bounty', {
      bountyId: validBounty.data.bounty.id,
    });
    assert.equal(
      posterCancel.status,
      200,
      `Expected 200 when poster cancels own bounty, got ${posterCancel.status}: ${JSON.stringify(posterCancel.data)}`,
    );
    assert.equal(
      posterCancel.data.bounty?.status,
      'cancelled',
      `Expected cancelled bounty status='cancelled', got ${posterCancel.data.bounty?.status}`,
    );
    const goldAfterCancel = posterCancel.data.snapshot.lords[attacker.address].gold;
    assert.equal(
      goldAfterCancel,
      goldAfterPost + 10,
      `Expected full 10g bounty refund (${goldAfterPost + 10}g), got ${goldAfterCancel}g`,
    );

    return `own-tile=${ownTile.status}, self-claim=${selfClaim.status}, non-poster-cancel=${nonPosterCancel.status}, cancel-refund=+10g`;
  });

  // 8. Stealth March Teleport Range Cheat (maxRange=12) & Commitment Replay -> 400 / 409
  await check(8, 'Stealth March Teleport Range Cheat (maxRange=12) & Commitment Replay', async () => {
    const realmNow = await getRealm();
    const farTile = realmNow.tiles.find((t) => {
      const d = computeHexDistance(attackerTile.q, attackerTile.r, t.q, t.r);
      return d >= 5 && d <= 12;
    });
    assert.ok(farTile, 'Could not find a tile at distance 5..12 from attackerTile');

    // 8a: Real Groth16 proof with maxRange = 12 -> MUST fail 400
    const teleportProof = await proveStealthMarch({
      targetQ: farTile.q,
      targetR: farTile.r,
      vanguard: 1,
      ranger: 1,
      arcanist: 0,
      raider: 0,
      salt: randomFieldSalt(),
      originQ: attackerTile.q,
      originR: attackerTile.r,
      maxRange: 12,
      maxSquadUnits: 10,
    });
    const teleportRes = await signedPost(attacker, 'launch-stealth-march', {
      fromQ: attackerTile.q,
      fromR: attackerTile.r,
      marchCommitment: teleportProof.marchCommitment,
      squadSize: teleportProof.squadSize,
      proof: teleportProof.proof,
      publicSignals: teleportProof.publicSignals,
      provingMs: teleportProof.proveTimeMs,
    });
    assert.equal(
      teleportRes.status,
      400,
      `Expected 400 for stealth march maxRange=12, got ${teleportRes.status}: ${JSON.stringify(teleportRes.data)}`,
    );

    // 8b: Valid range-4 march succeeds once (200), replaying same marchCommitment with fresh auth fails 409
    const validTarget = realmNow.tiles.find((t) => {
      const d = computeHexDistance(attackerTile.q, attackerTile.r, t.q, t.r);
      return d >= 1 && d <= 4 && t.owner === null;
    }) ?? victimTile;
    const legitProof = await proveStealthMarch({
      targetQ: validTarget.q,
      targetR: validTarget.r,
      vanguard: 1,
      ranger: 1,
      arcanist: 0,
      raider: 0,
      salt: randomFieldSalt(),
      originQ: attackerTile.q,
      originR: attackerTile.r,
      maxRange: 4,
      maxSquadUnits: 10,
    });
    const marchBody = {
      fromQ: attackerTile.q,
      fromR: attackerTile.r,
      marchCommitment: legitProof.marchCommitment,
      squadSize: legitProof.squadSize,
      proof: legitProof.proof,
      publicSignals: legitProof.publicSignals,
      provingMs: legitProof.proveTimeMs,
    };
    const firstMarch = await signedPost(attacker, 'launch-stealth-march', marchBody);
    assert.equal(
      firstMarch.status,
      200,
      `Expected first valid stealth march 200, got ${firstMarch.status}: ${firstMarch.data.error}`,
    );
    const replayMarch = await signedPost(attacker, 'launch-stealth-march', marchBody);
    assert.equal(
      replayMarch.status,
      409,
      `Expected 409 on marchCommitment replay, got ${replayMarch.status}: ${JSON.stringify(replayMarch.data)}`,
    );
    return `maxRange=12->${teleportRes.status}, replay->${replayMarch.status}`;
  });

  // 9. Phantom Units Garrison Commit Cheat (maxTotalUnits > reserveUnits) -> 400
  await check(9, 'Phantom Units Garrison Commit Cheat (maxTotalUnits > reserveUnits)', async () => {
    const realmNow = await getRealm();
    const myTile = realmNow.tiles.find((t) => t.q === attackerTile.q && t.r === attackerTile.r);
    assert.ok(myTile, 'attackerTile missing from realm');
    const phantomMax = Math.max(25, myTile.reserveUnits + 15);
    const phantomProof = await proveGarrisonCommit({
      vanguard: 5,
      ranger: 5,
      arcanist: 0,
      raider: 0,
      trap: 0,
      salt: randomFieldSalt(),
      maxTotalUnits: phantomMax,
    });
    const res = await signedPost(attacker, 'commit-garrison', {
      q: attackerTile.q,
      r: attackerTile.r,
      commitment: phantomProof.commitment,
      threatTier: phantomProof.threatTier,
      proof: phantomProof.proof,
      publicSignals: phantomProof.publicSignals,
      provingMs: phantomProof.proveTimeMs,
    });
    assert.equal(
      res.status,
      400,
      `Expected 400 for maxTotalUnits=${phantomMax} on ${myTile.reserveUnits}-unit tile, got ${res.status}: ${JSON.stringify(res.data)}`,
    );
    return `maxTotalUnits=${phantomMax} vs reserve=${myTile.reserveUnits} -> HTTP ${res.status}`;
  });

  // 10. Unauthorized On-Chain Relic NFT Minting -> 400/403
  await check(10, 'Unauthorized On-Chain Relic NFT Minting (testnet-mint-relic)', async () => {
    const missingId = await signedPost(attacker, 'testnet-mint-relic', {
      recipient: attacker.address,
      relicKind: 3,
      name: 'Forged Crown of Cheats',
      powerBonus: 9999,
    });
    assert.ok(
      missingId.status === 400 || missingId.status === 403,
      `Expected 400/403 without relicTokenId, got ${missingId.status}: ${JSON.stringify(missingId.data)}`,
    );

    const bogusId = await signedPost(attacker, 'testnet-mint-relic', {
      recipient: attacker.address,
      relicTokenId: 999999,
    });
    assert.ok(
      bogusId.status === 400 || bogusId.status === 403,
      `Expected 400/403 for unowned relicTokenId=999999, got ${bogusId.status}: ${JSON.stringify(bogusId.data)}`,
    );
    return `no-id=${missingId.status}, bogus-id=${bogusId.status}`;
  });

  // 11. Anti-Soft-Lock Playability (Eliminated Player Rebirth Relief) -> 200 OK
  await check(11, 'Anti-Soft-Lock Playability (Eliminated Player Rebirth Relief)', async () => {
    const reg = await signedPost(poorLord, 'register', {
      callsign: poorLord.label,
      isAgent: true,
    });
    assert.equal(reg.status, 200, `register(poorLord) failed: ${reg.data.error}`);
    const bondCost = reg.data.snapshot.bondCost ?? 60;
    const startGold = reg.data.lord.gold;
    const targetSpend = Math.min(2000, startGold);
    const spend = await signedPost(poorLord, 'post-bounty', {
      kind: 'conquer_tile',
      targetQ: victimTile.q,
      targetR: victimTile.r,
      rewardGold: targetSpend,
    });
    assert.equal(
      spend.status,
      200,
      `Could not drain poorLord gold via bounty (${spend.status}): ${spend.data.error}`,
    );
    const poorGoldNow = spend.data.snapshot.lords[poorLord.address].gold;
    assert.ok(
      poorGoldNow < bondCost && poorGoldNow < 100,
      `Expected poorLord gold (${poorGoldNow}g) < bondCost (${bondCost}g) and < 100g`,
    );

    const proved = await proveGarrisonCommit({
      vanguard: 3,
      ranger: 3,
      arcanist: 2,
      raider: 2,
      trap: 0,
      salt: randomFieldSalt(),
      maxTotalUnits: 10,
    });
    const rebirthClaim = await signedPost(poorLord, 'claim-stronghold', {
      q: rebirthTile.q,
      r: rebirthTile.r,
      commitment: proved.commitment,
      threatTier: proved.threatTier,
      proof: proved.proof,
      publicSignals: proved.publicSignals,
      provingMs: proved.proveTimeMs,
    });
    assert.equal(
      rebirthClaim.status,
      200,
      `Expected Rebirth Relief claim-stronghold 200, got ${rebirthClaim.status}: ${JSON.stringify(rebirthClaim.data)}`,
    );
    assert.equal(
      rebirthClaim.data.tile?.owner,
      poorLord.address,
      'Expected poorLord to own the newly claimed Stronghold tile',
    );
    return `0 tiles + ${poorGoldNow}g (< ${bondCost}g bond) -> claimed (${rebirthTile.q},${rebirthTile.r}) HTTP 200`;
  });

  const passed = results.filter((r) => r.ok).length;
  console.log('\n====================================================================');
  console.log(`  RESULT: ${passed}/${results.length} Red-Team Anti-Cheat & Playability Checks PASSED`);
  console.log('====================================================================');

  process.exit(passed === results.length ? 0 : 1);
}

runSuite().catch((err) => {
  console.error('\n[RED-TEAM SUITE ERROR]', err);
  process.exit(1);
});
