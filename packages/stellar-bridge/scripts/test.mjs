import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BN254_FIELD_MODULUS,
  BN254_SCALAR_MODULUS,
  BN254_G1_BYTE_LENGTH,
  BN254_G2_BYTE_LENGTH,
  BN254_SCALAR_BYTE_LENGTH,
  bigintToBe32,
  bytesToHex,
  encodeG1Point,
  encodeG2Point,
  encodeScalarFr,
  encodeGroth16ProofForSoroban,
  encodeVerifyingKeyForSoroban,
  DRAND_QUICKNET_CHAIN_HASH,
  DRAND_QUICKNET_PUBLIC_KEY,
  DRAND_QUICKNET_PERIOD_SECONDS,
  DRAND_QUICKNET_GENESIS_TIME,
  DRAND_QUICKNET_DST,
  BLS12_381_HALF_P,
  BLS12_381_G1_GENERATOR_COMPRESSED,
  BLS12_381_G1_COMPRESSED_LENGTH,
  BLS12_381_G1_UNCOMPRESSED_LENGTH,
  hexToBytes,
  decompressBls12381G1,
  compressBls12381G1,
  estimateDrandQuicknetRound,
  createDeterministicFallbackPulse,
  fetchLatestDrandPulse,
  encodeDrandPulseForSoroban,
  SEP50_VERSION,
  computeLandDeedTokenId,
  buildLandDeedMetadata,
  buildRelicMetadata,
  toDataUri,
  fromDataUri,
  validateSep50Metadata,
} from '../src/index.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');

// ---------------------------------------------------------------------------
// 1. BN254 CAP-74 encoding against REAL compiled verifying keys
// ---------------------------------------------------------------------------
const vkeyNames = ['garrison_commit_vk.json', 'scout_response_vk.json', 'stealth_march_vk.json'];
let garrisonVkRaw;

for (const vkName of vkeyNames) {
  const vkPath = resolve(repoRoot, 'circuits/build/vkeys', vkName);
  const vkJson = JSON.parse(readFileSync(vkPath, 'utf8'));
  if (vkName === 'garrison_commit_vk.json') {
    garrisonVkRaw = vkJson;
  }

  const encoded = encodeVerifyingKeyForSoroban(vkJson);
  assert.equal(encoded.protocol, 'groth16');
  assert.equal(encoded.curve, 'bn128');
  assert.equal(encoded.nPublic, vkJson.nPublic);

  // G1 = 64 bytes (128 hex chars)
  assert.equal(encoded.alpha.bytes.length, BN254_G1_BYTE_LENGTH);
  assert.equal(encoded.alpha.hex.length, 128);

  // G2 = 128 bytes (256 hex chars)
  for (const [label, g2] of [
    ['beta', encoded.beta],
    ['gamma', encoded.gamma],
    ['delta', encoded.delta],
  ]) {
    assert.equal(g2.bytes.length, BN254_G2_BYTE_LENGTH, `${vkName} ${label} byte length`);
    assert.equal(g2.hex.length, 256, `${vkName} ${label} hex length`);
  }

  // IC length = nPublic + 1, each G1 = 64 bytes
  assert.equal(encoded.ic.length, vkJson.nPublic + 1);
  for (let i = 0; i < encoded.ic.length; i++) {
    assert.equal(encoded.ic[i].bytes.length, BN254_G1_BYTE_LENGTH, `${vkName} IC[${i}] byte length`);
    assert.equal(encoded.ic[i].hex.length, 128, `${vkName} IC[${i}] hex length`);
  }
}

// Verify exact EIP-197 / CAP-74 limb ordering on garrison_commit_vk.json
const gammaEncoded = encodeG2Point(garrisonVkRaw.vk_gamma_2, 'gamma');
const expectedX1 = bytesToHex(bigintToBe32(garrisonVkRaw.vk_gamma_2[0][1], BN254_FIELD_MODULUS));
const expectedX0 = bytesToHex(bigintToBe32(garrisonVkRaw.vk_gamma_2[0][0], BN254_FIELD_MODULUS));
const expectedY1 = bytesToHex(bigintToBe32(garrisonVkRaw.vk_gamma_2[1][1], BN254_FIELD_MODULUS));
const expectedY0 = bytesToHex(bigintToBe32(garrisonVkRaw.vk_gamma_2[1][0], BN254_FIELD_MODULUS));

assert.equal(
  gammaEncoded.hex,
  expectedX1 + expectedX0 + expectedY1 + expectedY0,
  'G2 encoding must be be32(x1) || be32(x0) || be32(y1) || be32(y0)',
);
// Canonical BN254 G2 generator starts with 0x198e9393... (x1) then 0x1800deef... (x0)
assert.ok(gammaEncoded.hex.startsWith('198e9393920d483a'), 'G2 gamma x1 matches BN254 generator');
assert.ok(gammaEncoded.hex.slice(64, 128).startsWith('1800deef121f1e76'), 'G2 gamma x0 matches BN254 generator');

// Verify G1 point ordering (x || y) and point-at-infinity encoding
const alphaEncoded = encodeG1Point(garrisonVkRaw.vk_alpha_1, 'alpha');
assert.equal(
  alphaEncoded.hex,
  bytesToHex(bigintToBe32(garrisonVkRaw.vk_alpha_1[0])) +
    bytesToHex(bigintToBe32(garrisonVkRaw.vk_alpha_1[1])),
);
assert.equal(encodeG1Point(['0', '1', '0']).hex, '00'.repeat(64));
assert.equal(
  encodeG2Point([
    ['0', '0'],
    ['1', '0'],
    ['0', '0'],
  ]).hex,
  '00'.repeat(128),
);

// Verify Groth16 proof + Fr scalar encoding
const mockProof = {
  protocol: 'groth16',
  curve: 'bn128',
  pi_a: garrisonVkRaw.vk_alpha_1,
  pi_b: garrisonVkRaw.vk_beta_2,
  pi_c: garrisonVkRaw.IC[0],
};
const sampleSignals = ['123456789012345678901234567890', '2', '42'];
const encodedProof = encodeGroth16ProofForSoroban(mockProof, sampleSignals);
assert.equal(encodedProof.a.bytes.length, BN254_G1_BYTE_LENGTH);
assert.equal(encodedProof.b.bytes.length, BN254_G2_BYTE_LENGTH);
assert.equal(encodedProof.c.bytes.length, BN254_G1_BYTE_LENGTH);
assert.equal(encodedProof.proofBytes.bytes.length, 256);
assert.equal(encodedProof.proofBytes.hex, encodedProof.a.hex + encodedProof.b.hex + encodedProof.c.hex);
assert.equal(encodedProof.publicSignals.length, 3);
for (const sig of encodedProof.publicSignals) {
  assert.equal(sig.bytes.length, BN254_SCALAR_BYTE_LENGTH);
  assert.equal(sig.hex.length, 64);
}
assert.equal(encodeScalarFr('42').hex, '0'.repeat(62) + '2a');

// Verify modulus overflow rejection
assert.throws(() => encodeScalarFr(BN254_SCALAR_MODULUS), /exceeds modulus/);
assert.throws(() => encodeG1Point([BN254_FIELD_MODULUS, '1', '1']), /exceeds modulus/);
console.log('[PASS] BN254 CAP-74: all 3 real vkeys + G2 EIP-197 ordering + proof/scalar lengths verified');

// ---------------------------------------------------------------------------
// 2. drand quicknet BLS12-381 constants, decompression & pulse encoding
// ---------------------------------------------------------------------------
assert.equal(DRAND_QUICKNET_CHAIN_HASH, '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971');
assert.equal(DRAND_QUICKNET_PUBLIC_KEY.length, 192); // 96-byte compressed G2
assert.equal(DRAND_QUICKNET_PERIOD_SECONDS, 3);
assert.equal(DRAND_QUICKNET_GENESIS_TIME, 1692803367);
assert.equal(DRAND_QUICKNET_DST, 'BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_');

// Verify HALF_P matches contracts/rift-oracle/src/lib.rs constant exactly
assert.equal(
  BLS12_381_HALF_P.toString(16).padStart(96, '0'),
  '0d0088f51cbff34d258dd3db21a5d66bb23ba5c279c2895fb39869507b587b120f55ffff58a9ffffdcff7fffffffd555',
);

// Round-trip BLS12-381 G1 decompress -> compress on canonical G1 generator
const genCompressed = hexToBytes(BLS12_381_G1_GENERATOR_COMPRESSED);
const genUncompressed = decompressBls12381G1(genCompressed);
assert.equal(genUncompressed.length, BLS12_381_G1_UNCOMPRESSED_LENGTH);
assert.equal(bytesToHex(compressBls12381G1(genUncompressed)), BLS12_381_G1_GENERATOR_COMPRESSED);

// Deterministic fallback pulse & encoding
const fixedNowMs = 1_766_440_000_000;
const estRound = estimateDrandQuicknetRound(fixedNowMs);
assert.ok(estRound > 20_000_000);

const fb1 = await createDeterministicFallbackPulse(estRound, fixedNowMs);
const fb2 = await createDeterministicFallbackPulse(estRound, fixedNowMs);
assert.deepEqual(fb1, fb2, 'fallback pulse must be deterministic');
assert.equal(fb1.source, 'local-bls-beacon');

const fetched = await fetchLatestDrandPulse({ forceFallback: true, nowMs: fixedNowMs });
const encodedPulse = encodeDrandPulseForSoroban(fetched);
assert.equal(encodedPulse.round, estRound);
assert.equal(encodedPulse.roundBeBytes.length, 8);
assert.equal(encodedPulse.randomnessBytes.length, 32);
assert.equal(encodedPulse.randomnessHex.length, 64);
assert.equal(encodedPulse.signatureBytes.length, BLS12_381_G1_COMPRESSED_LENGTH);
assert.equal(encodedPulse.signatureHex.length, 96);
assert.ok(encodedPulse.signatureG1UncompressedBytes !== null);
assert.equal(encodedPulse.signatureG1UncompressedBytes.length, BLS12_381_G1_UNCOMPRESSED_LENGTH);
assert.equal(encodedPulse.dstHex, bytesToHex(new TextEncoder().encode(DRAND_QUICKNET_DST)));

// Verify clean timeout fallback against unreachable localhost port
const fallbackOnErr = await fetchLatestDrandPulse({
  endpoints: ['http://127.0.0.1:1/unreachable'],
  timeoutMs: 150,
  nowMs: fixedNowMs,
});
assert.equal(fallbackOnErr.source, 'local-bls-beacon');
assert.equal(fallbackOnErr.randomness, fb1.randomness);

// Verify live drand fetch gracefully if network is enabled
const liveOrFallback = await fetchLatestDrandPulse({ timeoutMs: 2500 });
const liveEncoded = encodeDrandPulseForSoroban(liveOrFallback);
assert.equal(liveEncoded.signatureBytes.length, 48);
assert.equal(liveEncoded.randomnessBytes.length, 32);
assert.ok(liveEncoded.signatureG1UncompressedBytes?.length === 96);
console.log(
  `[PASS] drand quicknet BLS12-381: source=${liveOrFallback.source}, round=${liveOrFallback.round}, sig48+g1_96 verified`,
);

// ---------------------------------------------------------------------------
// 3. SEP-50 v0.2.0 metadata schema & on-chain data URI round-trip
// ---------------------------------------------------------------------------
assert.equal(SEP50_VERSION, '0.2.0');
// Matches contracts/realm-assets/src/lib.rs unit test: deed_token_id(1, 3, 4) == 10305
assert.equal(computeLandDeedTokenId(1, 3, 4), 10_305);

const deedMeta = buildLandDeedMetadata({
  shardId: 1,
  q: 3,
  r: 4,
  biome: 2, // peaks
  keepLevel: 3,
  barracksLevel: 2,
  watchtowerLevel: 1,
  vaultLevel: 2,
  threatTier: 2,
});
const deedCheck = validateSep50Metadata(deedMeta);
assert.equal(deedCheck.valid, true, deedCheck.errors.join('; '));
assert.ok(deedMeta.name.includes('#10305'));
assert.ok(deedMeta.attributes.some((a) => a.trait_type === 'Biome' && a.value === 'Cobalt Peaks'));
assert.ok(deedMeta.attributes.some((a) => a.trait_type === 'Coordinates' && a.value === '(3, 4)'));
assert.ok(deedMeta.attributes.some((a) => a.trait_type === 'Keep Level' && a.value === 3));
assert.ok(deedMeta.attributes.some((a) => a.trait_type === 'Barracks Level' && a.value === 2));
assert.ok(deedMeta.attributes.some((a) => a.trait_type === 'Watchtower Level' && a.value === 1));
assert.ok(deedMeta.attributes.some((a) => a.trait_type === 'Vault Level' && a.value === 2));
assert.ok(deedMeta.attributes.some((a) => a.trait_type === 'Shard ID' && a.value === 1));

const deedUri = toDataUri(deedMeta);
assert.ok(deedUri.startsWith('data:application/json;base64,'));
assert.deepEqual(fromDataUri(deedUri), deedMeta);

const relicMeta = buildRelicMetadata({
  tokenId: 0x8000_0001,
  relicKind: 'rift_dagger',
  powerBonusBps: 1500,
  rarity: 4,
  mintedFromRiftId: 'rift-shard1-007',
  drandRound: liveOrFallback.round,
});
const relicCheck = validateSep50Metadata(relicMeta);
assert.equal(relicCheck.valid, true, relicCheck.errors.join('; '));
assert.ok(relicMeta.attributes.some((a) => a.trait_type === 'Relic Kind' && a.value === 'rift_dagger'));
assert.ok(relicMeta.attributes.some((a) => a.trait_type === 'Power Bonus' && a.value === 15));
assert.ok(relicMeta.attributes.some((a) => a.trait_type === 'Minted Rift ID' && a.value === 'rift-shard1-007'));
assert.ok(
  relicMeta.attributes.some((a) => a.trait_type === 'drand Round' && a.value === liveOrFallback.round),
);

const relicUri = toDataUri(relicMeta);
assert.ok(relicUri.startsWith('data:application/json;base64,'));
assert.deepEqual(fromDataUri(relicUri), relicMeta);

// Invalid metadata should fail validation
assert.equal(validateSep50Metadata({ name: '' }).valid, false);
console.log('[PASS] SEP-50 v0.2.0: Land Deed + Relic metadata schema + base64 data URI round-trip verified');

console.log('ALL @hex-and-dagger/stellar-bridge CHECKS PASSED!');
