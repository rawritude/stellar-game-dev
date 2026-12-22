// Soroban Protocol 25 (CAP-74) BN254 Groth16 encoder.
//
// Converts Circom / snarkjs Groth16 proofs and verifying keys into exact
// big-endian affine byte encodings expected by Soroban's native BN254 host
// functions (`env.crypto().bn254()` / EIP-197 layout):
//
//   - G1 point (x, y)            -> 64 bytes:  be32(x) || be32(y)
//   - G2 point [[x0,x1],[y0,y1]] -> 128 bytes: be32(x1) || be32(x0) || be32(y1) || be32(y0)
//   - Scalar Fr                  -> 32 bytes:  be32(s)
//
// Note on Fp2 ordering for G2:
// snarkjs emits Fp2 coordinates as [c0, c1] representing (c0 + c1 * u), where
// c0 is the real component and c1 is the imaginary component. Soroban CAP-74
// (matching EIP-197 / Ethereum bn256) expects the imaginary limb c1 FIRST in
// each coordinate pair: be32(x1) || be32(x0) || be32(y1) || be32(y0).

/** BN254 base field prime modulus `p` (Fq). */
export const BN254_FIELD_MODULUS =
  21888242871839275222246405745257275088696311157297823662689037894645226208583n;

/** BN254 scalar field prime order `r` (Fr). */
export const BN254_SCALAR_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

export const BN254_SCALAR_BYTE_LENGTH = 32;
export const BN254_G1_BYTE_LENGTH = 64;
export const BN254_G2_BYTE_LENGTH = 128;

export type NumericString = string | number | bigint;

/** snarkjs G1 point in affine/projective JSON form: `[x, y]` or `[x, y, z]`. */
export type SnarkjsG1Point = readonly [NumericString, NumericString] | readonly [NumericString, NumericString, NumericString];

/** snarkjs G2 point in JSON form: `[[x0, x1], [y0, y1]]` or with projective `[z0, z1]`. */
export type SnarkjsG2Point =
  | readonly [readonly [NumericString, NumericString], readonly [NumericString, NumericString]]
  | readonly [
      readonly [NumericString, NumericString],
      readonly [NumericString, NumericString],
      readonly [NumericString, NumericString],
    ];

export interface SnarkjsProof {
  pi_a: SnarkjsG1Point;
  pi_b: SnarkjsG2Point;
  pi_c: SnarkjsG1Point;
  protocol?: string;
  curve?: string;
}

export interface SnarkjsVerifyingKey {
  protocol?: string;
  curve?: string;
  nPublic: number;
  vk_alpha_1: SnarkjsG1Point;
  vk_beta_2: SnarkjsG2Point;
  vk_gamma_2: SnarkjsG2Point;
  vk_delta_2: SnarkjsG2Point;
  IC: readonly SnarkjsG1Point[];
  vk_alphabeta_12?: unknown;
}

export interface EncodedBytes {
  bytes: Uint8Array;
  hex: string;
}

export interface SorobanGroth16Proof {
  protocol: string;
  curve: string;
  /** 64-byte BN254 G1 point (`be32(x) || be32(y)`). */
  a: EncodedBytes;
  /** 128-byte BN254 G2 point (`be32(x1) || be32(x0) || be32(y1) || be32(y0)`). */
  b: EncodedBytes;
  /** 64-byte BN254 G1 point (`be32(x) || be32(y)`). */
  c: EncodedBytes;
  /** Each public signal encoded as 32-byte big-endian BN254 Fr scalar. */
  publicSignals: EncodedBytes[];
  /** Concatenated proof bytes `a || b || c` (256 bytes total). */
  proofBytes: EncodedBytes;
}

export interface SorobanVerifyingKey {
  protocol: string;
  curve: string;
  nPublic: number;
  /** 64-byte BN254 G1 point `alpha_1`. */
  alpha: EncodedBytes;
  /** 128-byte BN254 G2 point `beta_2` in EIP-197/CAP-74 order. */
  beta: EncodedBytes;
  /** 128-byte BN254 G2 point `gamma_2` in EIP-197/CAP-74 order. */
  gamma: EncodedBytes;
  /** 128-byte BN254 G2 point `delta_2` in EIP-197/CAP-74 order. */
  delta: EncodedBytes;
  /** Array of `nPublic + 1` 64-byte BN254 G1 points (`IC[0..nPublic]`). */
  ic: EncodedBytes[];
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) {
    throw new Error(`Invalid hex string length: ${clean.length} (must be even)`);
  }
  if (clean.length > 0 && !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error('Invalid hex string characters');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function toEncoded(bytes: Uint8Array): EncodedBytes {
  return { bytes, hex: bytesToHex(bytes) };
}

function parseBigIntField(value: NumericString, label: string): bigint {
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new Error(`${label} must be an integer, got ${value}`);
    }
    return BigInt(value);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`${label} is empty`);
  }
  return BigInt(trimmed);
}

/**
 * Encodes a non-negative integer into a fixed 32-byte big-endian buffer.
 * When `modulus` is provided, rejects values `>= modulus`.
 */
export function bigintToBe32(value: NumericString, modulus?: bigint, label = 'field element'): Uint8Array {
  const n = parseBigIntField(value, label);
  if (n < 0n) {
    throw new Error(`${label} must be non-negative, got ${n}`);
  }
  if (modulus !== undefined && n >= modulus) {
    throw new Error(`${label} (${n}) exceeds modulus (${modulus})`);
  }
  const hex = n.toString(16).padStart(64, '0');
  if (hex.length > 64) {
    throw new Error(`${label} overflows 32 bytes`);
  }
  return hexToBytes(hex);
}

/** Encodes a BN254 scalar field element (`Fr`) to 32-byte big-endian bytes. */
export function encodeScalarFr(value: NumericString, label = 'Fr scalar'): EncodedBytes {
  return toEncoded(bigintToBe32(value, BN254_SCALAR_MODULUS, label));
}

/**
 * Encodes a BN254 G1 affine point `(x, y)` into 64 big-endian bytes:
 * `be32(x) || be32(y)`.
 * Point at infinity (`z === 0`) encodes as 64 zero bytes per CAP-74 / EIP-197.
 */
export function encodeG1Point(point: SnarkjsG1Point, label = 'G1 point'): EncodedBytes {
  if (!Array.isArray(point) || point.length < 2) {
    throw new Error(`${label} must have at least [x, y] coordinates`);
  }
  if (point.length >= 3 && point[2] !== undefined) {
    const z = parseBigIntField(point[2], `${label}.z`);
    if (z === 0n) {
      return toEncoded(new Uint8Array(BN254_G1_BYTE_LENGTH));
    }
    if (z !== 1n) {
      throw new Error(`${label} must be normalized to affine coordinates (z=1), got z=${z}`);
    }
  }
  const x = bigintToBe32(point[0], BN254_FIELD_MODULUS, `${label}.x`);
  const y = bigintToBe32(point[1], BN254_FIELD_MODULUS, `${label}.y`);
  return toEncoded(concatBytes([x, y]));
}

/**
 * Encodes a BN254 G2 affine point `[[x0, x1], [y0, y1]]` into 128 big-endian bytes
 * using Soroban Protocol 25 (CAP-74) / EIP-197 Fp2 ordering:
 * `be32(x1) || be32(x0) || be32(y1) || be32(y0)`.
 * Point at infinity (`z === [0, 0]`) encodes as 128 zero bytes.
 */
export function encodeG2Point(point: SnarkjsG2Point, label = 'G2 point'): EncodedBytes {
  if (!Array.isArray(point) || point.length < 2) {
    throw new Error(`${label} must have at least [[x0, x1], [y0, y1]] coordinates`);
  }
  if (point.length >= 3 && point[2] !== undefined) {
    const z0 = parseBigIntField(point[2][0], `${label}.z0`);
    const z1 = parseBigIntField(point[2][1], `${label}.z1`);
    if (z0 === 0n && z1 === 0n) {
      return toEncoded(new Uint8Array(BN254_G2_BYTE_LENGTH));
    }
    if (z0 !== 1n || z1 !== 0n) {
      throw new Error(
        `${label} must be normalized to affine coordinates (z=[1,0]), got z=[${z0},${z1}]`,
      );
    }
  }
  const x0 = bigintToBe32(point[0][0], BN254_FIELD_MODULUS, `${label}.x0`);
  const x1 = bigintToBe32(point[0][1], BN254_FIELD_MODULUS, `${label}.x1`);
  const y0 = bigintToBe32(point[1][0], BN254_FIELD_MODULUS, `${label}.y0`);
  const y1 = bigintToBe32(point[1][1], BN254_FIELD_MODULUS, `${label}.y1`);
  // CAP-74 / EIP-197 order: imaginary limb (c1) before real limb (c0)
  return toEncoded(concatBytes([x1, x0, y1, y0]));
}

/**
 * Encodes a Circom/snarkjs Groth16 proof (`{ pi_a, pi_b, pi_c }`) and its public
 * signals into Soroban Protocol 25 CAP-74 BN254 byte representations.
 */
export function encodeGroth16ProofForSoroban(
  proof: SnarkjsProof,
  publicSignals: readonly NumericString[],
): SorobanGroth16Proof {
  if (proof.curve && proof.curve.toLowerCase() !== 'bn128' && proof.curve.toLowerCase() !== 'bn254') {
    throw new Error(`Unsupported proof curve "${proof.curve}" (expected bn128/bn254)`);
  }
  if (proof.protocol && proof.protocol.toLowerCase() !== 'groth16') {
    throw new Error(`Unsupported proof protocol "${proof.protocol}" (expected groth16)`);
  }

  const a = encodeG1Point(proof.pi_a, 'proof.pi_a');
  const b = encodeG2Point(proof.pi_b, 'proof.pi_b');
  const c = encodeG1Point(proof.pi_c, 'proof.pi_c');
  const encodedSignals = publicSignals.map((sig, i) =>
    encodeScalarFr(sig, `publicSignals[${i}]`),
  );

  return {
    protocol: proof.protocol ?? 'groth16',
    curve: proof.curve ?? 'bn128',
    a,
    b,
    c,
    publicSignals: encodedSignals,
    proofBytes: toEncoded(concatBytes([a.bytes, b.bytes, c.bytes])),
  };
}

/**
 * Encodes a Circom/snarkjs verifying key (`*_vk.json`) into Soroban Protocol 25
 * CAP-74 BN254 byte representations suitable for `zk-veil` initialization or
 * `@stellar/stellar-sdk` `xdr.ScVal` serialization.
 */
export function encodeVerifyingKeyForSoroban(vkJson: SnarkjsVerifyingKey): SorobanVerifyingKey {
  if (vkJson.curve && vkJson.curve.toLowerCase() !== 'bn128' && vkJson.curve.toLowerCase() !== 'bn254') {
    throw new Error(`Unsupported verifying key curve "${vkJson.curve}" (expected bn128/bn254)`);
  }
  if (vkJson.protocol && vkJson.protocol.toLowerCase() !== 'groth16') {
    throw new Error(`Unsupported verifying key protocol "${vkJson.protocol}" (expected groth16)`);
  }
  if (!Array.isArray(vkJson.IC) || vkJson.IC.length !== vkJson.nPublic + 1) {
    throw new Error(
      `Invalid verifying key IC length: expected ${vkJson.nPublic + 1} (nPublic + 1), got ${vkJson.IC?.length}`,
    );
  }

  return {
    protocol: vkJson.protocol ?? 'groth16',
    curve: vkJson.curve ?? 'bn128',
    nPublic: vkJson.nPublic,
    alpha: encodeG1Point(vkJson.vk_alpha_1, 'vk.vk_alpha_1'),
    beta: encodeG2Point(vkJson.vk_beta_2, 'vk.vk_beta_2'),
    gamma: encodeG2Point(vkJson.vk_gamma_2, 'vk.vk_gamma_2'),
    delta: encodeG2Point(vkJson.vk_delta_2, 'vk.vk_delta_2'),
    ic: vkJson.IC.map((pt, i) => encodeG1Point(pt, `vk.IC[${i}]`)),
  };
}
