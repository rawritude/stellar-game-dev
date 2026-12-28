/**
 * Node.js ESM prover/verifier and Poseidon helper for HEX & DAGGER circuits.
 * Automatically resolves local compiled artifacts under circuits/build/.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as snarkjs from "snarkjs";
import { buildPoseidon } from "circomlibjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const BUILD_DIR = path.join(__dirname, "build");

export const TrapType = {
  None: 0,
  SpikePits: 1,
  ArcaneSnare: 2,
  DecoyBanner: 3,
};

export const ScoutQueryType = {
  Vanguard: 0,
  Ranger: 1,
  Arcanist: 2,
  Raider: 3,
  TrapArmed: 4,
};

let poseidonPromise = null;

async function getPoseidon() {
  if (!poseidonPromise) {
    poseidonPromise = buildPoseidon();
  }
  return poseidonPromise;
}

export async function poseidonHash(inputs) {
  const poseidon = await getPoseidon();
  const raw = poseidon(inputs.map((v) => BigInt(v)));
  return poseidon.F.toString(raw, 10);
}

export async function poseidonHashHex(inputs) {
  const dec = await poseidonHash(inputs);
  return "0x" + BigInt(dec).toString(16).padStart(64, "0");
}

export async function computeGarrisonCommitment({ vanguard, ranger, arcanist, raider, trap, salt }) {
  return poseidonHash([vanguard, ranger, arcanist, raider, trap, salt]);
}

export async function computeMarchCommitment({ targetQ, targetR, vanguard, ranger, arcanist, raider, salt }) {
  return poseidonHash([targetQ, targetR, vanguard, ranger, arcanist, raider, salt]);
}

export function computeThreatTier(totalUnits, trap) {
  let baseTier = 0;
  if (totalUnits >= 26) baseTier = 3;
  else if (totalUnits >= 11) baseTier = 2;
  else if (totalUnits >= 1) baseTier = 1;
  return trap === TrapType.DecoyBanner && baseTier < 3 ? baseTier + 1 : baseTier;
}

export function computeHexDistance(originQ, originR, targetQ, targetR) {
  const ax1 = originQ - (originR >> 1);
  const ax2 = targetQ - (targetR >> 1);
  const dq = ax2 - ax1;
  const dr = targetR - originR;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

export function randomFieldSalt() {
  const bytes = new Uint8Array(31);
  globalThis.crypto.getRandomValues(bytes);
  let acc = 0n;
  for (const b of bytes) acc = (acc << 8n) | BigInt(b);
  return acc.toString(10);
}

export function getLocalArtifactPaths(name) {
  return {
    r1cs: path.join(BUILD_DIR, `${name}.r1cs`),
    wasm: path.join(BUILD_DIR, `${name}_js`, `${name}.wasm`),
    // The copy the browser downloads is the only one in git, so every prover uses the same keys.
    zkey: path.join(__dirname, "../apps/web/public/circuits", `${name}_final.zkey`),
    vkey: path.join(BUILD_DIR, "vkeys", `${name}_vk.json`),
  };
}

const vkeyCache = new Map();

export function loadVerificationKey(name) {
  if (!vkeyCache.has(name)) {
    const { vkey } = getLocalArtifactPaths(name);
    vkeyCache.set(name, JSON.parse(fs.readFileSync(vkey, "utf8")));
  }
  return vkeyCache.get(name);
}

function pickSignals(input, keys) {
  const out = {};
  for (const k of keys) {
    out[k] = BigInt(input[k]).toString(10);
  }
  return out;
}

export async function proveGarrisonCommit(input) {
  const { wasm, zkey } = getLocalArtifactPaths("garrison_commit");
  const signals = pickSignals(input, [
    "vanguard",
    "ranger",
    "arcanist",
    "raider",
    "trap",
    "salt",
    "maxTotalUnits",
  ]);
  const start = performance.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(signals, wasm, zkey);
  const proveTimeMs = Math.round(performance.now() - start);
  return {
    proof,
    publicSignals,
    commitment: publicSignals[0],
    threatTier: Number(publicSignals[1]),
    maxTotalUnits: Number(publicSignals[2]),
    proveTimeMs,
  };
}

export async function verifyGarrisonCommit(proof, publicSignals, vkey = loadVerificationKey("garrison_commit")) {
  return snarkjs.groth16.verify(vkey, publicSignals, proof);
}

export async function proveScoutResponse(input) {
  const { wasm, zkey } = getLocalArtifactPaths("scout_response");
  const signals = pickSignals(input, [
    "vanguard",
    "ranger",
    "arcanist",
    "raider",
    "trap",
    "salt",
    "commitment",
    "queryType",
    "threshold",
  ]);
  const start = performance.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(signals, wasm, zkey);
  const proveTimeMs = Math.round(performance.now() - start);
  return {
    proof,
    publicSignals,
    meetsThreshold: publicSignals[0] === "1",
    commitment: publicSignals[1],
    queryType: Number(publicSignals[2]),
    threshold: Number(publicSignals[3]),
    proveTimeMs,
  };
}

export async function verifyScoutResponse(proof, publicSignals, vkey = loadVerificationKey("scout_response")) {
  return snarkjs.groth16.verify(vkey, publicSignals, proof);
}

export async function proveStealthMarch(input) {
  const { wasm, zkey } = getLocalArtifactPaths("stealth_march");
  const signals = pickSignals(input, [
    "targetQ",
    "targetR",
    "vanguard",
    "ranger",
    "arcanist",
    "raider",
    "salt",
    "originQ",
    "originR",
    "maxRange",
    "maxSquadUnits",
  ]);
  const start = performance.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(signals, wasm, zkey);
  const proveTimeMs = Math.round(performance.now() - start);
  return {
    proof,
    publicSignals,
    marchCommitment: publicSignals[0],
    squadSize: Number(publicSignals[1]),
    originQ: Number(publicSignals[2]),
    originR: Number(publicSignals[3]),
    maxRange: Number(publicSignals[4]),
    maxSquadUnits: Number(publicSignals[5]),
    proveTimeMs,
  };
}

export async function verifyStealthMarch(proof, publicSignals, vkey = loadVerificationKey("stealth_march")) {
  return snarkjs.groth16.verify(vkey, publicSignals, proof);
}
