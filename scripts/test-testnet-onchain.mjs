#!/usr/bin/env node
/**
 * HEX & DAGGER — Live Stellar Testnet End-to-End Verification Script (Wave 19)
 *
 * Tests the FULL HTTP -> Soroban XDR -> local Ed25519 signing -> Stellar Testnet RPC pipeline
 * against a live World Node (`http://localhost:3001` by default) and the deployed Wave 18 contracts
 * in `deployments/testnet.json`:
 *
 *   1. Generate two ephemeral Testnet Ed25519 keypairs (Alice, Bob) & fund via POST /api/action/testnet-fund
 *      (Friendbot 10,000 XLM + starter 500 GLD). Secret keys are NEVER printed, logged, or saved.
 *   2. Fetch latest live `drand-quicknet` round from GET /api/health & submit_drand_pulse on `rift_oracle`.
 *   3. Claim Alice's Stronghold on Shard #3 (24x24) at an open extended coord (q >= 16, r >= 16) with
 *      a real BN254 Groth16 `garrison_commit` proof; verify SEP-50 Land Deed NFT & -100 GLD bond.
 *   4. Launch Alice's stealth march from (q, r) to adjacent (q + 1, r) with a real BN254 Groth16
 *      `stealth_march` proof (Num2Bits(5) odd-r geometry) on `realm_core` + `zk_veil`.
 *   5. Two-step SEP-41 escrow treaty: Alice `propose_treaty` (bond: 20 GLD) -> Bob `accept_treaty`
 *      and verify BOTH wallets lock 20 GLD in `realm_core`.
 *   6. Two-step SEP-41 escrow bounty: Bob claims another open 24x24 hex -> Alice `post_bounty`
 *      (reward: 25 GLD) on Bob's tile -> Alice `cancel_bounty(bountyId)` and verify exact GLD refund.
 *   7. Harvest Alice's Stronghold `(q, r)` live on Testnet via `harvest_tile`.
 *
 * Usage:
 *   pnpm test:testnet-onchain
 *   HEX_NODE_URL=http://localhost:3001 pnpm test:testnet-onchain
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Resolve workspace dependencies from apps/node so this runs from any cwd.
const nodeRequire = createRequire(path.join(ROOT_DIR, 'apps/node/package.json'));
const {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} = nodeRequire('@stellar/stellar-sdk');

const {
  proveGarrisonCommit,
  proveStealthMarch,
  randomFieldSalt,
} = await import(path.join(ROOT_DIR, 'circuits/prover.mjs'));

const NODE_URL = (process.env.HEX_NODE_URL || 'http://localhost:3001').replace(/\/+$/, '');
const REALM_ID = 3;
const GRID_SIZE = 24;
const CLAIM_BOND_GLD = 100_0000000n;
const TREATY_BOND_GLD = 20;
const TREATY_BOND_STROOPS = 20_0000000n;
const BOUNTY_REWARD_GLD = 25;
const BOUNTY_REWARD_STROOPS = 25_0000000n;
const STARTING_UNITS = 10;
const MARCH_MAX_RANGE = 4;

const deployment = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'deployments/testnet.json'), 'utf8'),
);
const RPC_URL = deployment.rpcUrl || 'https://soroban-testnet.stellar.org';
const EXPLORER_BASE = deployment.explorerBase || 'https://stellar.expert/explorer/testnet';
const CONTRACTS = deployment.contracts;
const DEPLOYER = deployment.deployer;
const rpcServer = new rpc.Server(RPC_URL, { allowHttp: false });

const receipts = [];

function log(msg) {
  console.log(msg);
}

function makeWallet(label) {
  const kp = Keypair.random();
  return { kp, address: kp.publicKey(), label };
}

function formatGld(stroops) {
  const neg = stroops < 0n;
  const abs = neg ? -stroops : stroops;
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '') || '0';
  return `${neg ? '-' : ''}${whole}.${frac} GLD`;
}

function parseGldStringToStroops(gldStr) {
  const cleaned = String(gldStr).trim();
  const [wholeRaw = '0', fracRaw = '0'] = cleaned.split('.');
  const frac = fracRaw.slice(0, 7).padEnd(7, '0');
  return BigInt(wholeRaw) * 10_000_000n + BigInt(frac);
}

function shortAddr(addr) {
  return `${addr.slice(0, 6)}...${addr.slice(-6)}`;
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildSignedBody(wallet, body = {}) {
  const fullBody = {
    realmId: REALM_ID,
    address: wallet.address,
    ...body,
  };
  const serialized = JSON.stringify(fullBody);
  const timestamp = String(Date.now());
  const payload = Buffer.from(`${timestamp}:${serialized}`, 'utf8');
  const signature = wallet.kp.sign(payload).toString('base64');
  return {
    serialized,
    headers: {
      'Content-Type': 'application/json',
      'x-stellar-address': wallet.address,
      'x-stellar-timestamp': timestamp,
      'x-stellar-signature': signature,
    },
  };
}

async function postAction(action, wallet, body = {}) {
  const { serialized, headers } = buildSignedBody(wallet, body);
  const res = await fetch(`${NODE_URL}/api/action/${action}`, {
    method: 'POST',
    headers,
    body: serialized,
    signal: AbortSignal.timeout(90_000),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`POST /api/action/${action} returned non-JSON (HTTP ${res.status}): ${text.slice(0, 300)}`);
  }
  if (!res.ok) {
    throw new Error(`POST /api/action/${action} failed (HTTP ${res.status}): ${json.error || text.slice(0, 300)}`);
  }
  return json;
}

async function getBalance(address, ownedCoords = []) {
  const res = await fetch(`${NODE_URL}/api/action/testnet-balance`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ realmId: REALM_ID, address, ownedCoords }),
    signal: AbortSignal.timeout(30_000),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(`testnet-balance failed (HTTP ${res.status}): ${json.error || JSON.stringify(json)}`);
  }
  return {
    ...json,
    gldStroops: parseGldStringToStroops(json.gldBalance),
  };
}

async function readContract(contractId, method, ...scArgs) {
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(new Account(DEPLOYER, '0'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...scArgs))
    .setTimeout(30)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Read ${method} failed: ${sim.error}`);
  }
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(`Read ${method} returned no result`);
  }
  return scValToNative(sim.result.retval);
}

async function readGoldStroopsDirect(address) {
  const val = await readContract(
    CONTRACTS.realm_gold,
    'balance',
    new Address(address).toScVal(),
  );
  return BigInt(val);
}

async function readTileOnChain(realmId, q, r) {
  return readContract(
    CONTRACTS.realm_core,
    'get_tile',
    xdr.ScVal.scvU32(realmId),
    xdr.ScVal.scvU32(q),
    xdr.ScVal.scvU32(r),
  );
}

async function readLordOnChain(address) {
  return readContract(
    CONTRACTS.realm_core,
    'get_lord',
    new Address(address).toScVal(),
  );
}

async function readBountyOnChain(bountyId) {
  return readContract(
    CONTRACTS.realm_core,
    'get_bounty',
    nativeToScVal(BigInt(bountyId), { type: 'u64' }),
  );
}

async function readTreatyOnChain(addrA, addrB) {
  return readContract(
    CONTRACTS.realm_core,
    'get_treaty',
    new Address(addrA).toScVal(),
    new Address(addrB).toScVal(),
  );
}

async function findFreeExtendedCoords(count, excluded = new Set()) {
  const candidates = [];
  for (let q = 16; q <= 22; q++) {
    for (let r = 16; r <= 22; r++) {
      const k = `${q},${r}`;
      if (!excluded.has(k)) {
        candidates.push({ q, r });
      }
    }
  }
  // Shuffle so concurrent or repeated runs pick fresh coords
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  const found = [];
  for (const coord of candidates) {
    if (found.length >= count) break;
    const tile = await readTileOnChain(REALM_ID, coord.q, coord.r);
    if (!tile) {
      found.push(coord);
    }
  }
  assert.equal(found.length, count, `Could not find ${count} free extended (16..22, 16..22) coords on Shard #${REALM_ID}`);
  return found;
}

/**
 * Computes `realm_core::next_entity_id` matching contracts/realm-core/src/lib.rs:
 *   sha256(tag_u8 || lord.to_xdr() || action_nonce.to_be_bytes())[0..8] as u64 BE (min 1)
 */
function computeEntityId(address, tagChar, actionNonce) {
  const tag = Buffer.from([tagChar.charCodeAt(0)]);
  const addrXdr = new Address(address).toScVal().toXDR();
  const nonceBuf = Buffer.alloc(8);
  nonceBuf.writeBigUInt64BE(BigInt(actionNonce));
  const digest = crypto.createHash('sha256').update(Buffer.concat([tag, addrXdr, nonceBuf])).digest();
  const id = digest.readBigUInt64BE(0);
  return id === 0n ? 1n : id;
}

/**
 * Full pipeline: POST /api/action/testnet-build-tx -> sign locally -> POST /api/action/testnet-submit-tx.
 * Throws if the server fell back to verify_proof when we explicitly disallow fallback!
 */
async function executeOnChainAction(wallet, action, args) {
  const buildArgs = { allowVerifyFallback: false, ...args };
  const built = await postAction('testnet-build-tx', wallet, { action, args: buildArgs });
  assert.equal(built.ok, true, `${action} build-tx returned ok !== true`);
  assert.equal(built.fallbackReason, undefined, `${action} unexpectedly fell back: ${built.fallbackReason}`);
  assert.ok(typeof built.unsignedXdr === 'string' && built.unsignedXdr.length > 0, `${action} missing unsignedXdr`);

  const tx = TransactionBuilder.fromXDR(built.unsignedXdr, built.networkPassphrase || Networks.TESTNET);
  tx.sign(wallet.kp);
  const signedXdr = tx.toXDR();

  const submitted = await postAction('testnet-submit-tx', wallet, {
    signedXdr,
    action: built.action || action,
    contractId: built.contractId,
  });
  assert.equal(submitted.ok, true, `${action} submit-tx returned ok !== true`);
  assert.equal(submitted.status, 'SUCCESS', `${action} did not confirm SUCCESS (got ${submitted.status})`);
  assert.ok(typeof submitted.txHash === 'string' && submitted.txHash.length === 64, `${action} invalid txHash`);

  const entry = {
    action,
    actor: wallet.label,
    contractId: built.contractId,
    txHash: submitted.txHash,
    ledger: submitted.ledger,
    explorerUrl: submitted.explorerUrl || `${EXPLORER_BASE}/tx/${submitted.txHash}`,
    cpuInstructions: built.cpuInstructions,
  };
  receipts.push(entry);
  log(
    `  [OK] ${wallet.label} ${action} -> tx ${entry.txHash} (ledger ${entry.ledger}${entry.cpuInstructions ? `, ${entry.cpuInstructions.toLocaleString()} CPU insns` : ''})`,
  );
  return { built, submitted, entry };
}

async function waitForGoldDelta(address, prevStroops, expectedDelta, label) {
  const target = prevStroops + expectedDelta;
  for (let i = 0; i < 6; i++) {
    const actual = await readGoldStroopsDirect(address);
    if (actual === target) return actual;
    await sleep(1000);
  }
  const actual = await readGoldStroopsDirect(address);
  assert.equal(
    actual,
    target,
    `${label}: expected GLD ${formatGld(target)} (prev ${formatGld(prevStroops)}, delta ${formatGld(expectedDelta)}), got ${formatGld(actual)}`,
  );
  return actual;
}

async function main() {
  log('=== HEX & DAGGER — Live Stellar Testnet E2E (Wave 19) ===');
  log(`Node URL : ${NODE_URL}`);
  log(`RPC URL  : ${RPC_URL}`);
  log(`Shard    : #${REALM_ID} (${GRID_SIZE}x${GRID_SIZE})`);
  log(`Contracts: realm_core=${CONTRACTS.realm_core}`);
  log(`           zk_veil=${CONTRACTS.zk_veil}`);
  log(`           rift_oracle=${CONTRACTS.rift_oracle}`);
  log(`           realm_gold=${CONTRACTS.realm_gold}`);
  log(`           realm_assets=${CONTRACTS.realm_assets}`);
  log('');

  // Verify realm #3 is initialized with grid_size=24
  const realmCfg = await readContract(CONTRACTS.realm_core, 'get_realm', xdr.ScVal.scvU32(REALM_ID));
  assert.equal(Number(realmCfg.grid_size), GRID_SIZE, `Expected Shard #${REALM_ID} grid_size=${GRID_SIZE}`);

  // -------------------------------------------------------------------------
  // Step 1: Generate two ephemeral Testnet keypairs & fund via Friendbot + GLD faucet
  // -------------------------------------------------------------------------
  log('Step 1: Generating & funding ephemeral Testnet wallets (Alice & Bob)...');
  const alice = makeWallet('Alice');
  const bob = makeWallet('Bob');
  log(`  Alice public key: ${alice.address} (${shortAddr(alice.address)})`);
  log(`  Bob   public key: ${bob.address} (${shortAddr(bob.address)})`);

  // Fund sequentially against pre-restart :3001 (fix in sorobanExec.ts adds deployer sequence lock)
  const fundAlice = await postAction('testnet-fund', alice);
  const fundBob = await postAction('testnet-fund', bob);
  assert.equal(fundAlice.ok, true, 'Alice funding failed');
  assert.equal(fundBob.ok, true, 'Bob funding failed');
  assert.ok(Number(fundAlice.xlmBalance) > 0, 'Alice XLM balance should be > 0');
  assert.ok(Number(fundBob.xlmBalance) > 0, 'Bob XLM balance should be > 0');
  if (fundAlice.goldFaucetTxHash) {
    receipts.push({
      action: 'realm_gold::mint (faucet)',
      actor: 'Alice',
      contractId: CONTRACTS.realm_gold,
      txHash: fundAlice.goldFaucetTxHash,
      ledger: 0,
      explorerUrl: `${EXPLORER_BASE}/tx/${fundAlice.goldFaucetTxHash}`,
    });
  }
  if (fundBob.goldFaucetTxHash) {
    receipts.push({
      action: 'realm_gold::mint (faucet)',
      actor: 'Bob',
      contractId: CONTRACTS.realm_gold,
      txHash: fundBob.goldFaucetTxHash,
      ledger: 0,
      explorerUrl: `${EXPLORER_BASE}/tx/${fundBob.goldFaucetTxHash}`,
    });
  }

  let aliceGold = await readGoldStroopsDirect(alice.address);
  let bobGold = await readGoldStroopsDirect(bob.address);
  assert.ok(aliceGold >= 200_0000000n, `Alice needs >= 200 GLD starter faucet, got ${formatGld(aliceGold)}`);
  assert.ok(bobGold >= 200_0000000n, `Bob needs >= 200 GLD starter faucet, got ${formatGld(bobGold)}`);
  log(`  [OK] Alice funded: ${fundAlice.xlmBalance} XLM, ${formatGld(aliceGold)}`);
  log(`  [OK] Bob   funded: ${fundBob.xlmBalance} XLM, ${formatGld(bobGold)}`);
  log('');

  // -------------------------------------------------------------------------
  // Step 2: Live BLS12-381 drand quicknet pulse on rift_oracle
  // -------------------------------------------------------------------------
  log('Step 2: Submitting live BLS12-381 drand-quicknet pulse to rift_oracle...');
  let drandSubmitted = false;
  let lastDrandErr = null;
  for (let attempt = 1; attempt <= 3 && !drandSubmitted; attempt++) {
    const healthRes = await fetch(`${NODE_URL}/api/health`, { signal: AbortSignal.timeout(15_000) });
    assert.equal(healthRes.ok, true, 'GET /api/health failed');
    const health = await healthRes.json();
    const latestDrand = health.latestDrand;
    assert.ok(latestDrand && latestDrand.round && latestDrand.signature, 'GET /api/health missing latestDrand');
    try {
      await executeOnChainAction(alice, 'submit_drand_pulse', {
        round: latestDrand.round,
        signatureHex: latestDrand.signature,
      });
      drandSubmitted = true;
    } catch (err) {
      lastDrandErr = err;
      if (/RoundAlreadySubmitted/i.test(String(err)) && attempt < 3) {
        log(`  drand round ${latestDrand.round} already submitted on-chain; waiting 4s for next quicknet round...`);
        await sleep(4000);
        continue;
      }
      throw err;
    }
  }
  assert.ok(drandSubmitted, `Failed to submit drand pulse: ${lastDrandErr}`);
  log('');

  // -------------------------------------------------------------------------
  // Step 3: Live 24x24 Extended Coord claim_stronghold + SEP-50 Land Deed
  // -------------------------------------------------------------------------
  log('Step 3: Alice claim_stronghold on Shard #3 (24x24, q >= 16, r >= 16) with real Groth16 proof...');
  const [aliceCoord, bobCoord] = await findFreeExtendedCoords(2);
  log(`  Picked open extended coords: Alice=(${aliceCoord.q},${aliceCoord.r}), Bob=(${bobCoord.q},${bobCoord.r})`);

  const aliceGarrisonProof = await proveGarrisonCommit({
    vanguard: 4,
    ranger: 3,
    arcanist: 2,
    raider: 1,
    trap: 1,
    salt: randomFieldSalt(),
    maxTotalUnits: STARTING_UNITS,
  });
  log(`  Generated garrison_commit Groth16 proof in ${aliceGarrisonProof.proveTimeMs}ms (threatTier=${aliceGarrisonProof.threatTier})`);

  await executeOnChainAction(alice, 'claim_stronghold', {
    realmId: REALM_ID,
    q: aliceCoord.q,
    r: aliceCoord.r,
    commitment: aliceGarrisonProof.commitment,
    threatTier: aliceGarrisonProof.threatTier,
    proof: aliceGarrisonProof.proof,
    publicSignals: aliceGarrisonProof.publicSignals,
  });

  aliceGold = await waitForGoldDelta(alice.address, aliceGold, -CLAIM_BOND_GLD, 'Alice claim_stronghold');
  const aliceBalAfterClaim = await getBalance(alice.address, [aliceCoord]);
  assert.equal(aliceBalAfterClaim.nftBalance, 1, `Expected Alice SEP-50 NFT balance=1, got ${aliceBalAfterClaim.nftBalance}`);
  assert.equal(aliceBalAfterClaim.onChainDeeds.length, 1, 'Expected 1 verified on-chain Land Deed for Alice');
  const aliceDeed = aliceBalAfterClaim.onChainDeeds[0];
  assert.equal(aliceDeed.q, aliceCoord.q);
  assert.equal(aliceDeed.r, aliceCoord.r);
  log(`  [OK] Alice Land Deed NFT #${aliceDeed.tokenId} minted at (${aliceCoord.q},${aliceCoord.r}); balance=${formatGld(aliceGold)}`);
  log('');

  // -------------------------------------------------------------------------
  // Step 4: Live Num2Bits(5) Odd-R launch_stealth_march on 24x24
  // -------------------------------------------------------------------------
  log('Step 4: Alice launch_stealth_march on Shard #3 (24x24) with real Groth16 proof...');
  const marchTarget = { q: aliceCoord.q + 1, r: aliceCoord.r };
  assert.ok(marchTarget.q < GRID_SIZE, `marchTarget.q ${marchTarget.q} must be < ${GRID_SIZE}`);
  const marchProof = await proveStealthMarch({
    targetQ: marchTarget.q,
    targetR: marchTarget.r,
    vanguard: 2,
    ranger: 1,
    arcanist: 0,
    raider: 0,
    salt: randomFieldSalt(),
    originQ: aliceCoord.q,
    originR: aliceCoord.r,
    maxRange: MARCH_MAX_RANGE,
    maxSquadUnits: STARTING_UNITS,
  });
  log(`  Generated stealth_march Groth16 proof in ${marchProof.proveTimeMs}ms (${aliceCoord.q},${aliceCoord.r}) -> (${marchTarget.q},${marchTarget.r}), squad=3`);

  await executeOnChainAction(alice, 'launch_stealth_march', {
    realmId: REALM_ID,
    fromQ: aliceCoord.q,
    fromR: aliceCoord.r,
    marchCommitment: marchProof.marchCommitment,
    squadSize: marchProof.squadSize,
    proof: marchProof.proof,
    publicSignals: marchProof.publicSignals,
  });

  const aliceTileAfterMarch = await readTileOnChain(REALM_ID, aliceCoord.q, aliceCoord.r);
  assert.equal(Number(aliceTileAfterMarch.available_units), 7, 'Expected Alice available_units to drop from 10 to 7');
  log(`  [OK] On-chain tile available_units=${aliceTileAfterMarch.available_units} (was 10)`);
  log('');

  // -------------------------------------------------------------------------
  // Step 5: Live SEP-41 Escrow propose_treaty -> accept_treaty
  // -------------------------------------------------------------------------
  log(`Step 5: SEP-41 Escrow treaty (Alice propose_treaty -> Bob accept_treaty, bond=${TREATY_BOND_GLD} GLD each)...`);
  await executeOnChainAction(alice, 'propose_treaty', {
    partner: bob.address,
    bondAmount: TREATY_BOND_GLD,
    durationSecs: 3600,
  });
  aliceGold = await waitForGoldDelta(alice.address, aliceGold, -TREATY_BOND_STROOPS, 'Alice propose_treaty');

  await executeOnChainAction(bob, 'accept_treaty', {
    proposer: alice.address,
  });
  bobGold = await waitForGoldDelta(bob.address, bobGold, -TREATY_BOND_STROOPS, 'Bob accept_treaty');

  const treaty = await readTreatyOnChain(alice.address, bob.address);
  assert.ok(
    treaty && treaty.active === true && treaty.pending === false,
    `Expected active treaty on-chain, got active=${treaty?.active} pending=${treaty?.pending}`,
  );
  assert.equal(BigInt(treaty.bond_amount), TREATY_BOND_STROOPS);
  log(`  [OK] Treaty ACTIVE on-chain! Alice=${formatGld(aliceGold)}, Bob=${formatGld(bobGold)}`);
  log('');

  // -------------------------------------------------------------------------
  // Step 6: Bob claim_stronghold + Alice post_bounty -> cancel_bounty (exact GLD refund)
  // -------------------------------------------------------------------------
  log(`Step 6: Bob claim_stronghold (${bobCoord.q},${bobCoord.r}) + Alice post_bounty -> cancel_bounty (${BOUNTY_REWARD_GLD} GLD)...`);
  const bobGarrisonProof = await proveGarrisonCommit({
    vanguard: 5,
    ranger: 2,
    arcanist: 2,
    raider: 1,
    trap: 0,
    salt: randomFieldSalt(),
    maxTotalUnits: STARTING_UNITS,
  });
  await executeOnChainAction(bob, 'claim_stronghold', {
    realmId: REALM_ID,
    q: bobCoord.q,
    r: bobCoord.r,
    commitment: bobGarrisonProof.commitment,
    threatTier: bobGarrisonProof.threatTier,
    proof: bobGarrisonProof.proof,
    publicSignals: bobGarrisonProof.publicSignals,
  });
  bobGold = await waitForGoldDelta(bob.address, bobGold, -CLAIM_BOND_GLD, 'Bob claim_stronghold');

  await executeOnChainAction(alice, 'post_bounty', {
    realmId: REALM_ID,
    targetQ: bobCoord.q,
    targetR: bobCoord.r,
    targetLord: bob.address,
    rewardAmount: BOUNTY_REWARD_GLD,
    durationSecs: 3600,
  });
  const aliceGoldEscrowed = await waitForGoldDelta(alice.address, aliceGold, -BOUNTY_REWARD_STROOPS, 'Alice post_bounty');

  const aliceProfile = await readLordOnChain(alice.address);
  const bountyId = computeEntityId(alice.address, 'B', aliceProfile.action_nonce);
  const bountyOnChain = await readBountyOnChain(bountyId);
  assert.ok(bountyOnChain, `Expected bounty #${bountyId} on-chain (derived from action_nonce=${aliceProfile.action_nonce})`);
  assert.equal(BigInt(bountyOnChain.reward_amount), BOUNTY_REWARD_STROOPS);
  log(`  [OK] Bounty #${bountyId} escrowed on-chain; Alice=${formatGld(aliceGoldEscrowed)}`);

  await executeOnChainAction(alice, 'cancel_bounty', {
    bountyId: bountyId.toString(),
  });
  aliceGold = await waitForGoldDelta(alice.address, aliceGoldEscrowed, BOUNTY_REWARD_STROOPS, 'Alice cancel_bounty');
  const bountyAfterCancel = await readBountyOnChain(bountyId);
  assert.equal(bountyAfterCancel, null, 'Expected bounty to be removed after cancel_bounty');
  log(`  [OK] Bounty #${bountyId} cancelled & exact ${BOUNTY_REWARD_GLD} GLD refunded; Alice=${formatGld(aliceGold)}`);
  log('');

  // -------------------------------------------------------------------------
  // Step 7: Live harvest_tile on Alice's Stronghold
  // -------------------------------------------------------------------------
  log(`Step 7: Alice harvest_tile on Stronghold (${aliceCoord.q},${aliceCoord.r})...`);
  await executeOnChainAction(alice, 'harvest_tile', {
    realmId: REALM_ID,
    q: aliceCoord.q,
    r: aliceCoord.r,
  });
  const aliceGoldAfterHarvest = await readGoldStroopsDirect(alice.address);
  log(`  [OK] Alice harvest_tile confirmed! GLD: ${formatGld(aliceGold)} -> ${formatGld(aliceGoldAfterHarvest)} (delta +${formatGld(aliceGoldAfterHarvest - aliceGold)})`);
  log('');

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------
  log('=== ALL LIVE STELLAR TESTNET E2E CHECKS PASSED ===');
  for (const r of receipts) {
    log(`  - [${r.actor}] ${r.action}: ${r.txHash} (ledger ${r.ledger || 'faucet'}) -> ${r.explorerUrl}`);
  }
}

try {
  await main();
  await globalThis.curve_bn128?.terminate?.();
  process.exit(0);
} catch (err) {
  console.error('\n[FAIL] Live Testnet E2E error:', err instanceof Error ? err.stack || err.message : err);
  await globalThis.curve_bn128?.terminate?.();
  process.exit(1);
}
