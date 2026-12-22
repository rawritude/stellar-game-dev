// @hex-and-dagger/stellar-bridge
// Clean cryptographic & Stellar-standards bridge connecting:
//   - Circom / snarkjs BN254 Groth16 proofs -> Soroban Protocol 25 CAP-74 bytes
//   - League of Entropy drand quicknet BLS12-381 pulses -> Soroban CAP-59 bytes
//   - Land Deed & Relic NFTs -> SEP-50 v0.2.0 metadata JSON & on-chain data URIs

export {
  BN254_FIELD_MODULUS,
  BN254_SCALAR_MODULUS,
  BN254_SCALAR_BYTE_LENGTH,
  BN254_G1_BYTE_LENGTH,
  BN254_G2_BYTE_LENGTH,
  bytesToHex,
  hexToBytes,
  bigintToBe32,
  encodeScalarFr,
  encodeG1Point,
  encodeG2Point,
  encodeGroth16ProofForSoroban,
  encodeVerifyingKeyForSoroban,
} from './bn254.ts';

export type {
  NumericString,
  SnarkjsG1Point,
  SnarkjsG2Point,
  SnarkjsProof,
  SnarkjsVerifyingKey,
  EncodedBytes,
  SorobanGroth16Proof,
  SorobanVerifyingKey,
} from './bn254.ts';

export {
  DRAND_QUICKNET_CHAIN_HASH,
  DRAND_QUICKNET_PUBLIC_KEY,
  DRAND_QUICKNET_GROUP_HASH,
  DRAND_QUICKNET_BEACON_ID,
  DRAND_QUICKNET_SCHEME_ID,
  DRAND_QUICKNET_DST,
  DRAND_QUICKNET_PERIOD_SECONDS,
  DRAND_QUICKNET_GENESIS_TIME,
  DRAND_QUICKNET_LATEST_URLS,
  DRAND_QUICKNET_CONFIG,
  BLS12_381_G1_COMPRESSED_LENGTH,
  BLS12_381_G1_UNCOMPRESSED_LENGTH,
  BLS12_381_FIELD_MODULUS,
  BLS12_381_HALF_P,
  BLS12_381_G1_GENERATOR_COMPRESSED,
  estimateDrandQuicknetRound,
  encodeDrandRoundBe64,
  decompressBls12381G1,
  compressBls12381G1,
  createDeterministicFallbackPulse,
  fetchLatestDrandPulse,
  encodeDrandPulseForSoroban,
} from './drand.ts';

export type {
  DrandPulseResult,
  FetchDrandOptions,
  EncodedDrandPulseForSoroban,
} from './drand.ts';

export {
  SEP50_VERSION,
  DEFAULT_IMAGE_BASE_URL,
  DEFAULT_EXTERNAL_BASE_URL,
  computeLandDeedTokenId,
  buildLandDeedMetadata,
  buildRelicMetadata,
  toDataUri,
  fromDataUri,
  validateSep50Metadata,
} from './sep50.ts';

export type {
  BiomeKey,
  RelicKindKey,
  Sep50Attribute,
  Sep50Metadata,
  LandDeedMetadataInput,
  RelicMetadataInput,
  Sep50ValidationResult,
} from './sep50.ts';
