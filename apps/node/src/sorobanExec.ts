import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  decompressBls12381G1,
  encodeGroth16ProofForSoroban,
  type NumericString,
  type SnarkjsProof,
} from '@hex-and-dagger/stellar-bridge';
import { loadDeployedContracts, loadSorobanZkVeilConfig } from './deployments.js';
import { CIRCUIT_ID_MAP } from './sorobanVerify.js';
import type { CircuitName } from './zk.js';

export interface TestnetFundResult {
  ok: true;
  address: string;
  funded: boolean;
  alreadyFunded?: boolean;
  alreadyFundedRecently?: boolean;
  xlmBalance: string;
  goldFaucetTxHash?: string;
  explorerAccountUrl: string;
}

export interface TestnetOnChainDeed {
  tokenId: number;
  q: number;
  r: number;
  realmId: number;
}

export interface TestnetBalanceParams {
  address: string;
  realmId?: number;
  ownedCoords?: Array<{ q: number; r: number }>;
}

export interface TestnetBalanceResult {
  ok: true;
  address: string;
  funded: boolean;
  xlmBalance: string;
  gldBalance: string;
  nftBalance: number;
  onChainDeeds: TestnetOnChainDeed[];
  explorerUrl: string;
}

export interface TestnetMintRelicParams {
  recipient: string;
  relicKind: number | string;
  name?: string;
  bonusDesc?: string;
  realmId?: number;
  tokenId?: number;
  powerBonus?: number;
  rarity?: number;
}

export interface TestnetMintRelicResult {
  ok: true;
  txHash: string;
  ledger: number;
  tokenId: number;
  contractId: string;
  explorerUrl: string;
  recipient: string;
  relicKind: number;
  powerBonus: number;
  rarity: number;
  name?: string;
  bonusDesc?: string;
  realmId?: number;
}

export interface EnsureRealmResult {
  ok: true;
  realmId: number;
  alreadyInitialized: boolean;
  txHash?: string;
  ledger?: number;
  explorerUrl?: string;
}

export type TestnetActionType =
  | 'verify_proof'
  | 'claim_stronghold'
  | 'commit_garrison'
  | 'launch_stealth_march'
  | 'upgrade_structure'
  | 'propose_treaty'
  | 'accept_treaty'
  | 'decline_treaty'
  | 'post_bounty'
  | 'cancel_bounty'
  | 'harvest_tile'
  | 'claim_rift_collapse'
  | 'submit_drand_pulse';

export interface TestnetBuildTxParams {
  action: TestnetActionType;
  address: string;
  args: Record<string, unknown>;
}

export interface TestnetBuildTxResult {
  ok: true;
  network: 'testnet';
  networkPassphrase: string;
  unsignedXdr: string;
  contractId: string;
  action: string;
  latestLedger: number;
  minResourceFee: string;
  cpuInstructions?: number;
  fallbackReason?: string;
}

export interface TestnetSubmitTxResult {
  ok: true;
  network: 'testnet';
  txHash: string;
  ledger: number;
  status: string;
  explorerUrl: string;
  action?: string;
  contractId?: string;
}

const DEFAULT_TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org';
const HORIZON_TESTNET_URL = 'https://horizon-testnet.stellar.org';
const FRIENDBOT_URL = 'https://friendbot.stellar.org';
const DEFAULT_EXPLORER_BASE = 'https://stellar.expert/explorer/testnet';
const DEFAULT_REALM_ID = 1;
const DEFAULT_BASE_FEE = '10000';
const TX_TIMEOUT_SECONDS = 180;
const SUBMIT_POLL_INTERVAL_MS = 1200;
const SUBMIT_POLL_TIMEOUT_MS = 30_000;
const FAUCET_GOLD_AMOUNT = 500_0000000n; // 500 GLD (7 decimals)
const FAUCET_GOLD_LOW_THRESHOLD = 150_0000000n; // 150 GLD
export const CLAIM_STARTING_UNITS = 10; // matches realm_core::STARTING_UNITS
export const CLAIM_BOND_GOLD = 100_0000000n; // matches realm_core::CLAIM_BOND_GOLD (100 GLD)

const STRUCTURE_KIND_MAP: Record<string, number> = {
  keep: 0,
  barracks: 1,
  watchtower: 2,
  vault: 3,
};

const RELIC_KIND_MAP: Record<string, number> = {
  cloak_of_fog: 0,
  rift_dagger: 1,
  crown_of_shards: 2,
  siege_horn: 3,
};

const DEFAULT_RELIC_STATS: Record<number, { powerBonus: number; rarity: number }> = {
  0: { powerBonus: 12, rarity: 2 },
  1: { powerBonus: 15, rarity: 3 },
  2: { powerBonus: 25, rarity: 4 },
  3: { powerBonus: 18, rarity: 2 },
};

const MAX_DEED_BALANCE_CHECKS = 12;
const DEFAULT_REALM_SPEED_BPS = 10_000;
const DEFAULT_GRID_SIZE = 16;
const MAX_GRID_SIZE = 32;
const ONE_GOLD_STROOPS = 10_000_000n;
const DEFAULT_COORD_DURATION_SECS = 3600n;

// Lazily verified on-chain realm IDs and their grid sizes (no hardcoded realmId > 2 cap)
const initializedRealms = new Set<number>();
const realmGridSizeCache = new Map<number, number>();
const initRealmInFlight = new Map<number, Promise<EnsureRealmResult>>();

const execFileAsync = promisify(execFile);
const deployerKeypairCache = new Map<string, Keypair | null>();
const deployerKeypairInFlight = new Map<string, Promise<Keypair | null>>();
let deployerTxQueue: Promise<unknown> = Promise.resolve();

/**
 * Serializes transactions signed by the single server deployer account so concurrent
 * requests (`testnet-fund`, `mint_relic`, `init_realm_with_size`) never collide on
 * the deployer's account sequence number (`tx_bad_seq`).
 */
function withDeployerLock<T>(task: () => Promise<T>): Promise<T> {
  const run = deployerTxQueue.then(task, task);
  deployerTxQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

const ACTION_DEFAULT_CIRCUIT: Partial<Record<TestnetBuildTxParams['action'], CircuitName>> = {
  verify_proof: 'garrison_commit',
  claim_stronghold: 'garrison_commit',
  commit_garrison: 'garrison_commit',
  launch_stealth_march: 'stealth_march',
};

export type SorobanContractName =
  | 'realm_core'
  | 'realm_assets'
  | 'zk_veil'
  | 'realm_gold'
  | 'rift_oracle';

const REALM_CORE_ERRORS: Record<number, string> = {
  1: 'Not authorized for this on-chain action (NotAuthorized)',
  2: 'Realm core contract is not initialized yet (NotInitialized)',
  3: 'Shard is already initialized on-chain (RealmAlreadyExists)',
  4: 'Shard not initialized on-chain yet (RealmNotFound)',
  5: 'Invalid hex coordinates for on-chain map (InvalidCoords)',
  6: 'Hex already claimed on-chain (TileAlreadyOwned)',
  7: 'Hex is not owned on-chain (TileNotOwned)',
  8: 'Wallet does not own this hex on-chain (NotTileOwner)',
  9: 'ZK proof unit cap mismatch or invalid proof (InvalidZkProof)',
  10: 'Invalid structure kind for upgrade (InvalidStructureKind)',
  11: 'Structure is already at max level on-chain (MaxLevelReached)',
  12: 'Invalid unit count specified (InvalidCount)',
  13: 'Hex unit capacity exceeded on-chain (UnitCapExceeded)',
  14: 'A Rift is already spawned on this hex (RiftAlreadySpawned)',
  15: 'Rift not found on-chain (RiftNotFound)',
  16: 'Rift is not ready for extraction yet (RiftNotReady)',
  17: 'Rift has already collapsed on-chain (RiftAlreadyCollapsed)',
  18: 'Wallet does not control this Rift on-chain (NotRiftController)',
  19: 'Invalid ZK scout query type (InvalidQueryType)',
  20: 'ZK scout request not found on-chain (ScoutReqNotFound)',
  21: 'ZK scout request already answered on-chain (ScoutAlreadyAnswered)',
  22: 'ZK scout request has expired on-chain (ScoutExpired)',
  23: 'Stealth march not found on-chain (MarchNotFound)',
  24: 'March is not in a valid state for this action (InvalidMarchState)',
  25: 'March has not arrived on-chain yet (MarchNotArrived)',
  26: 'March target is out of range (MarchOutOfRange)',
  27: 'ZK commitment preimage mismatch (InvalidCommitmentPreimage)',
  28: 'Invalid trap kind (InvalidTrapKind)',
  29: 'Warband not found on-chain (WarbandNotFound)',
  30: 'Active treaty already exists on-chain (TreatyAlreadyExists)',
  31: 'Treaty not found on-chain (TreatyNotFound)',
  32: 'Treaty has not expired yet (TreatyNotExpired)',
  33: 'Invalid token amount (InvalidAmount)',
  34: 'Bounty not found on-chain (BountyNotFound)',
  35: 'Bounty already claimed on-chain (BountyAlreadyClaimed)',
  36: 'Not eligible to claim this bounty (BountyNotEligible)',
  37: 'Cataclysm already triggered for this drand round (CataclysmAlreadyTriggered)',
  38: 'Invalid realm speed setting (InvalidSpeed)',
  39: 'Cannot sign a treaty with yourself (SelfTreatyNotAllowed)',
  40: 'Insufficient available units on this hex (InsufficientUnits)',
  41: 'Stealth march ZK commitment was already used (CommitmentAlreadyUsed)',
  42: 'Oathbreakers cannot join a Warband (OathbreakerForbidden)',
  43: 'Warband is already at max 5 members (WarbandFull)',
  44: 'Rift Dungeon has already been delved (RiftAlreadyDelved)',
  45: 'Hold the Rift for 10s before delving (DelveNotReady)',
  46: 'Treaty is no longer pending approval (TreatyNotPending)',
  47: 'Shard Season has already been crowned (SeasonAlreadyCrowned)',
  48: 'Maximum active treaties (16) reached on-chain (TooManyTreaties)',
  49: 'Invalid realm grid size — must be 1..=32 (InvalidGridSize)',
};

const REALM_ASSETS_ERRORS: Record<number, string> = {
  1: 'Not authorized to mint or modify this asset (NotAuthorized)',
  2: 'Realm assets admin is not configured (AdminNotSet)',
  3: 'NFT token ID already exists on-chain (TokenAlreadyExists)',
  4: 'On-chain asset metadata not found (MetadataNotFound)',
  5: 'Asset is not a Land Deed NFT (NotALandDeed)',
  6: 'Wallet does not own this Land Deed NFT (InvalidOwner)',
};

const ZK_VEIL_ERRORS: Record<number, string> = {
  1: 'ZK verifier admin is not configured (AdminNotSet)',
  2: 'Groth16 verification key not set for circuit (VkNotSet)',
  3: 'Invalid Groth16 verification key (InvalidVk)',
  4: 'ZK proof public input count mismatch (PublicInputLengthMismatch)',
  5: 'ZK public signal is out of BN254 scalar field range (ScalarOutOfRange)',
  6: 'Invalid Groth16 proof curve point (InvalidProofPoint)',
};

const REALM_GOLD_ERRORS: Record<number, string> = {
  1: 'Not authorized to mint Testnet GLD (NotAuthorized)',
  2: 'RealmGold admin is not configured (AdminNotSet)',
};

const RIFT_ORACLE_ERRORS: Record<number, string> = {
  1: 'Rift oracle admin is not configured (AdminNotSet)',
  2: 'Rift oracle beacon config is not set (ConfigNotSet)',
  3: 'drand round already submitted on-chain (RoundAlreadySubmitted)',
  4: 'Invalid BLS12-381 signature subgroup (InvalidSignatureSubgroup)',
  5: 'Invalid drand BLS12-381 signature (InvalidBlsSignature)',
  6: 'drand round not found on-chain (RoundNotFound)',
  7: 'Invalid BLS12-381 public key (InvalidPublicKey)',
  8: 'Invalid drand round number (InvalidRound)',
};

// Shared OpenZeppelin / Stellar Tokens SEP-41 & SEP-50 standard contract error codes
const STANDARD_TOKEN_ERRORS: Record<number, string> = {
  100: 'Insufficient Testnet GLD balance (InsufficientBalance)',
  200: 'NFT token does not exist on-chain yet (NonExistentToken)',
};

const CONTRACT_ERROR_MAPS: Record<SorobanContractName, Record<number, string>> = {
  realm_core: REALM_CORE_ERRORS,
  realm_assets: REALM_ASSETS_ERRORS,
  zk_veil: ZK_VEIL_ERRORS,
  realm_gold: REALM_GOLD_ERRORS,
  rift_oracle: RIFT_ORACLE_ERRORS,
};

/**
 * Converts cryptic Soroban RPC/HostError strings (such as `Error(Contract, #4)`)
 * into concise, human-readable explanations for players and logs.
 */
export function formatSorobanError(
  rawError: string,
  contractHint: SorobanContractName = 'realm_core',
): string {
  const text = typeof rawError === 'string' ? rawError.trim() : String(rawError ?? '');
  if (!text) return 'Unknown Soroban contract error';

  // Match explicit Soroban contract error codes: Error(Contract, #N)
  const codeMatch = text.match(/Error\(Contract,\s*#(\d+)\)/i);
  if (codeMatch?.[1]) {
    const code = Number(codeMatch[1]);
    const contractMap = CONTRACT_ERROR_MAPS[contractHint] ?? REALM_CORE_ERRORS;
    const mapped = STANDARD_TOKEN_ERRORS[code] ?? contractMap[code];
    if (mapped) {
      return mapped;
    }
    return `Soroban contract rejected action (error #${code})`;
  }

  // Match named variants if surfaced directly
  if (/InsufficientBalance|insufficient balance|resulting balance is not within/i.test(text)) {
    return 'Insufficient Testnet GLD balance';
  }
  if (/NonExistentToken/i.test(text)) {
    return STANDARD_TOKEN_ERRORS[200]!;
  }
  if (/InvalidAction|auth.*failed|not authorized|Error\(Auth,/i.test(text)) {
    return 'Wallet authorization failed for this on-chain action';
  }
  if (/ExceededLimit|budget|cpu.*limit|memory.*limit/i.test(text)) {
    return 'On-chain simulation exceeded Soroban resource budget';
  }
  if (/MissingValue|Error\(Storage,/i.test(text)) {
    return 'Required on-chain ledger state entry was not found';
  }
  if (/account not found/i.test(text)) {
    return 'Account not funded on Stellar Testnet yet — click Fund via Friendbot first!';
  }

  // Strip verbose diagnostic event logs so callers see only the core error line
  const cleaned = text
    .split(/\s+Event log\s+/i)[0]
    ?.replace(/^HostError:\s*/i, '')
    .trim();
  return (cleaned || text).slice(0, 240);
}

function validateTestnetAddress(address: string): string {
  const trimmed = typeof address === 'string' ? address.trim() : '';
  if (!trimmed || !StrKey.isValidEd25519PublicKey(trimmed)) {
    throw new Error(
      `Invalid Stellar public key "${trimmed}" (expected a G... Ed25519 address)`,
    );
  }
  return trimmed;
}

function getTestnetContext() {
  const deployed = loadDeployedContracts('testnet');
  const zkCfg = loadSorobanZkVeilConfig('testnet');
  if (!deployed || !zkCfg) {
    throw new Error(
      'Missing deployments/testnet.json configuration (requires public deployer and deployed contract IDs)',
    );
  }
  return {
    rpcUrl: zkCfg.rpcUrl || DEFAULT_TESTNET_RPC_URL,
    explorerBase: deployed.explorerBase || DEFAULT_EXPLORER_BASE,
    deployer: zkCfg.deployer,
    contracts: deployed.contracts,
  };
}

function getRpcServer(rpcUrl: string): rpc.Server {
  return new rpc.Server(rpcUrl, { allowHttp: false });
}

function extractCpuInstructions(sim: rpc.Api.SimulateTransactionSuccessResponse): number | undefined {
  try {
    const rawCost = (sim as unknown as { cost?: { cpuInsns?: string | number } }).cost;
    if (rawCost?.cpuInsns !== undefined) {
      const n = Number(rawCost.cpuInsns);
      if (Number.isFinite(n)) return n;
    }
    const resources = sim.transactionData?.build?.().resources?.();
    const insns = resources?.instructions?.();
    if (typeof insns === 'number' && Number.isFinite(insns)) {
      return insns;
    }
  } catch {
    // Optional telemetry field
  }
  return undefined;
}

function encodeProofStructScVal(
  proof: SnarkjsProof,
  publicSignals: readonly NumericString[],
): { proofVal: xdr.ScVal; publicInputsVal: xdr.ScVal; encoded: ReturnType<typeof encodeGroth16ProofForSoroban> } {
  const encoded = encodeGroth16ProofForSoroban(proof, publicSignals);

  const proofVal = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('a'),
      val: xdr.ScVal.scvBytes(Buffer.from(encoded.a.bytes)),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('b'),
      val: xdr.ScVal.scvBytes(Buffer.from(encoded.b.bytes)),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('c'),
      val: xdr.ScVal.scvBytes(Buffer.from(encoded.c.bytes)),
    }),
  ]);

  const publicInputsVal = xdr.ScVal.scvVec(
    encoded.publicSignals.map((sig) =>
      nativeToScVal(BigInt(`0x${sig.hex}`), { type: 'u256' }),
    ),
  );

  return { proofVal, publicInputsVal, encoded };
}

function toBytes32Buffer(value: unknown, label: string): Buffer {
  if (value instanceof Uint8Array) {
    if (value.byteLength !== 32) {
      throw new Error(`${label} must be 32 bytes (got ${value.byteLength})`);
    }
    return Buffer.from(value);
  }
  if (typeof value === 'bigint') {
    const hex = value.toString(16).padStart(64, '0');
    if (hex.length > 64) {
      throw new Error(`${label} exceeds 32 bytes`);
    }
    return Buffer.from(hex, 'hex');
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      throw new Error(`${label} is empty`);
    }
    if (/^0x[0-9a-fA-F]+$/.test(trimmed)) {
      const hex = trimmed.slice(2).padStart(64, '0');
      if (hex.length !== 64) {
        throw new Error(`${label} hex string exceeds 32 bytes`);
      }
      return Buffer.from(hex, 'hex');
    }
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      return Buffer.from(trimmed, 'hex');
    }
    if (/^\d+$/.test(trimmed)) {
      const hex = BigInt(trimmed).toString(16).padStart(64, '0');
      if (hex.length > 64) {
        throw new Error(`${label} integer exceeds 32 bytes`);
      }
      return Buffer.from(hex, 'hex');
    }
  }
  throw new Error(`Cannot encode ${label} as BytesN<32>`);
}

function toU32(value: unknown, fallback: number | undefined, label: string): number {
  const raw = value === undefined || value === null ? fallback : Number(value);
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 0xffff_ffff) {
    throw new Error(`Invalid u32 value for ${label}: ${String(value)}`);
  }
  return raw;
}

function toU64(value: unknown, fallback: bigint | undefined, label: string): bigint {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing u64 value for ${label}`);
  }
  let bi: bigint;
  if (typeof value === 'bigint') {
    bi = value;
  } else if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    bi = BigInt(value);
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    bi = BigInt(value.trim());
  } else {
    throw new Error(`Invalid u64 value for ${label}: ${String(value)}`);
  }
  if (bi < 0n || bi > 0xffff_ffff_ffff_ffffn) {
    throw new Error(`u64 value out of range for ${label}: ${bi.toString()}`);
  }
  return bi;
}

/**
 * Encodes a gold amount into 7-decimal SEP-41 RealmGold stroops (`i128`).
 * - Pass `explicitStroops` (or a `bigint`, or value >= 1_000_000) to specify raw stroops.
 * - Smaller integer/decimal numbers (e.g. `10` = 10 GLD) are converted via `× 10^7`.
 */
function toGoldStroops(value: unknown, label: string, explicitStroops = false): bigint {
  if (value === undefined || value === null || value === '') {
    throw new Error(`Missing gold amount for ${label}`);
  }
  if (typeof value === 'bigint') {
    if (value <= 0n) throw new Error(`${label} must be > 0`);
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const bi = BigInt(trimmed);
      if (bi <= 0n) throw new Error(`${label} must be > 0`);
      if (explicitStroops || bi >= 1_000_000n) return bi;
      return bi * ONE_GOLD_STROOPS;
    }
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum) && asNum > 0) {
      return explicitStroops ? BigInt(Math.round(asNum)) : BigInt(Math.round(asNum * 1e7));
    }
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    if (explicitStroops) return BigInt(Math.trunc(value));
    if (Number.isInteger(value) && value >= 1_000_000) return BigInt(value);
    return BigInt(Math.round(value * 1e7));
  }
  throw new Error(`Invalid gold amount for ${label}: ${String(value)}`);
}

/**
 * Encodes a `drand` BLS12-381 G1 signature hex string into uncompressed 96-byte `BytesN<96>`
 * for `rift_oracle::submit_drand_pulse`. Accepts either 96-byte uncompressed hex (192 chars)
 * or 48-byte compressed quicknet hex (96 chars, decompressed automatically).
 */
function toSignatureG1Bytes96(value: unknown): Buffer {
  if (value instanceof Uint8Array) {
    if (value.byteLength === 96) return Buffer.from(value);
    if (value.byteLength === 48) return Buffer.from(decompressBls12381G1(value));
    throw new Error(`drand signature must be 48 or 96 bytes (got ${value.byteLength})`);
  }
  if (typeof value !== 'string') {
    throw new Error('submit_drand_pulse requires args.signatureHex');
  }
  const hex = value.trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]+$/.test(hex)) {
    throw new Error('signatureHex must be a valid hex string');
  }
  if (hex.length === 192) {
    return Buffer.from(hex, 'hex');
  }
  if (hex.length === 96) {
    const compressed = new Uint8Array(Buffer.from(hex, 'hex'));
    return Buffer.from(decompressBls12381G1(compressed));
  }
  throw new Error(
    `signatureHex must be 96 hex chars (48B compressed) or 192 hex chars (96B uncompressed), got ${hex.length}`,
  );
}

function parseStructureKind(value: unknown): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3) {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized in STRUCTURE_KIND_MAP) {
      return STRUCTURE_KIND_MAP[normalized]!;
    }
    const parsed = Number(normalized);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 3) {
      return parsed;
    }
  }
  throw new Error(
    `Invalid structureKind "${String(value)}" (expected 0..3 or keep|barracks|watchtower|vault)`,
  );
}

function parseCircuitName(
  args: Record<string, unknown>,
  action: TestnetBuildTxParams['action'],
): CircuitName {
  if (typeof args.circuit === 'string' && args.circuit in CIRCUIT_ID_MAP) {
    return args.circuit as CircuitName;
  }
  if (args.circuitId !== undefined) {
    const cid = Number(args.circuitId);
    const match = (Object.entries(CIRCUIT_ID_MAP) as Array<[CircuitName, number]>).find(
      ([, id]) => id === cid,
    );
    if (match) return match[0];
  }
  const fallback = ACTION_DEFAULT_CIRCUIT[action];
  if (fallback) return fallback;
  return 'garrison_commit';
}

function extractProofArgs(args: Record<string, unknown>): {
  proof: SnarkjsProof;
  publicSignals: NumericString[];
} | null {
  const proof = args.proof;
  const publicSignals = args.publicSignals;
  if (!proof || typeof proof !== 'object' || !Array.isArray(publicSignals) || publicSignals.length === 0) {
    return null;
  }
  return {
    proof: proof as SnarkjsProof,
    publicSignals: publicSignals.map((s) => String(s)),
  };
}

function findNativeBalance(balances: unknown): string {
  if (!Array.isArray(balances)) return '0';
  const native = balances.find(
    (entry): entry is { asset_type?: string; balance?: string } =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      (entry as { asset_type?: string }).asset_type === 'native',
  );
  return typeof native?.balance === 'string' ? native.balance : '0';
}

async function isExecutableAsync(filePath: string): Promise<boolean> {
  try {
    await fs.promises.access(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveStellarBinaryAsync(): Promise<string | null> {
  const homes = new Set<string>();
  if (process.env.HOME) homes.add(process.env.HOME);
  try {
    const osHome = os.homedir();
    if (osHome) homes.add(osHome);
  } catch {
    // ignore
  }

  const candidates: string[] = [];
  for (const home of homes) {
    candidates.push(path.join(home, '.local', 'bin', 'stellar'));
  }
  candidates.push('/usr/local/bin/stellar', '/opt/homebrew/bin/stellar');

  if (process.env.PATH) {
    for (const dir of process.env.PATH.split(path.delimiter)) {
      if (dir) candidates.push(path.join(dir, 'stellar'));
    }
  }

  const seen = new Set<string>();
  for (const bin of candidates) {
    if (seen.has(bin)) continue;
    seen.add(bin);
    if (await isExecutableAsync(bin)) {
      return bin;
    }
  }

  try {
    const { stdout } = await execFileAsync('which', ['stellar'], {
      encoding: 'utf8',
      timeout: 3000,
    });
    const found = stdout.trim();
    if (found && (await isExecutableAsync(found))) {
      return found;
    }
  } catch {
    // Not found
  }
  return null;
}

/**
 * Loads and caches the local deployer Keypair asynchronously (single-flight, zero `execFileSync`
 * blocking on request paths). Never logs or returns secret seeds.
 */
async function loadLocalDeployerKeypairAsync(expectedPublicKey: string): Promise<Keypair | null> {
  if (deployerKeypairCache.has(expectedPublicKey)) {
    return deployerKeypairCache.get(expectedPublicKey) ?? null;
  }
  const existingFlight = deployerKeypairInFlight.get(expectedPublicKey);
  if (existingFlight) {
    return existingFlight;
  }

  const task = (async (): Promise<Keypair | null> => {
    const home = process.env.HOME || os.homedir();
    const identityDir = path.join(home, '.config', 'stellar', 'identity');
    try {
      await fs.promises.access(identityDir, fs.constants.R_OK);
    } catch {
      deployerKeypairCache.set(expectedPublicKey, null);
      return null;
    }

    const candidateNames = [
      process.env.STELLAR_IDENTITY,
      'hex-dagger-deployer',
      'testnet-deployer',
    ].filter((name): name is string => typeof name === 'string' && name.trim().length > 0);

    let stellarBin: string | null | undefined;

    for (const name of candidateNames) {
      const tomlPath = path.join(identityDir, `${name}.toml`);
      let content: string;
      try {
        content = await fs.promises.readFile(tomlPath, 'utf8');
      } catch {
        continue;
      }

      // Option 1: secret_key directly in identity TOML (never logged or returned)
      const match = content.match(/^\s*secret_key\s*=\s*"([^"]+)"/m);
      if (match?.[1] && StrKey.isValidEd25519SecretSeed(match[1])) {
        try {
          const kp = Keypair.fromSecret(match[1]);
          if (kp.publicKey() === expectedPublicKey) {
            deployerKeypairCache.set(expectedPublicKey, kp);
            return kp;
          }
        } catch {
          // Continue to CLI resolution
        }
      }

      // Option 2: seed_phrase resolved once via async `stellar keys secret <name>` CLI
      if (stellarBin === undefined) {
        stellarBin = await resolveStellarBinaryAsync();
      }
      if (stellarBin) {
        const binDir = path.dirname(stellarBin);
        const childEnv = {
          ...process.env,
          PATH: process.env.PATH ? `${binDir}${path.delimiter}${process.env.PATH}` : binDir,
        };
        try {
          const { stdout } = await execFileAsync(stellarBin, ['keys', 'secret', name], {
            encoding: 'utf8',
            env: childEnv,
            timeout: 8000,
          });
          const secret = stdout.trim();
          if (StrKey.isValidEd25519SecretSeed(secret)) {
            const kp = Keypair.fromSecret(secret);
            if (kp.publicKey() === expectedPublicKey) {
              deployerKeypairCache.set(expectedPublicKey, kp);
              return kp;
            }
          }
        } catch {
          // Ignore and try next identity candidate
        }
      }
    }

    deployerKeypairCache.set(expectedPublicKey, null);
    return null;
  })().finally(() => {
    deployerKeypairInFlight.delete(expectedPublicKey);
  });

  deployerKeypairInFlight.set(expectedPublicKey, task);
  return task;
}

async function readGoldBalance(
  rpcServer: rpc.Server,
  deployerPublicKey: string,
  goldContractId: string,
  accountAddress: string,
): Promise<bigint | null> {
  try {
    const gold = new Contract(goldContractId);
    const op = gold.call('balance', new Address(accountAddress).toScVal());
    const tx = new TransactionBuilder(new Account(deployerPublicKey, '0'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(op)
      .setTimeout(30)
      .build();
    const sim = await rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationSuccess(sim) && sim.result) {
      const val = scValToNative(sim.result.retval);
      if (typeof val === 'bigint') return val;
      if (typeof val === 'number' && Number.isFinite(val)) return BigInt(Math.trunc(val));
      if (typeof val === 'string' && /^-?\d+$/.test(val)) return BigInt(val);
    }
  } catch {
    // Non-fatal read error
  }
  return null;
}

async function maybeMintStarterGold(address: string): Promise<string | undefined> {
  try {
    const ctx = getTestnetContext();
    const deployerKp = await loadLocalDeployerKeypairAsync(ctx.deployer);
    if (!deployerKp) return undefined;

    const rpcServer = getRpcServer(ctx.rpcUrl);
    const currentBalance = await readGoldBalance(
      rpcServer,
      ctx.deployer,
      ctx.contracts.realm_gold,
      address,
    );
    if (currentBalance !== null && currentBalance >= FAUCET_GOLD_LOW_THRESHOLD) {
      return undefined;
    }

    return await withDeployerLock(async () => {
      const deployerAccount = await rpcServer.getAccount(ctx.deployer);
      const gold = new Contract(ctx.contracts.realm_gold);
      const op = gold.call(
        'mint',
        new Address(ctx.deployer).toScVal(),
        new Address(address).toScVal(),
        nativeToScVal(FAUCET_GOLD_AMOUNT, { type: 'i128' }),
      );
      const tx = new TransactionBuilder(deployerAccount, {
        fee: DEFAULT_BASE_FEE,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(op)
        .setTimeout(60)
        .build();

      const sim = await rpcServer.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim) || !rpc.Api.isSimulationSuccess(sim)) {
        const detail = rpc.Api.isSimulationError(sim)
          ? formatSorobanError(sim.error, 'realm_gold')
          : 'unexpected simulation response';
        console.warn(`[sorobanExec] Starter GLD mint simulation failed for ${address}: ${detail}`);
        return undefined;
      }

      const prepared = rpc.assembleTransaction(tx, sim).build();
      prepared.sign(deployerKp);
      const res = await submitSignedTestnetXdr(prepared.toXDR(), {
        action: 'realm_gold::mint',
        contractId: ctx.contracts.realm_gold,
      });
      return res.txHash;
    });
  } catch (err) {
    // Graceful degradation: Friendbot XLM funding still succeeds without GLD faucet
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[sorobanExec] Starter GLD mint skipped for ${address}: ${msg}`);
    return undefined;
  }
}

async function fetchAccountRecord(
  address: string,
): Promise<{ exists: boolean; xlmBalance: string }> {
  const url = `${HORIZON_TESTNET_URL}/accounts/${encodeURIComponent(address)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) {
    return { exists: false, xlmBalance: '0' };
  }
  if (!res.ok) {
    throw new Error(`Horizon Testnet account lookup failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { balances?: unknown };
  return {
    exists: true,
    xlmBalance: findNativeBalance(data.balances),
  };
}

function formatStroopsToDecimal(value: bigint, decimals = 7): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const factor = 10n ** BigInt(decimals);
  const whole = abs / factor;
  const fracRaw = (abs % factor).toString().padStart(decimals, '0').replace(/0+$/, '');
  const frac = fracRaw.length > 0 ? fracRaw : '0';
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

function parseRelicKind(value: unknown): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3) {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized in RELIC_KIND_MAP) {
      return RELIC_KIND_MAP[normalized]!;
    }
    const parsed = Number(normalized);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 3) {
      return parsed;
    }
  }
  throw new Error(
    `Invalid relicKind "${String(value)}" (expected 0..3 or cloak_of_fog|rift_dagger|crown_of_shards|siege_horn)`,
  );
}

async function readAssetsBalance(
  rpcServer: rpc.Server,
  deployerPublicKey: string,
  assetsContractId: string,
  accountAddress: string,
): Promise<number> {
  try {
    const assets = new Contract(assetsContractId);
    const op = assets.call('balance', new Address(accountAddress).toScVal());
    const tx = new TransactionBuilder(new Account(deployerPublicKey, '0'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(op)
      .setTimeout(30)
      .build();
    const sim = await rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationSuccess(sim) && sim.result) {
      const val = scValToNative(sim.result.retval);
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) return Math.trunc(n);
    }
  } catch {
    // Non-fatal read error
  }
  return 0;
}

async function readOnChainRealmStatus(
  rpcServer: rpc.Server,
  deployerPublicKey: string,
  realmCoreId: string,
  realmId: number,
): Promise<{ status: 'exists'; gridSize: number } | { status: 'not_found' }> {
  const core = new Contract(realmCoreId);
  const tx = new TransactionBuilder(new Account(deployerPublicKey, '0'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(core.call('get_realm', xdr.ScVal.scvU32(realmId)))
    .setTimeout(30)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationSuccess(sim)) {
    let gridSize = DEFAULT_GRID_SIZE;
    if (sim.result) {
      try {
        const val = scValToNative(sim.result.retval) as { grid_size?: number | bigint } | null;
        const parsed = Number(val?.grid_size);
        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_GRID_SIZE) {
          gridSize = parsed;
        }
      } catch {
        // Fallback to DEFAULT_GRID_SIZE
      }
    }
    realmGridSizeCache.set(realmId, gridSize);
    return { status: 'exists', gridSize };
  }
  if (rpc.Api.isSimulationError(sim)) {
    if (/Error\(Contract,\s*#4\)|RealmNotFound/i.test(sim.error)) {
      return { status: 'not_found' };
    }
    throw new Error(
      `realm_core::get_realm(${realmId}) simulation failed: ${formatSorobanError(sim.error, 'realm_core')}`,
    );
  }
  throw new Error(`realm_core::get_realm(${realmId}) returned an unexpected simulation response`);
}

/**
 * Ensures `realmId` is initialized on Stellar Testnet `realm_core`.
 * Works for ANY `realmId >= 1` (no artificial `realmId > 2` cap). Checks
 * `realm_core::get_realm(realmId)` lazily, caches its `grid_size`, and auto-invokes
 * `realm_core::init_realm_with_size` using the cached async deployer identity if missing.
 */
export async function ensureOnChainRealmInitialized(
  realmId: number,
  gridSize?: number,
): Promise<EnsureRealmResult> {
  const rid = toU32(realmId, undefined, 'realmId');
  if (rid === 0) {
    throw new Error('realmId must be >= 1');
  }
  const desiredGridSize =
    gridSize !== undefined
      ? toU32(gridSize, DEFAULT_GRID_SIZE, 'gridSize')
      : realmGridSizeCache.get(rid) ?? DEFAULT_GRID_SIZE;
  if (desiredGridSize < 1 || desiredGridSize > MAX_GRID_SIZE) {
    throw new Error(`gridSize must be between 1 and ${MAX_GRID_SIZE} (got ${desiredGridSize})`);
  }
  if (initializedRealms.has(rid)) {
    return { ok: true, realmId: rid, alreadyInitialized: true };
  }
  const existingFlight = initRealmInFlight.get(rid);
  if (existingFlight) {
    return existingFlight;
  }

  const run = (async (): Promise<EnsureRealmResult> => {
    const ctx = getTestnetContext();
    const rpcServer = getRpcServer(ctx.rpcUrl);
    const res = await readOnChainRealmStatus(
      rpcServer,
      ctx.deployer,
      ctx.contracts.realm_core,
      rid,
    );
    if (res.status === 'exists') {
      initializedRealms.add(rid);
      return { ok: true, realmId: rid, alreadyInitialized: true };
    }

    const deployerKp = await loadLocalDeployerKeypairAsync(ctx.deployer);
    if (!deployerKp) {
      throw new Error(
        `Shard #${rid} is not initialized on Testnet realm_core and no local deployer identity was found to run init_realm_with_size`,
      );
    }

    return await withDeployerLock(async () => {
      const deployerAccount = await rpcServer.getAccount(ctx.deployer);
      const seed32 = crypto
        .createHash('sha256')
        .update(`hex-and-dagger:realm:${rid}`)
        .digest();
      const core = new Contract(ctx.contracts.realm_core);
      const op = core.call(
        'init_realm_with_size',
        new Address(ctx.deployer).toScVal(),
        xdr.ScVal.scvU32(rid),
        xdr.ScVal.scvU32(DEFAULT_REALM_SPEED_BPS),
        xdr.ScVal.scvBytes(seed32),
        xdr.ScVal.scvU32(desiredGridSize),
      );
      const tx = new TransactionBuilder(deployerAccount, {
        fee: DEFAULT_BASE_FEE,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(op)
        .setTimeout(60)
        .build();

      const sim = await rpcServer.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) {
        if (/Error\(Contract,\s*#3\)|RealmAlreadyExists/i.test(sim.error)) {
          initializedRealms.add(rid);
          return { ok: true, realmId: rid, alreadyInitialized: true };
        }
        throw new Error(
          `realm_core::init_realm_with_size(${rid}, ${desiredGridSize}) simulation failed: ${formatSorobanError(sim.error, 'realm_core')}`,
        );
      }
      if (!rpc.Api.isSimulationSuccess(sim)) {
        throw new Error(
          `realm_core::init_realm_with_size(${rid}, ${desiredGridSize}) returned an unexpected simulation response`,
        );
      }

      const prepared = rpc.assembleTransaction(tx, sim).build();
      prepared.sign(deployerKp);
      const submitRes = await submitSignedTestnetXdr(prepared.toXDR(), {
        action: 'init_realm_with_size',
        contractId: ctx.contracts.realm_core,
      });
      initializedRealms.add(rid);
      realmGridSizeCache.set(rid, desiredGridSize);
      return {
        ok: true,
        realmId: rid,
        alreadyInitialized: false,
        txHash: submitRes.txHash,
        ledger: submitRes.ledger,
        explorerUrl: submitRes.explorerUrl,
      };
    });
  })();

  initRealmInFlight.set(rid, run);
  try {
    return await run;
  } finally {
    initRealmInFlight.delete(rid);
  }
}

/**
 * Returns the native XLM balance on Stellar Testnet via Horizon (`'0'` if unfunded).
 */
export async function getTestnetXlmBalance(address: string): Promise<string> {
  const addr = validateTestnetAddress(address);
  const record = await fetchAccountRecord(addr);
  return record.xlmBalance;
}

/**
 * Returns enriched Stellar Testnet balance telemetry: native XLM, live SEP-41 `realm_gold`
 * balance, live SEP-50 `realm_assets` NFT count, and verified on-chain Land Deed NFTs.
 * Accepts either `{ address, realmId?, ownedCoords? }` or a plain `address` string.
 */
export async function getTestnetBalance(
  params: TestnetBalanceParams | string,
): Promise<TestnetBalanceResult> {
  const normalized: TestnetBalanceParams =
    typeof params === 'string' ? { address: params } : params;
  const addr = validateTestnetAddress(normalized.address);
  const ctx = getTestnetContext();
  const rpcServer = getRpcServer(ctx.rpcUrl);
  const realmId =
    normalized.realmId !== undefined
      ? toU32(normalized.realmId, DEFAULT_REALM_ID, 'realmId')
      : DEFAULT_REALM_ID;

  const [record, rawGld, nftBalance] = await Promise.all([
    fetchAccountRecord(addr),
    readGoldBalance(rpcServer, ctx.deployer, ctx.contracts.realm_gold, addr),
    readAssetsBalance(rpcServer, ctx.deployer, ctx.contracts.realm_assets, addr),
  ]);

  const coordsToCheck = Array.isArray(normalized.ownedCoords)
    ? normalized.ownedCoords
        .filter(
          (c): c is { q: number; r: number } =>
            Boolean(c) &&
            typeof c === 'object' &&
            Number.isInteger(c.q) &&
            Number.isInteger(c.r) &&
            c.q >= 0 &&
            c.q < MAX_GRID_SIZE &&
            c.r >= 0 &&
            c.r < MAX_GRID_SIZE,
        )
        .slice(0, MAX_DEED_BALANCE_CHECKS)
    : [];

  const onChainDeeds: TestnetOnChainDeed[] = [];
  if (coordsToCheck.length > 0) {
    const deedChecks = await Promise.allSettled(
      coordsToCheck.map(async ({ q, r }) => {
        const res = await getOnChainDeedOwner(realmId, q, r);
        return { ...res, q, r };
      }),
    );
    for (const check of deedChecks) {
      if (check.status === 'fulfilled' && check.value.owner === addr) {
        onChainDeeds.push({
          tokenId: check.value.tokenId,
          q: check.value.q,
          r: check.value.r,
          realmId,
        });
      }
    }
  }

  return {
    ok: true,
    address: addr,
    funded: record.exists,
    xlmBalance: record.xlmBalance,
    gldBalance: formatStroopsToDecimal(rawGld ?? 0n, 7),
    nftBalance,
    onChainDeeds,
    explorerUrl: `${ctx.explorerBase}/account/${addr}`,
  };
}

/**
 * Mints a real SEP-50 Relic NFT on Stellar Testnet `realm_assets::mint_relic` using
 * the authorized local deployer/minter keypair, waits for JSON-RPC confirmation,
 * and returns the confirmed transaction receipt and minted tokenId.
 */
export async function mintTestnetRelicNft(
  params: TestnetMintRelicParams,
): Promise<TestnetMintRelicResult> {
  const recipient = validateTestnetAddress(params.recipient);
  const relicKindId = parseRelicKind(params.relicKind);
  const defaults = DEFAULT_RELIC_STATS[relicKindId] ?? { powerBonus: 15, rarity: 2 };
  const powerBonus = toU32(params.powerBonus, defaults.powerBonus, 'powerBonus');
  const rarity = toU32(params.rarity, defaults.rarity, 'rarity');
  const realmId =
    params.realmId !== undefined ? toU32(params.realmId, DEFAULT_REALM_ID, 'realmId') : undefined;

  const ctx = getTestnetContext();
  const deployerKp = await loadLocalDeployerKeypairAsync(ctx.deployer);
  if (!deployerKp) {
    throw new Error(
      'Local deployer identity is not available on this node to sign realm_assets::mint_relic',
    );
  }

  const tokenId =
    params.tokenId !== undefined
      ? toU32(params.tokenId, undefined, 'tokenId')
      : ((0x8000_0000 | (crypto.randomBytes(4).readUInt32BE(0) & 0x7fff_ffff)) >>> 0);

  const rpcServer = getRpcServer(ctx.rpcUrl);
  const submitRes = await withDeployerLock(async () => {
    const deployerAccount = await rpcServer.getAccount(ctx.deployer);
    const assets = new Contract(ctx.contracts.realm_assets);
    const op = assets.call(
      'mint_relic',
      new Address(ctx.deployer).toScVal(),
      new Address(recipient).toScVal(),
      xdr.ScVal.scvU32(tokenId),
      xdr.ScVal.scvU32(relicKindId),
      xdr.ScVal.scvU32(powerBonus),
      xdr.ScVal.scvU32(rarity),
    );

    const tx = new TransactionBuilder(deployerAccount, {
      fee: DEFAULT_BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(op)
      .setTimeout(60)
      .build();

    const sim = await rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(
        `realm_assets::mint_relic simulation failed: ${formatSorobanError(sim.error, 'realm_assets')}`,
      );
    }
    if (!rpc.Api.isSimulationSuccess(sim)) {
      throw new Error('realm_assets::mint_relic returned an unexpected simulation response');
    }

    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(deployerKp);
    return submitSignedTestnetXdr(prepared.toXDR(), {
      action: 'mint_relic',
      contractId: ctx.contracts.realm_assets,
    });
  });

  return {
    ok: true,
    txHash: submitRes.txHash,
    ledger: submitRes.ledger,
    tokenId,
    contractId: ctx.contracts.realm_assets,
    explorerUrl: submitRes.explorerUrl,
    recipient,
    relicKind: relicKindId,
    powerBonus,
    rarity,
    ...(params.name ? { name: params.name } : {}),
    ...(params.bonusDesc ? { bonusDesc: params.bonusDesc } : {}),
    ...(realmId !== undefined ? { realmId } : {}),
  };
}

/**
 * Deterministic SEP-50 Land Deed token ID matching `realm_assets::deed_token_id`:
 * `1 + realm_id * 10_000 + q * 100 + r`.
 */
export function computeDeedTokenId(realmId: number, q: number, r: number): number {
  const rid = toU32(realmId, undefined, 'realmId');
  const qv = toU32(q, undefined, 'q');
  const rv = toU32(r, undefined, 'r');
  return 1 + rid * 10_000 + qv * 100 + rv;
}

/**
 * Queries `realm_assets::owner_of(token_id)` on Stellar Testnet via read-only simulation
 * to verify real on-chain SEP-50 NFT ownership (Land Deed or Relic; `owner: null` if unminted).
 */
export async function getOnChainAssetOwner(
  tokenId: number,
): Promise<{ tokenId: number; owner: string | null }> {
  const tid = toU32(tokenId, undefined, 'tokenId');
  const ctx = getTestnetContext();
  const rpcServer = getRpcServer(ctx.rpcUrl);
  const assets = new Contract(ctx.contracts.realm_assets);
  const tx = new TransactionBuilder(new Account(ctx.deployer, '0'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(assets.call('owner_of', xdr.ScVal.scvU32(tid)))
    .setTimeout(30)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationSuccess(sim) && sim.result) {
    const val = scValToNative(sim.result.retval);
    return { tokenId: tid, owner: val ? String(val) : null };
  }
  if (rpc.Api.isSimulationError(sim)) {
    // stellar_tokens::non_fungible::Base::owner_of panics with Error(Contract, #200)
    // (NonExistentToken) when the token has not been minted yet.
    if (/Error\(Contract,\s*#200\)|NonExistentToken|MetadataNotFound/i.test(sim.error)) {
      return { tokenId: tid, owner: null };
    }
    throw new Error(
      `realm_assets::owner_of(${tid}) simulation failed: ${formatSorobanError(sim.error, 'realm_assets')}`,
    );
  }
  throw new Error(`realm_assets::owner_of(${tid}) returned an unexpected simulation response`);
}

/**
 * Queries `realm_assets::owner_of(token_id)` on Stellar Testnet via read-only simulation
 * to verify real on-chain SEP-50 Land Deed NFT ownership (`owner: null` if unminted).
 */
export async function getOnChainDeedOwner(
  realmId: number,
  q: number,
  r: number,
): Promise<{ tokenId: number; owner: string | null }> {
  return getOnChainAssetOwner(computeDeedTokenId(realmId, q, r));
}

const FUND_COOLDOWN_MS = 5 * 60_000;
const lastFundedAt = new Map<string, number>();

/**
 * Funds a Stellar Testnet account via Friendbot (10,000 XLM) if it does not yet exist.
 * When a local deployer identity is available and the player's RealmGold balance is low,
 * also mints 500 GLD via `realm_gold::mint` (degrades gracefully if unavailable).
 */
export async function fundTestnetAccount(address: string): Promise<TestnetFundResult> {
  const addr = validateTestnetAddress(address);
  const ctx = getTestnetContext();
  const explorerAccountUrl = `${ctx.explorerBase}/account/${addr}`;

  const now = Date.now();
  const prevFunded = lastFundedAt.get(addr);
  if (prevFunded !== undefined && now - prevFunded < FUND_COOLDOWN_MS) {
    const existing = await fetchAccountRecord(addr);
    return {
      ok: true,
      address: addr,
      funded: false,
      alreadyFunded: existing.exists,
      alreadyFundedRecently: true,
      xlmBalance: existing.xlmBalance,
      explorerAccountUrl,
    };
  }

  let funded = false;
  let alreadyFunded = false;
  let xlmBalance = '0';

  const existing = await fetchAccountRecord(addr);
  if (existing.exists) {
    alreadyFunded = true;
    xlmBalance = existing.xlmBalance;
  } else {
    const fbRes = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(addr)}`, {
      signal: AbortSignal.timeout(25_000),
    });
    if (!fbRes.ok) {
      const body = await fbRes.text().catch(() => '');
      throw new Error(
        `Friendbot funding failed (HTTP ${fbRes.status})${body ? `: ${body.slice(0, 240)}` : ''}`,
      );
    }
    funded = true;
    const updated = await fetchAccountRecord(addr);
    xlmBalance = updated.xlmBalance;
  }

  const goldFaucetTxHash = await maybeMintStarterGold(addr);
  lastFundedAt.set(addr, Date.now());

  return {
    ok: true,
    address: addr,
    funded,
    ...(alreadyFunded ? { alreadyFunded: true } : {}),
    xlmBalance,
    ...(goldFaucetTxHash ? { goldFaucetTxHash } : {}),
    explorerAccountUrl,
  };
}

function isAccountNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /account not found|not found|404/i.test(msg);
}

async function simulateAndAssemble(params: {
  rpcServer: rpc.Server;
  sourceAccount: Account;
  operation: xdr.Operation;
  contractId: string;
  action: string;
  contractHint?: SorobanContractName;
}): Promise<TestnetBuildTxResult> {
  const { rpcServer, sourceAccount, operation, contractId, action, contractHint } = params;
  const freshSource = new Account(sourceAccount.accountId(), sourceAccount.sequenceNumber());
  const tx = new TransactionBuilder(freshSource, {
    fee: DEFAULT_BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(operation)
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(
      `Soroban simulation failed for ${action}: ${formatSorobanError(sim.error, contractHint)}`,
    );
  }
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Soroban simulation returned an unexpected response for ${action}`);
  }

  const assembled = rpc.assembleTransaction(tx, sim).build();
  const cpuInstructions = extractCpuInstructions(sim);

  return {
    ok: true,
    network: 'testnet',
    networkPassphrase: Networks.TESTNET,
    unsignedXdr: assembled.toXDR(),
    contractId,
    action,
    latestLedger: sim.latestLedger,
    minResourceFee: sim.minResourceFee ?? '0',
    ...(cpuInstructions !== undefined ? { cpuInstructions } : {}),
  };
}

function buildVerifyProofOperation(params: {
  zkVeilContractId: string;
  circuit: CircuitName;
  proof: SnarkjsProof;
  publicSignals: readonly NumericString[];
}): xdr.Operation {
  const circuitId = CIRCUIT_ID_MAP[params.circuit];
  if (circuitId === undefined) {
    throw new Error(`Unsupported ZK circuit "${String(params.circuit)}"`);
  }
  const { proofVal, publicInputsVal } = encodeProofStructScVal(
    params.proof,
    params.publicSignals,
  );
  const zkVeil = new Contract(params.zkVeilContractId);
  return zkVeil.call(
    'verify_proof',
    xdr.ScVal.scvU32(circuitId),
    proofVal,
    publicInputsVal,
  );
}

function isTileAlreadyOwnedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Error\(Contract,\s*#6\)|TileAlreadyOwned/i.test(msg);
}

function isInsufficientGoldError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Error\(Contract,\s*#100\)|InsufficientBalance|insufficient balance|insufficient Testnet GLD/i.test(
    msg,
  );
}

/**
 * Builds, simulates, and assembles an unsigned Soroban Testnet transaction XDR
 * ready for client-side wallet signing (e.g. Freighter or ephemeral Ed25519 keypair).
 */
export async function buildTestnetTx(
  params: TestnetBuildTxParams,
): Promise<TestnetBuildTxResult> {
  const addr = validateTestnetAddress(params.address);
  const ctx = getTestnetContext();
  const rpcServer = getRpcServer(ctx.rpcUrl);
  const args = params.args ?? {};
  const allowVerifyFallback = args.allowVerifyFallback !== false;

  const realmId = toU32(args.realmId ?? args.realm_id, DEFAULT_REALM_ID, 'realmId');
  const requestedGridSize =
    args.gridSize !== undefined || args.grid_size !== undefined
      ? toU32(args.gridSize ?? args.grid_size, DEFAULT_GRID_SIZE, 'gridSize')
      : undefined;

  const needsRealmCore =
    params.action !== 'verify_proof' && params.action !== 'submit_drand_pulse';
  if (needsRealmCore && !initializedRealms.has(realmId)) {
    try {
      await ensureOnChainRealmInitialized(realmId, requestedGridSize);
    } catch (err) {
      // Allow simulation to report real contract error for read/non-claim actions if deployer unavailable
      if (params.action === 'claim_stronghold') {
        throw err;
      }
    }
  }
  const shardGridSize =
    requestedGridSize ?? realmGridSizeCache.get(realmId) ?? MAX_GRID_SIZE;
  const maxCoord = Math.min(Math.max(shardGridSize, 1), MAX_GRID_SIZE);

  let sourceAccount: Account;
  try {
    sourceAccount = await rpcServer.getAccount(addr);
  } catch (err) {
    if (isAccountNotFoundError(err)) {
      throw new Error(
        'Account not funded on Stellar Testnet yet — click Fund via Friendbot first!',
      );
    }
    throw err;
  }

  const realmCoreId = ctx.contracts.realm_core;
  const zkVeilId = ctx.contracts.zk_veil;
  const riftOracleId = ctx.contracts.rift_oracle;
  const realmCore = new Contract(realmCoreId);
  const proofBundle = extractProofArgs(args);
  const circuit = parseCircuitName(args, params.action);

  const runVerifyFallback = async (fallbackReason: string): Promise<TestnetBuildTxResult> => {
    if (!proofBundle) {
      throw new Error(
        `Cannot fall back to zk_veil::verify_proof for ${params.action}: missing proof/publicSignals`,
      );
    }
    const op = buildVerifyProofOperation({
      zkVeilContractId: zkVeilId,
      circuit,
      proof: proofBundle.proof,
      publicSignals: proofBundle.publicSignals,
    });
    const res = await simulateAndAssemble({
      rpcServer,
      sourceAccount,
      operation: op,
      contractId: zkVeilId,
      action: 'verify_proof (anchored)',
      contractHint: 'zk_veil',
    });
    return {
      ...res,
      fallbackReason,
    };
  };

  if (params.action === 'verify_proof') {
    if (!proofBundle) {
      throw new Error('verify_proof requires args.proof and args.publicSignals');
    }
    const op = buildVerifyProofOperation({
      zkVeilContractId: zkVeilId,
      circuit,
      proof: proofBundle.proof,
      publicSignals: proofBundle.publicSignals,
    });
    return simulateAndAssemble({
      rpcServer,
      sourceAccount,
      operation: op,
      contractId: zkVeilId,
      action: 'verify_proof',
      contractHint: 'zk_veil',
    });
  }

  if (params.action === 'submit_drand_pulse') {
    const round = toU64(args.round ?? args.drandRound ?? args.drand_round, undefined, 'round');
    const sigBytes = toSignatureG1Bytes96(
      args.signatureHex ?? args.signature_hex ?? args.signatureG1 ?? args.signature,
    );
    const oracle = new Contract(riftOracleId);
    const op = oracle.call(
      'submit_drand_pulse',
      nativeToScVal(round, { type: 'u64' }),
      xdr.ScVal.scvBytes(sigBytes),
    );
    return simulateAndAssemble({
      rpcServer,
      sourceAccount,
      operation: op,
      contractId: riftOracleId,
      action: 'submit_drand_pulse',
      contractHint: 'rift_oracle',
    });
  }

  let op: xdr.Operation;
  let claimCoords: { q: number; r: number } | null = null;

  if (params.action === 'claim_stronghold') {
    if (!proofBundle) {
      throw new Error('claim_stronghold requires args.proof and args.publicSignals');
    }
    const q = toU32(args.q, undefined, 'q');
    const r = toU32(args.r, undefined, 'r');
    if (q >= maxCoord || r >= maxCoord) {
      throw new Error(
        `Invalid stronghold coordinates (${q},${r}) — shard #${realmId} grid_size is ${maxCoord} (0..${maxCoord - 1})`,
      );
    }
    if (proofBundle.publicSignals.length >= 3) {
      const provedMaxUnits = Number(proofBundle.publicSignals[2]);
      if (!Number.isInteger(provedMaxUnits) || provedMaxUnits !== CLAIM_STARTING_UNITS) {
        throw new Error(
          `claim_stronghold proof maxTotalUnits mismatch: realm_core requires STARTING_UNITS=${CLAIM_STARTING_UNITS}, got ${String(proofBundle.publicSignals[2])}`,
        );
      }
    }
    const { proofVal } = encodeProofStructScVal(proofBundle.proof, proofBundle.publicSignals);
    const commitmentSource = args.commitment ?? proofBundle.publicSignals[0];
    const commitmentBytes = toBytes32Buffer(commitmentSource, 'commitment');
    if (args.commitment !== undefined && proofBundle.publicSignals[0] !== undefined) {
      const signalBytes = toBytes32Buffer(proofBundle.publicSignals[0], 'publicSignals[0]');
      if (!commitmentBytes.equals(signalBytes)) {
        throw new Error(
          'claim_stronghold commitment does not match proof publicSignals[0]',
        );
      }
    }
    const threatTier = toU32(
      args.threatTier ?? args.threat_tier ?? proofBundle.publicSignals[1],
      undefined,
      'threatTier',
    );
    claimCoords = { q, r };

    op = realmCore.call(
      'claim_stronghold',
      new Address(addr).toScVal(),
      xdr.ScVal.scvU32(realmId),
      xdr.ScVal.scvU32(q),
      xdr.ScVal.scvU32(r),
      xdr.ScVal.scvBytes(commitmentBytes),
      xdr.ScVal.scvU32(threatTier),
      proofVal,
    );
  } else if (params.action === 'commit_garrison') {
    if (!proofBundle) {
      throw new Error('commit_garrison requires args.proof and args.publicSignals');
    }
    const q = toU32(args.q, undefined, 'q');
    const r = toU32(args.r, undefined, 'r');
    if (q >= maxCoord || r >= maxCoord) {
      throw new Error(
        `Invalid stronghold coordinates (${q},${r}) — shard #${realmId} grid_size is ${maxCoord} (0..${maxCoord - 1})`,
      );
    }
    const { proofVal } = encodeProofStructScVal(proofBundle.proof, proofBundle.publicSignals);
    const commitmentSource = args.commitment ?? proofBundle.publicSignals[0];
    const commitmentBytes = toBytes32Buffer(commitmentSource, 'commitment');
    if (args.commitment !== undefined && proofBundle.publicSignals[0] !== undefined) {
      const signalBytes = toBytes32Buffer(proofBundle.publicSignals[0], 'publicSignals[0]');
      if (!commitmentBytes.equals(signalBytes)) {
        throw new Error(
          'commit_garrison commitment does not match proof publicSignals[0]',
        );
      }
    }
    const threatTier = toU32(
      args.threatTier ?? args.threat_tier ?? proofBundle.publicSignals[1],
      undefined,
      'threatTier',
    );

    op = realmCore.call(
      'commit_garrison',
      new Address(addr).toScVal(),
      xdr.ScVal.scvU32(realmId),
      xdr.ScVal.scvU32(q),
      xdr.ScVal.scvU32(r),
      xdr.ScVal.scvBytes(commitmentBytes),
      xdr.ScVal.scvU32(threatTier),
      proofVal,
    );
  } else if (params.action === 'launch_stealth_march') {
    if (!proofBundle) {
      throw new Error('launch_stealth_march requires args.proof and args.publicSignals');
    }
    const fromQ = toU32(
      args.fromQ ?? args.from_q ?? args.originQ ?? proofBundle.publicSignals[2],
      undefined,
      'fromQ',
    );
    const fromR = toU32(
      args.fromR ?? args.from_r ?? args.originR ?? proofBundle.publicSignals[3],
      undefined,
      'fromR',
    );
    if (fromQ >= maxCoord || fromR >= maxCoord) {
      throw new Error(
        `Invalid origin coordinates (${fromQ},${fromR}) — shard #${realmId} grid_size is ${maxCoord} (0..${maxCoord - 1})`,
      );
    }
    const { proofVal } = encodeProofStructScVal(proofBundle.proof, proofBundle.publicSignals);
    const commitmentSource =
      args.marchCommitment ?? args.march_commitment ?? args.commitment ?? proofBundle.publicSignals[0];
    const commitmentBytes = toBytes32Buffer(commitmentSource, 'marchCommitment');
    if (
      (args.marchCommitment !== undefined ||
        args.march_commitment !== undefined ||
        args.commitment !== undefined) &&
      proofBundle.publicSignals[0] !== undefined
    ) {
      const signalBytes = toBytes32Buffer(proofBundle.publicSignals[0], 'publicSignals[0]');
      if (!commitmentBytes.equals(signalBytes)) {
        throw new Error(
          'launch_stealth_march commitment does not match proof publicSignals[0]',
        );
      }
    }
    const squadSize = toU32(
      args.squadSize ?? args.squad_size ?? proofBundle.publicSignals[1],
      undefined,
      'squadSize',
    );
    if (squadSize < 1) {
      throw new Error('launch_stealth_march squadSize must be >= 1');
    }

    op = realmCore.call(
      'launch_stealth_march',
      new Address(addr).toScVal(),
      xdr.ScVal.scvU32(realmId),
      xdr.ScVal.scvU32(fromQ),
      xdr.ScVal.scvU32(fromR),
      xdr.ScVal.scvBytes(commitmentBytes),
      xdr.ScVal.scvU32(squadSize),
      proofVal,
    );
  } else if (params.action === 'upgrade_structure') {
    const q = toU32(args.q, undefined, 'q');
    const r = toU32(args.r, undefined, 'r');
    if (q >= maxCoord || r >= maxCoord) {
      throw new Error(
        `Invalid stronghold coordinates (${q},${r}) — shard #${realmId} grid_size is ${maxCoord} (0..${maxCoord - 1})`,
      );
    }
    const structureKind = parseStructureKind(
      args.structureKind ?? args.structure_kind ?? args.structure,
    );

    op = realmCore.call(
      'upgrade_structure',
      new Address(addr).toScVal(),
      xdr.ScVal.scvU32(realmId),
      xdr.ScVal.scvU32(q),
      xdr.ScVal.scvU32(r),
      xdr.ScVal.scvU32(structureKind),
    );
  } else if (params.action === 'propose_treaty') {
    const partner = validateTestnetAddress(
      String(args.partner ?? args.partnerAddress ?? args.partner_address ?? ''),
    );
    const hasExplicitStroops = args.bondStroops !== undefined || args.bond_stroops !== undefined;
    const bondStroops = toGoldStroops(
      args.bondStroops ?? args.bond_stroops ?? args.bondAmount ?? args.bond_amount ?? args.bondGold ?? args.bondEach,
      'bondAmount',
      hasExplicitStroops,
    );
    const durationSecs = toU64(
      args.durationSecs ?? args.duration_secs,
      DEFAULT_COORD_DURATION_SECS,
      'durationSecs',
    );
    op = realmCore.call(
      'propose_treaty',
      new Address(addr).toScVal(),
      new Address(partner).toScVal(),
      nativeToScVal(bondStroops, { type: 'i128' }),
      nativeToScVal(durationSecs, { type: 'u64' }),
    );
  } else if (params.action === 'accept_treaty') {
    const proposer = validateTestnetAddress(String(args.proposer ?? ''));
    op = realmCore.call(
      'accept_treaty',
      new Address(addr).toScVal(),
      new Address(proposer).toScVal(),
    );
  } else if (params.action === 'decline_treaty') {
    const partyA = validateTestnetAddress(String(args.partyA ?? args.party_a ?? ''));
    const partyB = validateTestnetAddress(String(args.partyB ?? args.party_b ?? ''));
    op = realmCore.call(
      'decline_treaty',
      new Address(addr).toScVal(),
      new Address(partyA).toScVal(),
      new Address(partyB).toScVal(),
    );
  } else if (params.action === 'post_bounty') {
    const targetQ = toU32(args.targetQ ?? args.target_q ?? args.q, undefined, 'targetQ');
    const targetR = toU32(args.targetR ?? args.target_r ?? args.r, undefined, 'targetR');
    if (targetQ >= maxCoord || targetR >= maxCoord) {
      throw new Error(
        `Invalid bounty coordinates (${targetQ},${targetR}) — shard #${realmId} grid_size is ${maxCoord} (0..${maxCoord - 1})`,
      );
    }
    const targetLord = validateTestnetAddress(
      String(args.targetLord ?? args.target_lord ?? ''),
    );
    const hasExplicitStroops =
      args.rewardStroops !== undefined || args.reward_stroops !== undefined;
    const rewardStroops = toGoldStroops(
      args.rewardStroops ?? args.reward_stroops ?? args.rewardAmount ?? args.reward_amount ?? args.rewardGold,
      'rewardAmount',
      hasExplicitStroops,
    );
    const durationSecs = toU64(
      args.durationSecs ?? args.duration_secs,
      DEFAULT_COORD_DURATION_SECS,
      'durationSecs',
    );
    // args.kind is accepted as optional off-chain metadata
    op = realmCore.call(
      'post_bounty',
      new Address(addr).toScVal(),
      xdr.ScVal.scvU32(realmId),
      xdr.ScVal.scvU32(targetQ),
      xdr.ScVal.scvU32(targetR),
      new Address(targetLord).toScVal(),
      nativeToScVal(rewardStroops, { type: 'i128' }),
      nativeToScVal(durationSecs, { type: 'u64' }),
    );
  } else if (params.action === 'cancel_bounty') {
    const bountyId = toU64(args.bountyId ?? args.bounty_id, undefined, 'bountyId');
    op = realmCore.call(
      'cancel_bounty',
      new Address(addr).toScVal(),
      nativeToScVal(bountyId, { type: 'u64' }),
    );
  } else if (params.action === 'harvest_tile') {
    const q = toU32(args.q, undefined, 'q');
    const r = toU32(args.r, undefined, 'r');
    if (q >= maxCoord || r >= maxCoord) {
      throw new Error(
        `Invalid tile coordinates (${q},${r}) — shard #${realmId} grid_size is ${maxCoord} (0..${maxCoord - 1})`,
      );
    }
    op = realmCore.call(
      'harvest_tile',
      new Address(addr).toScVal(),
      xdr.ScVal.scvU32(realmId),
      xdr.ScVal.scvU32(q),
      xdr.ScVal.scvU32(r),
    );
  } else if (params.action === 'claim_rift_collapse') {
    const riftId = toU64(args.riftId ?? args.rift_id, undefined, 'riftId');
    const drandRound = toU64(
      args.drandRound ?? args.drand_round,
      riftId,
      'drandRound',
    );
    op = realmCore.call(
      'claim_rift_collapse',
      new Address(addr).toScVal(),
      xdr.ScVal.scvU32(realmId),
      nativeToScVal(riftId, { type: 'u64' }),
      nativeToScVal(drandRound, { type: 'u64' }),
    );
  } else {
    throw new Error(`Unsupported Testnet transaction action "${String(params.action)}"`);
  }

  try {
    return await simulateAndAssemble({
      rpcServer,
      sourceAccount,
      operation: op,
      contractId: realmCoreId,
      action: params.action,
      contractHint: 'realm_core',
    });
  } catch (err) {
    if (allowVerifyFallback && proofBundle) {
      if (params.action === 'claim_stronghold' && claimCoords) {
        if (isTileAlreadyOwnedError(err)) {
          return runVerifyFallback(
            `Hex (${claimCoords.q},${claimCoords.r}) already claimed on-chain (TileAlreadyOwned)`,
          );
        }
        if (isInsufficientGoldError(err)) {
          const gldBal = await readGoldBalance(
            rpcServer,
            ctx.deployer,
            ctx.contracts.realm_gold,
            addr,
          );
          const balDetail = gldBal === 0n ? ' (0 GLD)' : gldBal !== null ? ` (${Number(gldBal) / 1e7} GLD)` : '';
          return runVerifyFallback(
            `Insufficient Testnet GLD balance for the 100 GLD claim bond${balDetail}`,
          );
        }
        const gldBal = await readGoldBalance(
          rpcServer,
          ctx.deployer,
          ctx.contracts.realm_gold,
          addr,
        );
        if (gldBal === 0n) {
          return runVerifyFallback(
            'Insufficient Testnet GLD balance (0 GLD) for the 100 GLD claim bond',
          );
        }
        throw err;
      }

      const reason = err instanceof Error ? err.message : String(err);
      return runVerifyFallback(formatSorobanError(reason, 'realm_core'));
    }
    throw err;
  }
}

export const buildUnsignedTestnetActionTx = buildTestnetTx;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface RawRpcGetTransactionResult {
  status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND' | string;
  ledger?: number;
  resultXdr?: string;
}

/**
 * Calls Soroban RPC `getTransaction` directly over JSON-RPC so Protocol 25
 * `TransactionMetaV4` (union switch 4) does not crash `@stellar/stellar-sdk@13.3.0`'s
 * `TransactionMeta` XDR parser (`Bad union switch: 4`).
 */
async function fetchRawTransactionStatus(
  rpcUrl: string,
  txHash: string,
): Promise<RawRpcGetTransactionResult> {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getTransaction',
      params: { hash: txHash },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Soroban RPC getTransaction HTTP ${res.status} for tx ${txHash}`);
  }
  const payload = (await res.json()) as {
    result?: RawRpcGetTransactionResult;
    error?: { code?: number; message?: string };
  };
  if (payload.error) {
    throw new Error(
      `Soroban RPC getTransaction error (${payload.error.code ?? 'unknown'}): ${payload.error.message ?? 'unknown error'}`,
    );
  }
  return payload.result ?? { status: 'NOT_FOUND' };
}

/**
 * Submits a signed Stellar Testnet transaction XDR via Soroban RPC and polls until confirmation.
 */
export async function submitSignedTestnetXdr(
  signedXdr: string,
  meta?: { action?: string; contractId?: string },
): Promise<TestnetSubmitTxResult> {
  const xdrTrimmed = typeof signedXdr === 'string' ? signedXdr.trim() : '';
  if (!xdrTrimmed) {
    throw new Error('signedXdr must be a non-empty base64 XDR string');
  }

  const ctx = getTestnetContext();
  const rpcServer = getRpcServer(ctx.rpcUrl);
  const parsedTx = TransactionBuilder.fromXDR(xdrTrimmed, Networks.TESTNET);

  const sendRes = await rpcServer.sendTransaction(parsedTx);
  const txHash = sendRes.hash;

  if (sendRes.status === 'ERROR') {
    const errXdr = sendRes.errorResult ? sendRes.errorResult.toXDR('base64') : '';
    throw new Error(
      `Soroban sendTransaction rejected tx ${txHash}${errXdr ? ` (result: ${errXdr})` : ''}`,
    );
  }
  if (sendRes.status === 'TRY_AGAIN_LATER') {
    throw new Error(
      `Soroban RPC is busy (TRY_AGAIN_LATER) for tx ${txHash} — please retry shortly`,
    );
  }

  const deadline = Date.now() + SUBMIT_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const txRes = await fetchRawTransactionStatus(ctx.rpcUrl, txHash);
    if (txRes.status === 'SUCCESS') {
      return {
        ok: true,
        network: 'testnet',
        txHash,
        ledger: Number(txRes.ledger ?? 0),
        status: 'SUCCESS',
        explorerUrl: `${ctx.explorerBase}/tx/${txHash}`,
        ...(meta?.action ? { action: meta.action } : {}),
        ...(meta?.contractId ? { contractId: meta.contractId } : {}),
      };
    }
    if (txRes.status === 'FAILED') {
      const resultXdr = typeof txRes.resultXdr === 'string' ? txRes.resultXdr : '';
      throw new Error(
        `Stellar Testnet transaction ${txHash} FAILED on ledger ${txRes.ledger ?? 'unknown'}${resultXdr ? ` (${resultXdr})` : ''}`,
      );
    }
    await sleep(SUBMIT_POLL_INTERVAL_MS);
  }

  throw new Error(
    `Timed out waiting for Stellar Testnet confirmation of tx ${txHash} after ${SUBMIT_POLL_TIMEOUT_MS / 1000}s`,
  );
}
