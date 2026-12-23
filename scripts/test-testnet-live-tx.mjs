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
  getTestnetBalance,
  getTestnetXlmBalance,
  getOnChainAssetOwner,
  getOnChainDeedOwner,
  computeDeedTokenId,
  buildTestnetTx,
  submitSignedTestnetXdr,
  mintTestnetRelicNft,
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
  [1, 6],
  [2, 11],
  [3, 14],
  [4, 1],
  [5, 9],
  [6, 13],
  [7, 3],
  [8, 12],
  [9, 7],
  [10, 2],
  [11, 14],
  [12, 10],
  [13, 1],
  [14, 11],
  [15, 5],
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

async function signAndSubmit(built, kp) {
  const tx = TransactionBuilder.fromXDR(built.unsignedXdr, Networks.TESTNET);
  tx.sign(kp);
  return submitSignedTestnetXdr(tx.toXDR(), {
    action: built.action,
    contractId: built.contractId,
  });
}

async function main() {
  const kp = Keypair.random();
  const address = kp.publicKey();
  console.log(`[1/7] Generated fresh Testnet keypair: ${address}`);

  const preBalance = await getTestnetXlmBalance(address);
  assert.equal(preBalance, '0', `Expected brand-new account balance to be '0', got ${preBalance}`);

  console.log('[2/7] Funding account via Friendbot (10,000 XLM) + realm_gold faucet (500 GLD)...');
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

  console.log(`[3/7] Scanning Testnet Shard ${REALM_ID} via realm_assets::owner_of for an open hex...`);
  const target = await findOpenTile(REALM_ID);
  console.log(`      selected open hex (${target.q},${target.r}) -> expected SEP-50 tokenId=${target.tokenId}`);

  // ---------------------------------------------------------------------------
  // TX 1: claim_stronghold (with real Groth16 proof, allowVerifyFallback=false)
  // ---------------------------------------------------------------------------
  console.log(
    `[4/7] TX 1/4: Generating Groth16 proof & executing realm_core::claim_stronghold (maxTotalUnits=${CLAIM_STARTING_UNITS})...`,
  );
  const claimSalt = randomFieldSalt();
  const claimProved = await proveGarrisonCommit({
    vanguard: 3,
    ranger: 2,
    arcanist: 2,
    raider: 1,
    trap: 1,
    salt: claimSalt,
    maxTotalUnits: CLAIM_STARTING_UNITS,
  });
  assert.equal(Number(claimProved.publicSignals[2]), CLAIM_STARTING_UNITS);

  const claimBuilt = await buildTestnetTx({
    action: 'claim_stronghold',
    address,
    args: {
      realmId: REALM_ID,
      q: target.q,
      r: target.r,
      commitment: claimProved.commitment,
      threatTier: claimProved.threatTier,
      circuit: 'garrison_commit',
      proof: claimProved.proof,
      publicSignals: claimProved.publicSignals,
      allowVerifyFallback: false,
    },
  });
  assert.equal(claimBuilt.action, 'claim_stronghold');
  assert.equal(claimBuilt.fallbackReason, undefined);
  assert.equal(claimBuilt.contractId, deployments.contracts.realm_core);

  const claimSubmit = await signAndSubmit(claimBuilt, kp);
  assert.equal(claimSubmit.status, 'SUCCESS');
  const expectedDeedId = computeDeedTokenId(REALM_ID, target.q, target.r);
  const deedAfter = await getOnChainDeedOwner(REALM_ID, target.q, target.r);
  assert.equal(deedAfter.tokenId, expectedDeedId);
  assert.equal(deedAfter.owner, address);
  console.log(
    `      OK claim_stronghold txHash=${claimSubmit.txHash} ledger=${claimSubmit.ledger} deedTokenId=${deedAfter.tokenId}`,
  );

  // ---------------------------------------------------------------------------
  // TX 2: upgrade_structure (keep -> Lv 2, burns/spends real 100 Testnet GLD)
  // ---------------------------------------------------------------------------
  console.log('[5/7] TX 2/4: Executing realm_core::upgrade_structure (keep -> Lv 2, spends 100 GLD)...');
  const preUpgradeBal = await getTestnetBalance({ address, realmId: REALM_ID });
  const upgradeBuilt = await buildTestnetTx({
    action: 'upgrade_structure',
    address,
    args: {
      realmId: REALM_ID,
      q: target.q,
      r: target.r,
      structure: 'keep',
      allowVerifyFallback: false,
    },
  });
  assert.equal(upgradeBuilt.action, 'upgrade_structure');
  assert.equal(upgradeBuilt.fallbackReason, undefined);
  assert.equal(upgradeBuilt.contractId, deployments.contracts.realm_core);

  const upgradeSubmit = await signAndSubmit(upgradeBuilt, kp);
  assert.equal(upgradeSubmit.status, 'SUCCESS');
  const postUpgradeBal = await getTestnetBalance({ address, realmId: REALM_ID });
  assert.ok(
    Number(postUpgradeBal.gldBalance) < Number(preUpgradeBal.gldBalance),
    `Expected GLD to decrease after upgrade_structure (before=${preUpgradeBal.gldBalance}, after=${postUpgradeBal.gldBalance})`,
  );
  console.log(
    `      OK upgrade_structure txHash=${upgradeSubmit.txHash} ledger=${upgradeSubmit.ledger} gld=${preUpgradeBal.gldBalance}->${postUpgradeBal.gldBalance}`,
  );

  // ---------------------------------------------------------------------------
  // TX 3: commit_garrison (re-seals ZK garrison with a fresh Groth16 proof)
  // ---------------------------------------------------------------------------
  console.log('[6/7] TX 3/4: Generating fresh Groth16 proof & executing realm_core::commit_garrison...');
  const commitSalt = randomFieldSalt();
  const commitProved = await proveGarrisonCommit({
    vanguard: 2,
    ranger: 3,
    arcanist: 2,
    raider: 2,
    trap: 2,
    salt: commitSalt,
    maxTotalUnits: CLAIM_STARTING_UNITS,
  });

  const commitBuilt = await buildTestnetTx({
    action: 'commit_garrison',
    address,
    args: {
      realmId: REALM_ID,
      q: target.q,
      r: target.r,
      commitment: commitProved.commitment,
      threatTier: commitProved.threatTier,
      circuit: 'garrison_commit',
      proof: commitProved.proof,
      publicSignals: commitProved.publicSignals,
      allowVerifyFallback: false,
    },
  });
  assert.equal(commitBuilt.action, 'commit_garrison');
  assert.equal(commitBuilt.fallbackReason, undefined);
  assert.equal(commitBuilt.contractId, deployments.contracts.realm_core);

  const commitSubmit = await signAndSubmit(commitBuilt, kp);
  assert.equal(commitSubmit.status, 'SUCCESS');
  console.log(
    `      OK commit_garrison txHash=${commitSubmit.txHash} ledger=${commitSubmit.ledger} threatTier=${commitProved.threatTier}`,
  );

  // ---------------------------------------------------------------------------
  // TX 4: mintTestnetRelicNft (mints real SEP-50 Relic NFT on realm_assets)
  // ---------------------------------------------------------------------------
  console.log('[7/7] TX 4/4: Minting real SEP-50 Relic NFT via realm_assets::mint_relic...');
  const relicRes = await mintTestnetRelicNft({
    recipient: address,
    relicKind: 'rift_dagger',
    name: 'Testnet Rift Dagger',
    bonusDesc: '+15% Raid Power',
    realmId: REALM_ID,
  });
  assert.equal(relicRes.ok, true);
  assert.equal(relicRes.contractId, deployments.contracts.realm_assets);
  assert.match(relicRes.txHash, /^[0-9a-f]{64}$/i);

  const relicOwner = await getOnChainAssetOwner(relicRes.tokenId);
  assert.equal(
    relicOwner.owner,
    address,
    `Expected realm_assets::owner_of(${relicRes.tokenId}) === ${address}, got ${String(relicOwner.owner)}`,
  );
  console.log(
    `      OK mint_relic txHash=${relicRes.txHash} ledger=${relicRes.ledger} relicTokenId=${relicRes.tokenId} owner=${relicOwner.owner}`,
  );

  // Verify enriched live on-chain balance + SEP-50 NFT shelf
  const finalBalance = await getTestnetBalance({
    address,
    realmId: REALM_ID,
    ownedCoords: [{ q: target.q, r: target.r }],
  });
  assert.equal(finalBalance.funded, true);
  assert.ok(finalBalance.nftBalance >= 2, `Expected nftBalance >= 2 (deed + relic), got ${finalBalance.nftBalance}`);
  assert.ok(
    finalBalance.onChainDeeds.some((d) => d.tokenId === deedAfter.tokenId),
    `Expected onChainDeeds to include deed #${deedAfter.tokenId}`,
  );

  console.log('');
  console.log('=== FULL 4-TX STELLAR TESTNET LIFECYCLE CONFIRMED ===');
  console.log(`account:            ${address}`);
  console.log(`tile:               (${target.q}, ${target.r}) on Shard ${REALM_ID}`);
  console.log(`goldFaucet:         ${fundRes.goldFaucetTxHash}`);
  console.log(`tx1 claim:          ${claimSubmit.txHash} (ledger ${claimSubmit.ledger}, deedTokenId=${deedAfter.tokenId})`);
  console.log(`tx2 upgrade_keep:   ${upgradeSubmit.txHash} (ledger ${upgradeSubmit.ledger})`);
  console.log(`tx3 commit_gar:     ${commitSubmit.txHash} (ledger ${commitSubmit.ledger})`);
  console.log(`tx4 mint_relic:     ${relicRes.txHash} (ledger ${relicRes.ledger}, relicTokenId=${relicRes.tokenId})`);
  console.log(`finalBalances:      xlm=${finalBalance.xlmBalance} gld=${finalBalance.gldBalance} nftBalance=${finalBalance.nftBalance}`);
  console.log(`verifiedDeeds:      ${JSON.stringify(finalBalance.onChainDeeds)}`);
  console.log(`explorerUrl:        ${finalBalance.explorerUrl}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
