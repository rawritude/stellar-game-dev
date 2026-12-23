import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Resolve @stellar/stellar-sdk from apps/node workspace package
const nodeRequire = createRequire(path.join(ROOT_DIR, 'apps/node/package.json'));
const { Keypair, Networks, TransactionBuilder } = nodeRequire('@stellar/stellar-sdk');

const { proveGarrisonCommit, randomFieldSalt } = await import(
  path.join(ROOT_DIR, 'circuits/prover.mjs')
);
const {
  fundTestnetAccount,
  getTestnetXlmBalance,
  buildTestnetTx,
  submitSignedTestnetXdr,
} = await import(path.join(ROOT_DIR, 'apps/node/src/sorobanExec.ts'));

async function main() {
  const kp = Keypair.random();
  const address = kp.publicKey();
  console.log(`[1/5] Generated fresh Testnet keypair: ${address}`);

  const preBalance = await getTestnetXlmBalance(address);
  assert.equal(preBalance, '0', `Expected brand-new account balance to be '0', got ${preBalance}`);

  console.log('[2/5] Funding account via Friendbot (+ optional deployer GLD faucet)...');
  const fundRes = await fundTestnetAccount(address);
  assert.equal(fundRes.ok, true);
  assert.equal(fundRes.funded, true);
  assert.ok(Number(fundRes.xlmBalance) >= 1000, `Expected funded XLM balance >= 1000, got ${fundRes.xlmBalance}`);
  console.log(
    `      funded=${fundRes.funded} xlmBalance=${fundRes.xlmBalance} explorer=${fundRes.explorerAccountUrl}`,
  );
  if (fundRes.goldFaucetTxHash) {
    console.log(`      goldFaucetTxHash=${fundRes.goldFaucetTxHash}`);
  } else {
    console.log('      goldFaucetTxHash=<skipped/unavailable>');
  }

  console.log('[3/5] Generating REAL Circom BN254 Groth16 proof (garrison_commit)...');
  const salt = randomFieldSalt();
  const proved = await proveGarrisonCommit({
    vanguard: 3,
    ranger: 2,
    arcanist: 2,
    raider: 1,
    trap: 1,
    salt,
    maxTotalUnits: 10,
  });
  assert.ok(proved.proof && Array.isArray(proved.publicSignals), 'Invalid Groth16 proof output');
  console.log(
    `      proved in ${proved.proveTimeMs}ms | threatTier=${proved.threatTier} | commitment=${proved.commitment.slice(0, 18)}...`,
  );

  console.log('[4/5] Building & simulating REAL unsigned Soroban TX (zk_veil::verify_proof)...');
  const built = await buildTestnetTx({
    action: 'verify_proof',
    address,
    args: {
      circuit: 'garrison_commit',
      proof: proved.proof,
      publicSignals: proved.publicSignals,
    },
  });
  assert.equal(built.ok, true);
  assert.equal(built.network, 'testnet');
  assert.equal(built.networkPassphrase, Networks.TESTNET);
  assert.equal(built.action, 'verify_proof');
  assert.ok(built.unsignedXdr.length > 100, 'Expected non-empty assembled unsignedXdr');
  console.log(
    `      contractId=${built.contractId} latestLedger=${built.latestLedger} minResourceFee=${built.minResourceFee} cpuInstructions=${built.cpuInstructions ?? 'n/a'}`,
  );

  console.log('[5/5] Signing & submitting REAL transaction to Stellar Testnet RPC...');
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
  assert.match(submitRes.txHash, /^[0-9a-f]{64}$/i, `Invalid txHash: ${submitRes.txHash}`);
  assert.ok(submitRes.ledger > 0, `Expected positive ledger, got ${submitRes.ledger}`);
  console.log('');
  console.log('=== LIVE STELLAR TESTNET TX CONFIRMED ===');
  console.log(`status:      ${submitRes.status}`);
  console.log(`txHash:      ${submitRes.txHash}`);
  console.log(`ledger:      ${submitRes.ledger}`);
  console.log(`contractId:  ${submitRes.contractId}`);
  console.log(`action:      ${submitRes.action}`);
  console.log(`explorerUrl: ${submitRes.explorerUrl}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
