import * as snarkjs from "snarkjs";
import { buildPoseidon } from "circomlibjs";

export type BigNumberish = bigint | number | string;

export type CircuitName = "garrison_commit" | "scout_response" | "stealth_march";

export const TrapType = {
  None: 0,
  SpikePits: 1,
  ArcaneSnare: 2,
  DecoyBanner: 3,
} as const;
export type TrapTypeValue = (typeof TrapType)[keyof typeof TrapType];

export const ScoutQueryType = {
  Vanguard: 0,
  Ranger: 1,
  Arcanist: 2,
  Raider: 3,
  TrapArmed: 4,
} as const;
export type ScoutQueryTypeValue = (typeof ScoutQueryType)[keyof typeof ScoutQueryType];

export interface Groth16Proof {
  pi_a: [string, string, string];
  pi_b: [[string, string], [string, string], [string, string]];
  pi_c: [string, string, string];
  protocol: string;
  curve: string;
}

export type VerificationKey = Record<string, unknown>;

export interface CircuitArtifactPaths {
  wasm: string;
  zkey: string;
  vkey: string;
}

export interface ProveOptions {
  /** Base URL or directory path for circuit files (default: "/circuits"). */
  basePath?: string;
  /** Optional explicit path/URL override for the circuit .wasm file. */
  wasmPath?: string;
  /** Optional explicit path/URL override for the circuit _final.zkey file. */
  zkeyPath?: string;
}

export interface GarrisonCommitInput {
  vanguard: BigNumberish;
  ranger: BigNumberish;
  arcanist: BigNumberish;
  raider: BigNumberish;
  trap: BigNumberish;
  salt: BigNumberish;
  maxTotalUnits: BigNumberish;
}

export interface GarrisonCommitProofResult {
  proof: Groth16Proof;
  /** [commitment, threatTier, maxTotalUnits] */
  publicSignals: string[];
  commitment: string;
  threatTier: number;
  maxTotalUnits: number;
  proveTimeMs: number;
}

export interface ScoutResponseInput {
  vanguard: BigNumberish;
  ranger: BigNumberish;
  arcanist: BigNumberish;
  raider: BigNumberish;
  trap: BigNumberish;
  salt: BigNumberish;
  commitment: BigNumberish;
  queryType: BigNumberish;
  threshold: BigNumberish;
}

export interface ScoutResponseProofResult {
  proof: Groth16Proof;
  /** [meetsThreshold, commitment, queryType, threshold] */
  publicSignals: string[];
  meetsThreshold: boolean;
  commitment: string;
  queryType: number;
  threshold: number;
  proveTimeMs: number;
}

export interface StealthMarchInput {
  targetQ: BigNumberish;
  targetR: BigNumberish;
  vanguard: BigNumberish;
  ranger: BigNumberish;
  arcanist: BigNumberish;
  raider: BigNumberish;
  salt: BigNumberish;
  originQ: BigNumberish;
  originR: BigNumberish;
  maxRange: BigNumberish;
  maxSquadUnits: BigNumberish;
}

export interface StealthMarchProofResult {
  proof: Groth16Proof;
  /** [marchCommitment, squadSize, originQ, originR, maxRange, maxSquadUnits] */
  publicSignals: string[];
  marchCommitment: string;
  squadSize: number;
  originQ: number;
  originR: number;
  maxRange: number;
  maxSquadUnits: number;
  proveTimeMs: number;
}

type PoseidonInstance = Awaited<ReturnType<typeof buildPoseidon>>;

let poseidonPromise: Promise<PoseidonInstance> | null = null;

async function getPoseidon(): Promise<PoseidonInstance> {
  if (!poseidonPromise) {
    poseidonPromise = buildPoseidon();
  }
  return poseidonPromise;
}

/**
 * Computes a BN254 Poseidon hash matching circomlib's Poseidon(n) template.
 * Returns the canonical decimal field string (matching snarkjs publicSignals).
 */
export async function poseidonHash(inputs: BigNumberish[]): Promise<string> {
  const poseidon = await getPoseidon();
  const fieldInputs = inputs.map((v) => BigInt(v));
  const raw = poseidon(fieldInputs);
  return poseidon.F.toString(raw, 10);
}

/**
 * Computes a BN254 Poseidon hash as a 0x-prefixed 32-byte big-endian hex string.
 */
export async function poseidonHashHex(inputs: BigNumberish[]): Promise<string> {
  const dec = await poseidonHash(inputs);
  return "0x" + BigInt(dec).toString(16).padStart(64, "0");
}

/**
 * Computes the garrison Poseidon(6) commitment:
 * Poseidon([vanguard, ranger, arcanist, raider, trap, salt]).
 */
export async function computeGarrisonCommitment(params: {
  vanguard: BigNumberish;
  ranger: BigNumberish;
  arcanist: BigNumberish;
  raider: BigNumberish;
  trap: BigNumberish;
  salt: BigNumberish;
}): Promise<string> {
  return poseidonHash([
    params.vanguard,
    params.ranger,
    params.arcanist,
    params.raider,
    params.trap,
    params.salt,
  ]);
}

/**
 * Computes the stealth march Poseidon(7) commitment:
 * Poseidon([targetQ, targetR, vanguard, ranger, arcanist, raider, salt]).
 */
export async function computeMarchCommitment(params: {
  targetQ: BigNumberish;
  targetR: BigNumberish;
  vanguard: BigNumberish;
  ranger: BigNumberish;
  arcanist: BigNumberish;
  raider: BigNumberish;
  salt: BigNumberish;
}): Promise<string> {
  return poseidonHash([
    params.targetQ,
    params.targetR,
    params.vanguard,
    params.ranger,
    params.arcanist,
    params.raider,
    params.salt,
  ]);
}

/**
 * Computes the exact threatTier matching garrison_commit.circom.
 */
export function computeThreatTier(totalUnits: number, trap: number): number {
  let baseTier = 0;
  if (totalUnits >= 26) baseTier = 3;
  else if (totalUnits >= 11) baseTier = 2;
  else if (totalUnits >= 1) baseTier = 1;

  if (trap === TrapType.DecoyBanner && baseTier < 3) {
    return baseTier + 1;
  }
  return baseTier;
}

/**
 * Computes exact axial hex distance: (|dq| + |dr| + |dq + dr|) / 2.
 */
export function computeHexDistance(
  originQ: number,
  originR: number,
  targetQ: number,
  targetR: number,
): number {
  const dq = targetQ - originQ;
  const dr = targetR - originR;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/**
 * Generates a cryptographically random 248-bit salt safely below the BN254 scalar prime.
 */
export function randomFieldSalt(): string {
  const bytes = new Uint8Array(31);
  globalThis.crypto.getRandomValues(bytes);
  let acc = 0n;
  for (const b of bytes) {
    acc = (acc << 8n) | BigInt(b);
  }
  return acc.toString(10);
}

/**
 * Returns default browser-served artifact URLs for a circuit under `basePath`.
 */
export function getCircuitArtifactPaths(
  name: CircuitName,
  basePath = "/circuits",
): CircuitArtifactPaths {
  const prefix = basePath.replace(/\/+$/, "");
  return {
    wasm: `${prefix}/${name}.wasm`,
    zkey: `${prefix}/${name}_final.zkey`,
    vkey: `${prefix}/${name}_vk.json`,
  };
}

function pickCircuitSignals<T extends object, K extends keyof T>(
  input: T,
  keys: readonly K[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keys) {
    out[String(k)] = BigInt(input[k] as BigNumberish).toString(10);
  }
  return out;
}

const vkeyCache = new Map<string, Promise<VerificationKey>>();

async function resolveVkey(
  name: CircuitName,
  vkeyOrUrl?: VerificationKey | string,
): Promise<VerificationKey> {
  if (vkeyOrUrl && typeof vkeyOrUrl === "object") {
    return vkeyOrUrl;
  }
  const url = typeof vkeyOrUrl === "string" ? vkeyOrUrl : getCircuitArtifactPaths(name).vkey;
  let cached = vkeyCache.get(url);
  if (!cached) {
    cached = fetch(url).then((res) => {
      if (!res.ok) {
        throw new Error(`Failed to load verification key from ${url}: HTTP ${res.status}`);
      }
      return res.json() as Promise<VerificationKey>;
    });
    vkeyCache.set(url, cached);
  }
  return cached;
}

function resolveProvePaths(name: CircuitName, options?: ProveOptions) {
  const defaults = getCircuitArtifactPaths(name, options?.basePath ?? "/circuits");
  return {
    wasm: options?.wasmPath ?? defaults.wasm,
    zkey: options?.zkeyPath ?? defaults.zkey,
  };
}

export async function proveGarrisonCommit(
  input: GarrisonCommitInput,
  options?: ProveOptions,
): Promise<GarrisonCommitProofResult> {
  const { wasm, zkey } = resolveProvePaths("garrison_commit", options);
  const signals = pickCircuitSignals(input, [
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
    proof: proof as Groth16Proof,
    publicSignals,
    commitment: publicSignals[0],
    threatTier: Number(publicSignals[1]),
    maxTotalUnits: Number(publicSignals[2]),
    proveTimeMs,
  };
}

export async function verifyGarrisonCommit(
  proof: Groth16Proof,
  publicSignals: string[],
  vkeyOrUrl?: VerificationKey | string,
): Promise<boolean> {
  const vkey = await resolveVkey("garrison_commit", vkeyOrUrl);
  return snarkjs.groth16.verify(vkey, publicSignals, proof);
}

export async function proveScoutResponse(
  input: ScoutResponseInput,
  options?: ProveOptions,
): Promise<ScoutResponseProofResult> {
  const { wasm, zkey } = resolveProvePaths("scout_response", options);
  const signals = pickCircuitSignals(input, [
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
    proof: proof as Groth16Proof,
    publicSignals,
    meetsThreshold: publicSignals[0] === "1",
    commitment: publicSignals[1],
    queryType: Number(publicSignals[2]),
    threshold: Number(publicSignals[3]),
    proveTimeMs,
  };
}

export async function verifyScoutResponse(
  proof: Groth16Proof,
  publicSignals: string[],
  vkeyOrUrl?: VerificationKey | string,
): Promise<boolean> {
  const vkey = await resolveVkey("scout_response", vkeyOrUrl);
  return snarkjs.groth16.verify(vkey, publicSignals, proof);
}

export async function proveStealthMarch(
  input: StealthMarchInput,
  options?: ProveOptions,
): Promise<StealthMarchProofResult> {
  const { wasm, zkey } = resolveProvePaths("stealth_march", options);
  const signals = pickCircuitSignals(input, [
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
    proof: proof as Groth16Proof,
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

export async function verifyStealthMarch(
  proof: Groth16Proof,
  publicSignals: string[],
  vkeyOrUrl?: VerificationKey | string,
): Promise<boolean> {
  const vkey = await resolveVkey("stealth_march", vkeyOrUrl);
  return snarkjs.groth16.verify(vkey, publicSignals, proof);
}
