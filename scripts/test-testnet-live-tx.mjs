import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Resolve @stellar/stellar-sdk from apps/node workspace package
const nodeRequire = createRequire(path.join(ROOT_DIR, 'apps/node/package.json'));
const { Keypair, Networks, TransactionBuilder } = nodeRequire('@stellar/stellar-sdk');

const deployments = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'deployments/testnet.json'), 'utf8'),
);

const { proveGarrisonCommit, randomFieldSalt } = await import(
  path.join(ROOT_DIR, 'circuits/prover.mjs')
);
const {
  CLAIM_STARTING_UNITS,
  fundTestnetAccount,
  getTestnetXlmBalance,
  getOnChainDeedOwner,
  computeDeedTokenId,
  buildTestnetTx,
  submitSignedTestnetXdr,
} = await import(path.join(ROOT_DIR, 'apps/node/src/sorobanExec.ts'));

const REALM_ID = 1;
const CANDIDATE_COORDS = [
  [2, 2],
  [3, 4],
  [5, 2],
  [6, 7],
  [9, 3],
  [10, 11],
  [12, 4],
  [13, 13],
  [14, 6],
  [15, 15],
  [4, 9],
  [8, 1],
  [11, 8],
  [7, 14],
];

async function findOpenTile(realmId) {
  for (const [q, r] of CANDIDATE_COORDS) {
    const deed = await getOnChainDeedOwner(realmId, q, r);
    if (deed.owner === null) {
      return { q, r, tokenId: deed.tokenId };
    }
    console.log(`      (${q},${r}) tokenId=${deed.tokenId} already owned by ${deed.owner}, scanning...`);
  }
  throw new Error(`No unoccupied tile found on Testnet realm ${realmId} among candidate coords`);
}

async function main() {
  const kp = Keypair.random();
  const address = kp.publicKey();
  console.log(`[1/6] Generated fresh Testnet keypair: ${address}`);

  const preBalance = await getTestnetXlmBalance(address);
  assert.equal(preBalance, '0', `Expected brand-new account balance to be '0', got ${preBalance}`);

  console.log('[2/6] Funding account via Friendbot (10,000 XLM) + realm_gold faucet (500 GLD)...');
  const fundRes = await fundTestnetAccount(address);
  assert.equal(fundRes.ok, true);
  assert.equal(fundRes.funded, true);
  assert.ok(Number(fundRes.xlmBalance) >= 1000, `Expected funded XLM balance >= 1000, got ${fundRes.xlmBalance}`);
  assert.ok(
    fundRes.goldFaucetTxHash && /^[0-9a-f]{64}$/i.test(fundRes.goldFaucetTxHash),
    `Expected starter 500 GLD faucet tx hash from realm_gold::mint, got ${String(fundRes.goldFaucetTxHash)}`,
  );
  console.log(
    `      funded=${fundRes.funded} xlmBalance=${fundRes.xlmBalance} goldFaucetTxHash=${fundRes.goldFaucetTxHash}`,
  );
  console.log(`      explorer=${fundRes.explorerAccountUrl}`);

  console.log(`[3/6] Scanning Testnet Shard ${REALM_ID} via realm_assets::owner_of for an open hex...`);
  const target = await findOpenTile(REALM_ID);
  console.log(`      selected open hex (${target.q},${target.r}) -> expected SEP-50 tokenId=${target.tokenId}`);

  console.log(
    `[4/6] Generating REAL Circom BN254 Groth16 proof (garrison_commit, maxTotalUnits=${CLAIM_STARTING_UNITS})...`,
  );
  const salt = randomFieldSalt();
  const proved = await proveGarrisonCommit({
    vanguard: 3,
    ranger: 2,
    arcanist: 2,
    raider: 1,
    trap: 1,
    salt,
    maxTotalUnits: CLAIM_STARTING_UNITS,
  });
  assert.ok(proved.proof && Array.isArray(proved.publicSignals), 'Invalid Groth16 proof output');
  assert.equal(
    Number(proved.publicSignals[2]),
    CLAIM_STARTING_UNITS,
    `Expected publicSignals[2] === ${CLAIM_STARTING_UNITS}, got ${proved.publicSignals[2]}`,
  );
  console.log(
    `      proved in ${proved.proveTimeMs}ms | threatTier=${proved.threatTier} | maxTotalUnits=${proved.maxTotalUnits} | commitment=${proved.commitment.slice(0, 18)}...`,
  );

  console.log('[5/6] Building & simulating REAL unsigned realm_core::claim_stronghold TX (allowVerifyFallback=false)...');
  const built = await buildTestnetTx({
    action: 'claim_stronghold',
    address,
    args: {
      realmId: REALM_ID,
      q: target.q,
      r: target.r,
      commitment: proved.commitment,
      threatTier: proved.threatTier,
      circuit: 'garrison_commit',
      proof: proved.proof,
      publicSignals: proved.publicSignals,
      allowVerifyFallback: false,
    },
  });
  assert.equal(built.ok, true);
  assert.equal(built.network, 'testnet');
  assert.equal(built.networkPassphrase, Networks.TESTNET);
  assert.equal(built.action, 'claim_stronghold', `Expected realm_core::claim_stronghold, got ${built.action}`);
  assert.equal(built.fallbackReason, undefined, `Unexpected fallbackReason: ${built.fallbackReason}`);
  assert.equal(
    built.contractId,
    deployments.contracts.realm_core,
    `Expected realm_core contract ${deployments.contracts.realm_core}, got ${built.contractId}`,
  );
  assert.ok(built.unsignedXdr.length > 100, 'Expected non-empty assembled unsignedXdr');
  console.log(
    `      contractId=${built.contractId} latestLedger=${built.latestLedger} minResourceFee=${built.minResourceFee} cpuInstructions=${built.cpuInstructions ?? 'n/a'}`,
  );

  console.log('[6/6] Signing, submitting, and verifying REAL SEP-50 Land Deed NFT ownership on Testnet...');
  const tx = TransactionBuilder.fromXDR(built.unsignedXdr, Networks.TESTNET);
  tx.sign(kp);
  const signedXdr = tx.toXDR();

  const submitRes = await submitSignedTestnetXdr(signedXdr, {
    action: built.action,
    contractId: built.contractId,
  });
  assert.equal(submitRes.ok, true);
  assert.equal(submitRes.network, 'testnet');
  assert.equal(submitRes.status, 'SUCCESS');
  assert.equal(submitRes.action, 'claim_stronghold');
  assert.equal(submitRes.contractId, deployments.contracts.realm_core);
  assert.match(submitRes.txHash, /^[0-9a-f]{64}$/i, `Invalid txHash: ${submitRes.txHash}`);
  assert.ok(submitRes.ledger > 0, `Expected positive ledger, got ${submitRes.ledger}`);

  // Verify real on-chain SEP-50 Land Deed NFT mint on realm_assets
  const expectedTokenId = computeDeedTokenId(REALM_ID, target.q, target.r);
  const deedAfter = await getOnChainDeedOwner(REALM_ID, target.q, target.r);
  assert.equal(deedAfter.tokenId, expectedTokenId);
  assert.equal(
    deedAfter.owner,
    address,
    `Expected realm_assets::owner_of(${expectedTokenId}) === ${address}, got ${String(deedAfter.owner)}`,
  );

  console.log('');
  console.log('=== LIVE STELLAR TESTNET claim_stronghold + SEP-50 DEED CONFIRMED ===');
  console.log(`status:      ${submitRes.status}`);
  console.log(`action:      ${submitRes.action}`);
  console.log(`txHash:      ${submitRes.txHash}`);
  console.log(`ledger:      ${submitRes.ledger}`);
  console.log(`contractId:  ${submitRes.contractId}`);
  console.log(`tile:        (${target.q}, ${target.r}) on Shard ${REALM_ID}`);
  console.log(`deedTokenId: ${deedAfter.tokenId}`);
  console.log(`deedOwner:   ${deedAfter.owner}`);
  console.log(`assetsNft:   ${deployments.contracts.realm_assets}`);
  console.log(`goldFaucet:  ${fundRes.goldFaucetTxHash}`);
  console.log(`explorerUrl: ${submitRes.explorerUrl}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
