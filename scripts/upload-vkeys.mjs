#!/usr/bin/env node
/**
 * Puts this repo's ZK verification keys on the deployed zk_veil contract.
 *
 *   node scripts/upload-vkeys.mjs                        compare only: signs and sends nothing
 *   node scripts/upload-vkeys.mjs --send                 upload the keys that differ, then check a real proof
 *   node scripts/upload-vkeys.mjs --network futurenet    same for Futurenet (add --send to upload)
 *
 * Uploading needs the Stellar CLI and the identity that deployed the contracts (STELLAR_IDENTITY, by
 * default the name the deploy scripts use). The CLI signs: this script never sees the secret key.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeVerifyingKeyForSoroban } from '../packages/stellar-bridge/src/index.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { Account, Contract, Networks, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } = createRequire(
  path.join(ROOT, 'apps/node/package.json'),
)('@stellar/stellar-sdk');

const CIRCUITS = ['garrison_commit', 'scout_response', 'stealth_march'];
const NETWORKS = {
  testnet: { passphrase: Networks.TESTNET, identity: 'hex-dagger-deployer' },
  futurenet: { passphrase: Networks.FUTURENET, identity: 'hex-dagger-futurenet-deployer' },
};

const args = process.argv.slice(2);
const send = args.includes('--send');
const networkAt = args.indexOf('--network');
const network = networkAt >= 0 ? args[networkAt + 1] : 'testnet';
const known = args.every((a, i) => a === '--send' || a === '--network' || i === networkAt + 1);
if (!known || !Object.hasOwn(NETWORKS, network ?? '')) {
  console.error('Usage: node scripts/upload-vkeys.mjs [--network testnet|futurenet] [--send]');
  process.exit(2);
}

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const deployment = readJson(`deployments/${network}.json`);
const contractId = deployment.contracts.zk_veil;
const server = new rpc.Server(deployment.rpcUrl);
const { passphrase, identity: defaultIdentity } = NETWORKS[network];
const identity = process.env.STELLAR_IDENTITY || defaultIdentity;

/** Runs a contract function without signing or sending anything. */
async function read(fn, ...params) {
  const tx = new TransactionBuilder(new Account(deployment.deployer, '0'), { fee: '100', networkPassphrase: passphrase })
    .addOperation(new Contract(contractId).call(fn, ...params))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn}: ${sim.error.split('\n')[0]}`);
  return scValToNative(sim.result.retval);
}

function localKey(name) {
  const vk = encodeVerifyingKeyForSoroban(readJson(`circuits/build/vkeys/${name}_vk.json`));
  return {
    alpha_g1: vk.alpha.hex,
    beta_g2: vk.beta.hex,
    delta_g2: vk.delta.hex,
    gamma_g2: vk.gamma.hex,
    ic: vk.ic.map((p) => p.hex),
  };
}

async function deployedKey(id) {
  if (!(await read('has_vk', xdr.ScVal.scvU32(id)))) return null;
  const vk = await read('get_vk', xdr.ScVal.scvU32(id));
  const hex = (b) => Buffer.from(b).toString('hex');
  return {
    alpha_g1: hex(vk.alpha_g1),
    beta_g2: hex(vk.beta_g2),
    delta_g2: hex(vk.delta_g2),
    gamma_g2: hex(vk.gamma_g2),
    ic: vk.ic.map(hex),
  };
}

async function compare() {
  const outdated = [];
  for (const [id, name] of CIRCUITS.entries()) {
    const onChain = await deployedKey(id);
    const same = JSON.stringify(onChain) === JSON.stringify(localKey(name));
    console.log(`  ${same ? '[same]     ' : onChain ? '[different]' : '[missing]  '} ${name}`);
    if (!same) outdated.push([id, name]);
  }
  return outdated;
}

function stellar(...cliArgs) {
  const res = spawnSync('stellar', cliArgs, { cwd: ROOT, encoding: 'utf8' });
  if (res.error) throw new Error(`Could not run the Stellar CLI: ${res.error.message}`);
  if (res.status !== 0) throw new Error(res.stderr.trim() || `stellar exited with ${res.status}`);
  return res.stdout.trim();
}

async function checkFixtureProof() {
  const { proof, publicSignalsDecimal } = readJson('contracts/zk-veil/tests/circom_groth16_fixture.json');
  const verify = (signals) =>
    read(
      'verify_proof',
      xdr.ScVal.scvU32(0),
      xdr.ScVal.scvMap(
        ['a', 'b', 'c'].map(
          (key) =>
            new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: xdr.ScVal.scvBytes(Buffer.from(proof[key], 'hex')) }),
        ),
      ),
      xdr.ScVal.scvVec(signals.map((s) => nativeToScVal(BigInt(s), { type: 'u256' }))),
    );
  const [commitment, tier, cap] = publicSignalsDecimal;
  if (!(await verify(publicSignalsDecimal))) throw new Error('The contract refused a valid proof');
  if (await verify([commitment, String((Number(tier) + 1) % 4), cap])) throw new Error('The contract accepted a changed proof');
  console.log('  [ok] the contract accepts a real proof and refuses a changed one');
}

async function main() {
  console.log(`zk_veil on ${network}: ${contractId}`);
  let outdated = await compare();

  if (outdated.length > 0 && !send) {
    console.log(`\n${outdated.length} key(s) to upload. Nothing was sent. Run again with --send to upload them.`);
    process.exit(1);
  }

  if (outdated.length > 0) {
    const address = stellar('keys', 'address', identity);
    if (address !== deployment.deployer) {
      throw new Error(
        `"${identity}" is ${address}, but ${deployment.deployer} deployed the contract. Set STELLAR_IDENTITY to that account.`,
      );
    }
    for (const [id, name] of outdated) {
      console.log(`  uploading ${name}...`);
      stellar(
        'contract', 'invoke', '--id', contractId, '--source', identity, '--network', network, '--send', 'yes',
        '--', 'set_vk', '--circuit_id', String(id), '--vk', JSON.stringify(localKey(name)),
      );
    }
    console.log('\nReading the keys back:');
    outdated = await compare();
    if (outdated.length > 0) throw new Error('Some keys still differ. Run this again.');
  }

  await checkFixtureProof();
  console.log('\nThe contract uses the keys in this repo.');
}

main().catch((err) => {
  console.error(`\n[FAIL] ${err.message}`);
  process.exit(1);
});
