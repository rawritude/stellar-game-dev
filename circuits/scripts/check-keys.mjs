#!/usr/bin/env node
/**
 * Checks that the committed Groth16 keys belong together and cannot be forged:
 *   - the proving key, both copies of the verification key and the contract test fixture all match
 *   - delta is not the value the public beacon gives on its own. The first keys had only that step, so
 *     anyone could work out the trapdoor and forge a proof for any public signals
 *   - a forgery built that way is refused
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import * as snarkjs from "snarkjs";
import { BUILD_DIR, getLocalArtifactPaths } from "../prover.mjs";

const CIRCUITS = ["garrison_commit", "scout_response", "stealth_march"];
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const snarkjsRequire = createRequire(createRequire(import.meta.url).resolve("snarkjs"));
const { getCurveFromName, ChaCha } = snarkjsRequire("ffjavascript");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const big = (v) => (Array.isArray(v) ? v.map(big) : BigInt(v));
const hex32 = (v) => BigInt(v).toString(16).padStart(64, "0");

const curve = await getCurveFromName("bn128");
const { G1, G2, Fr } = curve;

// The scalar snarkjs derives for `zkey beacon <hash> 10` in build.mjs.
let hash = Buffer.from("0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex");
for (let i = 0; i < 2 ** 10; i++) hash = createHash("sha256").update(hash).digest();
const beaconDelta = Fr.fromRng(new ChaCha(Array.from({ length: 8 }, (_, i) => hash.readUInt32BE(i * 4))));

function forge(vk, signals) {
  let x = G1.fromObject(big(vk.IC[0]));
  signals.forEach((s, i) => {
    x = G1.add(x, G1.timesFr(G1.fromObject(big(vk.IC[i + 1])), Fr.e(s)));
  });
  const c = G1.toObject(G1.toAffine(G1.neg(G1.timesFr(x, Fr.inv(beaconDelta)))));
  return { pi_a: vk.vk_alpha_1, pi_b: vk.vk_beta_2, pi_c: c.map(String), protocol: "groth16", curve: "bn128" };
}

let failed = 0;
for (const name of CIRCUITS) {
  try {
    const { zkey, vkey } = getLocalArtifactPaths(name);
    const vk = readJson(vkey);
    const web = readJson(path.join(REPO_ROOT, "apps/web/public/circuits", `${name}_vk.json`));
    const fromZkey = JSON.parse(JSON.stringify(await snarkjs.zKey.exportVerificationKey(zkey), (_, v) => (typeof v === "bigint" ? String(v) : v)));
    assert.ok(isDeepStrictEqual(web, vk), "the web copy of the verification key is different");
    assert.ok(isDeepStrictEqual(fromZkey, vk), "the proving key belongs to another verification key");

    const delta = G2.fromObject(big(vk.vk_delta_2));
    assert.ok(!G2.eq(G2.toAffine(G2.timesFr(G2.g, beaconDelta)), delta), "delta comes from the public beacon alone");
    assert.ok(!G2.eq(G2.fromObject(big(vk.vk_gamma_2)), delta), "delta equals gamma: phase 2 never ran");
    const signals = Array.from({ length: vk.nPublic }, (_, i) => String(1000 + i));
    assert.equal(await snarkjs.groth16.verify(vk, signals, forge(vk, signals)), false, "a forged proof was accepted");
    console.log(`  [ok] ${name}: keys match, forged proof refused`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

const fixture = readJson(path.join(REPO_ROOT, "contracts/zk-veil/tests/circom_groth16_fixture.json"));
const garrison = readJson(path.join(BUILD_DIR, "vkeys", "garrison_commit_vk.json"));
const [[x0, x1], [y0, y1]] = garrison.vk_delta_2;
if (fixture.vk.delta_g2 === [x1, x0, y1, y0].map(hex32).join("")) {
  console.log("  [ok] contract test fixture uses the same key");
} else {
  failed++;
  console.error("  [FAIL] contract test fixture uses another key: run scripts/generate-soroban-zk-fixture.mjs");
}

await curve.terminate();
process.exit(failed ? 1 : 0);
