#!/usr/bin/env node
/**
 * Generates a real Circom/snarkjs `garrison_commit` Groth16 proof, verifies it
 * with snarkjs, encodes both the verifying key and proof via
 * `@hex-and-dagger/stellar-bridge` (Soroban Protocol 25 CAP-74 BN254 format),
 * and writes `contracts/zk-veil/tests/circom_groth16_fixture.json`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  loadVerificationKey,
  proveGarrisonCommit,
  verifyGarrisonCommit,
} from "../circuits/prover.mjs";
import {
  encodeGroth16ProofForSoroban,
  encodeVerifyingKeyForSoroban,
} from "../packages/stellar-bridge/src/index.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const outPath = resolve(
  repoRoot,
  "contracts/zk-veil/tests/circom_groth16_fixture.json",
);

const input = {
  vanguard: 4,
  ranger: 3,
  arcanist: 2,
  raider: 3,
  trap: 1,
  salt: 123456789n,
  maxTotalUnits: 20,
};

async function main() {
  const rawVk = loadVerificationKey("garrison_commit");
  const { proof, publicSignals, proveTimeMs } = await proveGarrisonCommit(input);

  const snarkjsVerified = await verifyGarrisonCommit(proof, publicSignals, rawVk);
  if (!snarkjsVerified) {
    throw new Error("Generated garrison_commit proof failed snarkjs verification!");
  }

  const encodedVk = encodeVerifyingKeyForSoroban(rawVk);
  const encodedProof = encodeGroth16ProofForSoroban(proof, publicSignals);

  const fixture = {
    circuit: "garrison_commit",
    input: {
      vanguard: input.vanguard,
      ranger: input.ranger,
      arcanist: input.arcanist,
      raider: input.raider,
      trap: input.trap,
      salt: input.salt.toString(10),
      maxTotalUnits: input.maxTotalUnits,
    },
    snarkjsVerified,
    vk: {
      alpha_g1: encodedVk.alpha.hex,
      beta_g2: encodedVk.beta.hex,
      gamma_g2: encodedVk.gamma.hex,
      delta_g2: encodedVk.delta.hex,
      ic: encodedVk.ic.map((pt) => pt.hex),
    },
    proof: {
      a: encodedProof.a.hex,
      b: encodedProof.b.hex,
      c: encodedProof.c.hex,
    },
    publicInputs: encodedProof.publicSignals.map((s) => s.hex),
    publicSignalsDecimal: [...publicSignals],
  };

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(fixture, null, 2)}\n`, "utf8");

  console.log(
    `[OK] Wrote real Circom garrison_commit fixture (${proveTimeMs}ms prove time, snarkjsVerified=${snarkjsVerified}) -> ${outPath}`,
  );
  console.log(`     commitment = 0x${fixture.publicInputs[0]}`);
  console.log(`     threatTier = ${fixture.publicSignalsDecimal[1]}, maxTotalUnits = ${fixture.publicSignalsDecimal[2]}`);

  // snarkjs keeps bn128 web workers open unless explicitly terminated
  if (globalThis.curve_bn128?.terminate) {
    await globalThis.curve_bn128.terminate();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("[FAIL]", err);
  process.exit(1);
});
