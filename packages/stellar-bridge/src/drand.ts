// League of Entropy `drand` quicknet BLS12-381 bridge for Soroban CAP-59 (`rift-oracle`).
//
// `drand` quicknet emits unchained threshold BLS12-381 signatures every 3 seconds
// using `bls-unchained-g1-rfc9380`:
//   - Signatures are 48-byte compressed BLS12-381 G1 points (min-sig scheme).
//   - Group public key is a 96-byte compressed BLS12-381 G2 point.
//   - Signed message for round `r` is `SHA256(be64(r))` with RFC 9380 DST below.
//   - `randomness` is `SHA256(compressed_signature_48_bytes)`.
//
// Soroban's `rift-oracle::submit_drand_pulse(round, signature_g1: BytesN<96>)`
// expects the uncompressed 96-byte BLS12-381 G1 affine point (`X || Y` in BE).
// This module performs pure-BigInt decompression (`y = (x^3 + 4)^((p+1)/4) mod p`)
// with zero external dependencies.

import { bytesToHex, hexToBytes } from './bn254.ts';

/** Official League of Entropy `drand` quicknet mainnet chain hash. */
export const DRAND_QUICKNET_CHAIN_HASH =
  '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971';

/** Official `drand` quicknet compressed 96-byte BLS12-381 G2 group public key (hex). */
export const DRAND_QUICKNET_PUBLIC_KEY =
  '83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a';

/** Official `drand` quicknet group hash. */
export const DRAND_QUICKNET_GROUP_HASH =
  'f477d5c89f21a17c863a7f937c6a6d15859414d2be09cd448d4279af331c5d3e';

/** Official `drand` quicknet beacon ID. */
export const DRAND_QUICKNET_BEACON_ID = 'quicknet';

/** Official `drand` quicknet RFC 9380 scheme ID. */
export const DRAND_QUICKNET_SCHEME_ID = 'bls-unchained-g1-rfc9380';

/** RFC 9380 hash-to-curve Domain Separation Tag (matches `contracts/rift-oracle/src/lib.rs`). */
export const DRAND_QUICKNET_DST = 'BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_';

/** Beacon emission period in seconds. */
export const DRAND_QUICKNET_PERIOD_SECONDS = 3;

/** Genesis Unix timestamp in seconds (2023-08-23T15:09:27Z). */
export const DRAND_QUICKNET_GENESIS_TIME = 1692803367;

/** Primary and backup HTTP endpoints for `drand` quicknet latest pulse. */
export const DRAND_QUICKNET_LATEST_URLS = [
  `https://api.drand.sh/${DRAND_QUICKNET_CHAIN_HASH}/public/latest`,
  `https://drand.cloudflare.com/${DRAND_QUICKNET_CHAIN_HASH}/public/latest`,
] as const;

export const DRAND_QUICKNET_CONFIG = {
  chainHash: DRAND_QUICKNET_CHAIN_HASH,
  publicKey: DRAND_QUICKNET_PUBLIC_KEY,
  groupHash: DRAND_QUICKNET_GROUP_HASH,
  beaconId: DRAND_QUICKNET_BEACON_ID,
  schemeId: DRAND_QUICKNET_SCHEME_ID,
  dst: DRAND_QUICKNET_DST,
  periodSeconds: DRAND_QUICKNET_PERIOD_SECONDS,
  genesisTime: DRAND_QUICKNET_GENESIS_TIME,
  latestUrl: DRAND_QUICKNET_LATEST_URLS[0],
} as const;

export const BLS12_381_G1_COMPRESSED_LENGTH = 48;
export const BLS12_381_G1_UNCOMPRESSED_LENGTH = 96;

/** BLS12-381 base field modulus `p` (`p === 3 mod 4`). */
export const BLS12_381_FIELD_MODULUS =
  0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;

/** `(p - 1) / 2` used by Zcash/IETF G1 compression (matches `BLS12_381_HALF_P_BE` in `rift-oracle`). */
export const BLS12_381_HALF_P = (BLS12_381_FIELD_MODULUS - 1n) >> 1n;

/** `(p + 1) / 4` for fast square roots mod `p`. */
const BLS12_381_SQRT_EXP = (BLS12_381_FIELD_MODULUS + 1n) >> 2n;

/** Canonical BLS12-381 G1 generator in 48-byte compressed Zcash/IETF format. */
export const BLS12_381_G1_GENERATOR_COMPRESSED =
  '97f1d3a73197d7942695638c4fa9ac0fc3688c4f9774b905a14e3a3f171bac586c55e83ff97a1aeffb3af00adb22c6bb';

export interface DrandPulseResult {
  round: number;
  /** 32-byte randomness hex (64 lowercase hex chars). */
  randomness: string;
  /** 48-byte BLS12-381 G1 min-sig compressed signature hex (96 lowercase hex chars). */
  signature: string;
  source: 'drand-quicknet' | 'local-bls-beacon';
  timestamp: number;
}

export interface FetchDrandOptions {
  /** Abort timeout per endpoint in milliseconds (default: 4000). */
  timeoutMs?: number;
  /** Optional custom endpoints (defaults to official League of Entropy URLs). */
  endpoints?: readonly string[];
  /** Override current wall-clock time (ms) for deterministic testing. */
  nowMs?: number;
  /** Force deterministic fallback without issuing network requests. */
  forceFallback?: boolean;
  /** Optional seed prefix for deterministic fallback randomness. */
  fallbackSeed?: string;
}

export interface EncodedDrandPulseForSoroban {
  chainHash: string;
  round: number;
  roundBigInt: bigint;
  /** 8-byte big-endian encoding of `round`. */
  roundBeBytes: Uint8Array;
  roundBeHex: string;
  /** 32-byte randomness (`BytesN<32>` in `rift-oracle`). */
  randomnessBytes: Uint8Array;
  randomnessHex: string;
  /** 48-byte compressed BLS12-381 G1 min-sig signature as returned by `drand` quicknet. */
  signatureBytes: Uint8Array;
  signatureHex: string;
  /**
   * 96-byte uncompressed BLS12-381 G1 affine point (`X || Y` big-endian) ready for
   * Soroban CAP-59 `rift-oracle::submit_drand_pulse(round, signature_g1: BytesN<96>)`.
   * Present when `signature` is a valid compressed BLS12-381 G1 point.
   */
  signatureG1UncompressedBytes: Uint8Array | null;
  signatureG1UncompressedHex: string | null;
  /** UTF-8 bytes of `DRAND_QUICKNET_DST`. */
  dstBytes: Uint8Array;
  dstHex: string;
  source: DrandPulseResult['source'];
  timestamp: number;
}

function mod(a: bigint, m: bigint): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modPow(base: bigint, exp: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = mod(base, modulus);
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) {
      result = (result * b) % modulus;
    }
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

function bytesToBigIntBe(bytes: Uint8Array): bigint {
  let out = 0n;
  for (let i = 0; i < bytes.length; i++) {
    out = (out << 8n) | BigInt(bytes[i]);
  }
  return out;
}

function bigIntToBeBytes(value: bigint, length: number): Uint8Array {
  return hexToBytes(value.toString(16).padStart(length * 2, '0'));
}

/** Computes the expected `drand` quicknet round number for a Unix timestamp in milliseconds. */
export function estimateDrandQuicknetRound(timestampMs: number = Date.now()): number {
  const elapsedSeconds = Math.floor(timestampMs / 1000) - DRAND_QUICKNET_GENESIS_TIME;
  if (elapsedSeconds < 0) return 1;
  return Math.floor(elapsedSeconds / DRAND_QUICKNET_PERIOD_SECONDS) + 1;
}

/** Encodes a `drand` round number as 8-byte big-endian bytes (`u64::to_be_bytes`). */
export function encodeDrandRoundBe64(round: number | bigint): Uint8Array {
  const r = typeof round === 'bigint' ? round : BigInt(round);
  if (r < 0n || r > 0xffff_ffff_ffff_ffffn) {
    throw new Error(`Invalid uint64 drand round: ${r}`);
  }
  return bigIntToBeBytes(r, 8);
}

/**
 * Decompresses a 48-byte Zcash/IETF compressed BLS12-381 G1 point into the 96-byte
 * uncompressed affine encoding (`be48(X) || be48(Y)`) required by Soroban CAP-59.
 *
 * Throws if the input is not a valid compressed point on `y^2 = x^3 + 4 (mod p)`.
 */
export function decompressBls12381G1(compressed: Uint8Array): Uint8Array {
  if (compressed.length !== BLS12_381_G1_COMPRESSED_LENGTH) {
    throw new Error(
      `Expected 48-byte compressed BLS12-381 G1 point, got ${compressed.length} bytes`,
    );
  }
  const cFlag = (compressed[0] & 0x80) !== 0;
  const infFlag = (compressed[0] & 0x40) !== 0;
  const sortFlag = (compressed[0] & 0x20) !== 0;

  if (!cFlag) {
    throw new Error('BLS12-381 G1 compression flag (0x80) is not set');
  }

  const copy = new Uint8Array(compressed);
  copy[0] &= 0x1f;

  if (infFlag) {
    if (sortFlag || copy.some((b) => b !== 0)) {
      throw new Error('Invalid BLS12-381 G1 point at infinity encoding');
    }
    const inf = new Uint8Array(BLS12_381_G1_UNCOMPRESSED_LENGTH);
    inf[0] = 0x40;
    return inf;
  }

  const x = bytesToBigIntBe(copy);
  if (x >= BLS12_381_FIELD_MODULUS) {
    throw new Error('BLS12-381 G1 x-coordinate exceeds field modulus p');
  }

  const rhs = mod(x * x * x + 4n, BLS12_381_FIELD_MODULUS);
  let y = modPow(rhs, BLS12_381_SQRT_EXP, BLS12_381_FIELD_MODULUS);
  if (mod(y * y, BLS12_381_FIELD_MODULUS) !== rhs) {
    throw new Error('Compressed bytes do not lie on the BLS12-381 G1 curve (no sqrt mod p)');
  }

  const isLargest = y > BLS12_381_HALF_P;
  if (isLargest !== sortFlag) {
    y = BLS12_381_FIELD_MODULUS - y;
  }

  const out = new Uint8Array(BLS12_381_G1_UNCOMPRESSED_LENGTH);
  out.set(bigIntToBeBytes(x, 48), 0);
  out.set(bigIntToBeBytes(y, 48), 48);
  return out;
}

/**
 * Compresses a 96-byte Soroban CAP-59 uncompressed BLS12-381 G1 point into the
 * 48-byte Zcash/IETF format used by `drand` (mirrors `compress_g1` in `rift-oracle`).
 */
export function compressBls12381G1(uncompressed: Uint8Array): Uint8Array {
  if (uncompressed.length !== BLS12_381_G1_UNCOMPRESSED_LENGTH) {
    throw new Error(
      `Expected 96-byte uncompressed BLS12-381 G1 point, got ${uncompressed.length} bytes`,
    );
  }
  if ((uncompressed[0] & 0x40) !== 0) {
    const inf = new Uint8Array(BLS12_381_G1_COMPRESSED_LENGTH);
    inf[0] = 0xc0;
    return inf;
  }
  const out = new Uint8Array(uncompressed.slice(0, 48));
  out[0] |= 0x80;
  const y = bytesToBigIntBe(uncompressed.slice(48, 96));
  if (y > BLS12_381_HALF_P) {
    out[0] |= 0x20;
  }
  return out;
}

/** Pure JS SHA-256 via Web Crypto (`globalThis.crypto.subtle`), supported in Node 22 & browsers. */
async function sha256Hex(data: Uint8Array): Promise<string> {
  const buf = new ArrayBuffer(data.byteLength);
  new Uint8Array(buf).set(data);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
  return bytesToHex(new Uint8Array(digest));
}

function utf8ToBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * Builds a deterministic fallback pulse (for offline tests or dev sandboxes).
 * Marked `source: 'local-bls-beacon'` so callers never confuse it with a live
 * League of Entropy threshold signature. For on-chain sandboxes, pair with
 * `rift-oracle::submit_dev_pulse(round, entropy)`.
 */
export async function createDeterministicFallbackPulse(
  round?: number,
  nowMs: number = Date.now(),
  seedPrefix = 'hex-and-dagger:drand-fallback',
): Promise<DrandPulseResult> {
  const r = round ?? estimateDrandQuicknetRound(nowMs);
  const randomness = await sha256Hex(utf8ToBytes(`${seedPrefix}:${DRAND_QUICKNET_CHAIN_HASH}:${r}`));
  return {
    round: r,
    randomness,
    // Valid 48-byte compressed BLS12-381 G1 curve point for schema/encoding pipelines
    signature: BLS12_381_G1_GENERATOR_COMPRESSED,
    source: 'local-bls-beacon',
    timestamp: nowMs,
  };
}

/**
 * Fetches the latest randomness pulse from League of Entropy `drand` quicknet,
 * with a clean per-endpoint timeout and deterministic fallback when offline.
 */
export async function fetchLatestDrandPulse(
  options: FetchDrandOptions = {},
): Promise<DrandPulseResult> {
  const nowMs = options.nowMs ?? Date.now();
  if (options.forceFallback) {
    return createDeterministicFallbackPulse(undefined, nowMs, options.fallbackSeed);
  }

  const timeoutMs = options.timeoutMs ?? 4000;
  const endpoints = options.endpoints ?? DRAND_QUICKNET_LATEST_URLS;

  for (const url of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const body = (await res.json()) as {
        round?: unknown;
        randomness?: unknown;
        signature?: unknown;
      };
      if (
        typeof body.round === 'number' &&
        Number.isInteger(body.round) &&
        body.round > 0 &&
        typeof body.randomness === 'string' &&
        /^[0-9a-fA-F]{64}$/.test(body.randomness) &&
        typeof body.signature === 'string' &&
        /^[0-9a-fA-F]{96}$/.test(body.signature)
      ) {
        return {
          round: body.round,
          randomness: body.randomness.toLowerCase(),
          signature: body.signature.toLowerCase(),
          source: 'drand-quicknet',
          timestamp: nowMs,
        };
      }
    } catch {
      // Fall through to next endpoint or deterministic fallback.
    } finally {
      clearTimeout(timer);
    }
  }

  return createDeterministicFallbackPulse(undefined, nowMs, options.fallbackSeed);
}

/**
 * Encodes a `drand` quicknet pulse into exact Soroban CAP-59 byte arrays and hex strings.
 *
 * Validates:
 *   - `round` is a positive uint64 integer
 *   - `randomness` is exactly 32 bytes (64 hex chars)
 *   - `signature` is exactly 48 bytes (96 hex chars, BLS12-381 G1 min-sig compressed)
 *
 * Also attempts pure-BigInt decompression into the 96-byte uncompressed G1 affine point
 * expected by `rift-oracle::submit_drand_pulse(round, signature_g1: BytesN<96>)`.
 */
export function encodeDrandPulseForSoroban(pulse: DrandPulseResult): EncodedDrandPulseForSoroban {
  if (!Number.isInteger(pulse.round) || pulse.round <= 0) {
    throw new Error(`Invalid drand round: ${pulse.round} (must be positive integer)`);
  }
  const randomnessBytes = hexToBytes(pulse.randomness);
  if (randomnessBytes.length !== 32) {
    throw new Error(`Expected 32-byte drand randomness, got ${randomnessBytes.length} bytes`);
  }
  const signatureBytes = hexToBytes(pulse.signature);
  if (signatureBytes.length !== BLS12_381_G1_COMPRESSED_LENGTH) {
    throw new Error(
      `Expected 48-byte drand quicknet BLS12-381 G1 signature, got ${signatureBytes.length} bytes`,
    );
  }

  const roundBeBytes = encodeDrandRoundBe64(pulse.round);
  const dstBytes = utf8ToBytes(DRAND_QUICKNET_DST);

  let signatureG1UncompressedBytes: Uint8Array | null = null;
  let signatureG1UncompressedHex: string | null = null;
  try {
    signatureG1UncompressedBytes = decompressBls12381G1(signatureBytes);
    signatureG1UncompressedHex = bytesToHex(signatureG1UncompressedBytes);
  } catch {
    signatureG1UncompressedBytes = null;
    signatureG1UncompressedHex = null;
  }

  return {
    chainHash: DRAND_QUICKNET_CHAIN_HASH,
    round: pulse.round,
    roundBigInt: BigInt(pulse.round),
    roundBeBytes,
    roundBeHex: bytesToHex(roundBeBytes),
    randomnessBytes,
    randomnessHex: bytesToHex(randomnessBytes),
    signatureBytes,
    signatureHex: bytesToHex(signatureBytes),
    signatureG1UncompressedBytes,
    signatureG1UncompressedHex,
    dstBytes,
    dstHex: bytesToHex(dstBytes),
    source: pulse.source,
    timestamp: pulse.timestamp,
  };
}
