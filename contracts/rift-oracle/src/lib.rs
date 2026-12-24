#![no_std]

use soroban_sdk::{
    bytesn, contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::bls12_381::{Bls12381G1Affine, Bls12381G2Affine},
    panic_with_error, vec, Address, Bytes, BytesN, Env, Symbol,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_TTL_THRESHOLD: u32 = INSTANCE_EXTEND_AMOUNT - DAY_IN_LEDGERS;
const PULSE_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const PULSE_TTL_THRESHOLD: u32 = PULSE_EXTEND_AMOUNT - DAY_IN_LEDGERS;

/// Default RFC 9380 Domain Separation Tag for `drand` quicknet (`bls-unchained-g1-rfc9380`).
pub const DRAND_QUICKNET_DST: &[u8] = b"BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";

/// Half of the BLS12-381 base field modulus `(p - 1) / 2` in big-endian bytes,
/// used for canonical Zcash/IETF G1 point compression matching `drand` randomness derivation.
const BLS12_381_HALF_P_BE: [u8; 48] = [
    0x0d, 0x00, 0x88, 0xf5, 0x1c, 0xbf, 0xf3, 0x4d, 0x25, 0x8d, 0xd3, 0xdb, 0x21, 0xa5, 0xd6, 0x6b,
    0xb2, 0x3b, 0xa5, 0xc2, 0x79, 0xc2, 0x89, 0x5f, 0xb3, 0x98, 0x69, 0x50, 0x7b, 0x58, 0x7b, 0x12,
    0x0f, 0x55, 0xff, 0xff, 0x58, 0xa9, 0xff, 0xff, 0xdc, 0xff, 0x7f, 0xff, 0xff, 0xff, 0xd5, 0x55,
];

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RiftOracleError {
    AdminNotSet = 1,
    ConfigNotSet = 2,
    RoundAlreadySubmitted = 3,
    InvalidSignatureSubgroup = 4,
    InvalidBlsSignature = 5,
    RoundNotFound = 6,
    InvalidPublicKey = 7,
    InvalidRound = 8,
    DevModeLocked = 9,
    StaleRound = 10,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BeaconConfig {
    /// Uncompressed 192-byte BLS12-381 G2 public key (`X_c1 || X_c0 || Y_c1 || Y_c0`).
    pub pubkey_g2: BytesN<192>,
    /// RFC 9380 hash-to-curve Domain Separation Tag.
    pub dst: Bytes,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Config,
    LatestRound,
    Pulse(u64),
    DevLocked,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DrandPulseSubmitted {
    #[topic]
    pub round: u64,
    pub randomness: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DevPulseSubmitted {
    #[topic]
    pub round: u64,
    pub randomness: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DevPulsesLocked {
    #[topic]
    pub admin: Address,
}

#[contract]
pub struct RiftOracle;

/// Returns the canonical BLS12-381 G2 generator in Soroban uncompressed encoding.
pub fn bls12_381_g2_generator(env: &Env) -> Bls12381G2Affine {
    Bls12381G2Affine::from_bytes(bytesn!(
        env,
        0x13e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80606c4a02ea734cc32acd2b02bc28b99cb3e287e85a763af267492ab572e99ab3f370d275cec1da1aaa9075ff05f79be0ce5d527727d6e118cc9cdc6da2e351aadfd9baa8cbdd3a76d429a695160d12c923ac9cc3baca289e193548608b82801
    ))
}

/// Compresses an uncompressed 96-byte BLS12-381 G1 affine point into the 48-byte IETF/Zcash format
/// used by `drand` (`randomness = SHA256(compressed_signature)`).
fn compress_g1(sig: &BytesN<96>) -> [u8; 48] {
    let raw = sig.to_array();
    // Point at infinity flag (bit 6 = 0x40)
    if (raw[0] & 0x40) != 0 {
        let mut inf = [0u8; 48];
        inf[0] = 0xc0;
        return inf;
    }
    let mut out = [0u8; 48];
    out.copy_from_slice(&raw[0..48]);
    // Set compression flag (bit 7 = 0x80)
    out[0] |= 0x80;
    // Set lexicographically-larger Y flag (bit 5 = 0x20) iff Y > (p - 1) / 2
    if raw[48..96] > BLS12_381_HALF_P_BE[..] {
        out[0] |= 0x20;
    }
    out
}

fn read_admin(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| panic_with_error!(env, RiftOracleError::AdminNotSet))
}

fn read_config(env: &Env) -> BeaconConfig {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .unwrap_or_else(|| panic_with_error!(env, RiftOracleError::ConfigNotSet))
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
}

fn store_pulse(env: &Env, round: u64, randomness: &BytesN<32>) {
    let key = DataKey::Pulse(round);
    env.storage().persistent().set(&key, randomness);
    env.storage()
        .persistent()
        .extend_ttl(&key, PULSE_TTL_THRESHOLD, PULSE_EXTEND_AMOUNT);

    let prev_latest: u64 = env
        .storage()
        .instance()
        .get(&DataKey::LatestRound)
        .unwrap_or(0);
    if round > prev_latest {
        env.storage().instance().set(&DataKey::LatestRound, &round);
    }
    bump_instance(env);
}

#[contractimpl]
impl RiftOracle {
    /// Initializes the CAP-59 BLS12-381 `drand` Randomness Oracle.
    /// If `dst` is empty, defaults to `DRAND_QUICKNET_DST` (`bls-unchained-g1-rfc9380`).
    pub fn __constructor(env: &Env, admin: Address, pubkey_g2: BytesN<192>, dst: Bytes) {
        let bls = env.crypto().bls12_381();
        let pk_point = Bls12381G2Affine::from_bytes(pubkey_g2.clone());
        if !bls.g2_is_in_subgroup(&pk_point) {
            panic_with_error!(env, RiftOracleError::InvalidPublicKey);
        }

        let effective_dst = if dst.is_empty() {
            Bytes::from_slice(env, DRAND_QUICKNET_DST)
        } else {
            dst
        };

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(
            &DataKey::Config,
            &BeaconConfig {
                pubkey_g2,
                dst: effective_dst,
            },
        );
        env.storage().instance().set(&DataKey::LatestRound, &0u64);
        bump_instance(env);
    }

    /// Updates the drand beacon G2 public key and DST (admin-only).
    pub fn set_beacon_config(env: &Env, pubkey_g2: BytesN<192>, dst: Bytes) {
        let admin = read_admin(env);
        admin.require_auth();

        let bls = env.crypto().bls12_381();
        let pk_point = Bls12381G2Affine::from_bytes(pubkey_g2.clone());
        if !bls.g2_is_in_subgroup(&pk_point) {
            panic_with_error!(env, RiftOracleError::InvalidPublicKey);
        }

        let effective_dst = if dst.is_empty() {
            Bytes::from_slice(env, DRAND_QUICKNET_DST)
        } else {
            dst
        };

        env.storage().instance().set(
            &DataKey::Config,
            &BeaconConfig {
                pubkey_g2,
                dst: effective_dst,
            },
        );
        bump_instance(env);
    }

    pub fn get_beacon_config(env: &Env) -> BeaconConfig {
        bump_instance(env);
        read_config(env)
    }

    /// Permissionlessly verifies and stores a `drand` quicknet randomness beacon pulse
    /// using Soroban's native CAP-59 BLS12-381 `hash_to_g1` and `pairing_check` host functions.
    ///
    /// Verifies: `e(sig, -G2) * e(H(SHA256(round_be)), pk) == 1`.
    pub fn submit_drand_pulse(env: &Env, round: u64, signature_g1: BytesN<96>) -> BytesN<32> {
        if round == 0 {
            panic_with_error!(env, RiftOracleError::InvalidRound);
        }
        let key = DataKey::Pulse(round);
        if env.storage().persistent().has(&key) {
            panic_with_error!(env, RiftOracleError::RoundAlreadySubmitted);
        }

        let cfg = read_config(env);
        let bls = env.crypto().bls12_381();

        let sig_point = Bls12381G1Affine::from_bytes(signature_g1.clone());
        if !bls.g1_is_in_subgroup(&sig_point) {
            panic_with_error!(env, RiftOracleError::InvalidSignatureSubgroup);
        }

        // drand quicknet message: SHA256(big_endian(round))
        let round_bytes = Bytes::from_array(env, &round.to_be_bytes());
        let msg_hash: Bytes = env.crypto().sha256(&round_bytes).into();
        let h_point = bls.hash_to_g1(&msg_hash, &cfg.dst);

        let g2_gen = bls12_381_g2_generator(env);
        let pk_point = Bls12381G2Affine::from_bytes(cfg.pubkey_g2);

        // Verify e(sig, G2) == e(H(m), pk)  <=>  e(sig, -G2) * e(H(m), pk) == 1
        let vp1 = vec![env, sig_point, h_point];
        let vp2 = vec![env, -g2_gen, pk_point];
        if !bls.pairing_check(vp1, vp2) {
            panic_with_error!(env, RiftOracleError::InvalidBlsSignature);
        }

        // Derive canonical drand randomness = SHA256(compressed_g1(sig))
        let compressed = compress_g1(&signature_g1);
        let randomness: BytesN<32> = env
            .crypto()
            .sha256(&Bytes::from_array(env, &compressed))
            .into();

        store_pulse(env, round, &randomness);
        DrandPulseSubmitted {
            round,
            randomness: randomness.clone(),
        }
        .publish(env);

        randomness
    }

    /// Permanently disables `submit_dev_pulse` for mainnet hardening (admin-only, irreversible).
    pub fn lock_dev_pulses(env: &Env) {
        let admin = read_admin(env);
        admin.require_auth();

        env.storage().instance().set(&DataKey::DevLocked, &true);
        bump_instance(env);

        DevPulsesLocked { admin }.publish(env);
    }

    pub fn is_dev_locked(env: &Env) -> bool {
        bump_instance(env);
        env.storage()
            .instance()
            .get(&DataKey::DevLocked)
            .unwrap_or(false)
    }

    /// Admin-only sandbox pulse submission for local testing and unit tests when no live
    /// `drand` relayer is feeding BLS12-381 pulses.
    pub fn submit_dev_pulse(env: &Env, round: u64, entropy: BytesN<32>) -> BytesN<32> {
        if Self::is_dev_locked(env) {
            panic_with_error!(env, RiftOracleError::DevModeLocked);
        }
        let admin = read_admin(env);
        admin.require_auth();

        if round == 0 {
            panic_with_error!(env, RiftOracleError::InvalidRound);
        }
        let key = DataKey::Pulse(round);
        if env.storage().persistent().has(&key) {
            panic_with_error!(env, RiftOracleError::RoundAlreadySubmitted);
        }

        store_pulse(env, round, &entropy);
        DevPulseSubmitted {
            round,
            randomness: entropy.clone(),
        }
        .publish(env);

        entropy
    }

    /// Returns the verified 32-byte randomness for `round`.
    pub fn get_randomness(env: &Env, round: u64) -> BytesN<32> {
        let key = DataKey::Pulse(round);
        let rand: BytesN<32> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RiftOracleError::RoundNotFound));
        env.storage()
            .persistent()
            .extend_ttl(&key, PULSE_TTL_THRESHOLD, PULSE_EXTEND_AMOUNT);
        rand
    }

    /// Returns the latest verified `(round, randomness)` if `latest >= min_round` and `latest != 0`.
    /// Panics with `RiftOracleError::StaleRound` otherwise.
    pub fn get_fresh_randomness(env: &Env, min_round: u64) -> (u64, BytesN<32>) {
        let latest: u64 = env
            .storage()
            .instance()
            .get(&DataKey::LatestRound)
            .unwrap_or(0);
        if latest < min_round || latest == 0 {
            panic_with_error!(env, RiftOracleError::StaleRound);
        }
        bump_instance(env);
        (latest, Self::get_randomness(env, latest))
    }

    pub fn has_round(env: &Env, round: u64) -> bool {
        env.storage().persistent().has(&DataKey::Pulse(round))
    }

    pub fn latest_round(env: &Env) -> u64 {
        bump_instance(env);
        env.storage()
            .instance()
            .get(&DataKey::LatestRound)
            .unwrap_or(0)
    }

    /// Deterministic domain-separated entropy derivation:
    /// `SHA256(randomness(round) || xdr(domain) || nonce_be)`.
    pub fn derive_entropy(env: &Env, round: u64, domain: Symbol, nonce: u64) -> BytesN<32> {
        use soroban_sdk::xdr::ToXdr;
        let base = Self::get_randomness(env, round);
        let mut preimage = Bytes::new(env);
        preimage.append(&base.into());
        preimage.append(&domain.to_xdr(env));
        preimage.append(&Bytes::from_array(env, &nonce.to_be_bytes()));
        env.crypto().sha256(&preimage).into()
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        crypto::bls12_381::Bls12381Fr, symbol_short, testutils::Address as _, Env, U256,
    };

    #[test]
    fn test_real_bls12_381_drand_verification_and_derivation() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let bls = env.crypto().bls12_381();
        let g2_gen = bls12_381_g2_generator(&env);

        // Generate a real BLS12-381 keypair: sk in Fr, pk = sk * G2
        let sk = Bls12381Fr::from_u256(U256::from_u128(&env, 0x1337_cafe_dead_beef));
        let pk_g2 = bls.g2_mul(&g2_gen, &sk);
        let dst = Bytes::from_slice(&env, DRAND_QUICKNET_DST);

        let contract_id = env.register(RiftOracle, (&admin, pk_g2.to_bytes(), dst.clone()));
        let client = RiftOracleClient::new(&env, &contract_id);

        // Sign drand round 42_000: H = hash_to_g1(SHA256(round_be), DST), sig = sk * H
        let round = 42_000u64;
        let msg_hash: Bytes = env
            .crypto()
            .sha256(&Bytes::from_array(&env, &round.to_be_bytes()))
            .into();
        let h_point = bls.hash_to_g1(&msg_hash, &dst);
        let sig_point = bls.g1_mul(&h_point, &sk);

        // Submit permissionlessly and verify pairing succeeds
        let rand = client.submit_drand_pulse(&round, &sig_point.to_bytes());
        assert_eq!(client.get_randomness(&round), rand);
        assert!(client.has_round(&round));
        assert_eq!(client.latest_round(), round);

        // Domain-separated derivation must be deterministic and distinct across domains/nonces
        let e1 = client.derive_entropy(&round, &symbol_short!("RIFT"), &1);
        let e2 = client.derive_entropy(&round, &symbol_short!("RIFT"), &1);
        let e3 = client.derive_entropy(&round, &symbol_short!("RIFT"), &2);
        let e4 = client.derive_entropy(&round, &symbol_short!("BTL"), &1);
        assert_eq!(e1, e2);
        assert_ne!(e1, e3);
        assert_ne!(e1, e4);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #5)")]
    fn test_invalid_bls_signature_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let bls = env.crypto().bls12_381();
        let g2_gen = bls12_381_g2_generator(&env);

        let sk = Bls12381Fr::from_u256(U256::from_u128(&env, 9999));
        let wrong_sk = Bls12381Fr::from_u256(U256::from_u128(&env, 8888));
        let pk_g2 = bls.g2_mul(&g2_gen, &sk);
        let dst = Bytes::from_slice(&env, DRAND_QUICKNET_DST);

        let contract_id = env.register(RiftOracle, (&admin, pk_g2.to_bytes(), dst.clone()));
        let client = RiftOracleClient::new(&env, &contract_id);

        let round = 100u64;
        let msg_hash: Bytes = env
            .crypto()
            .sha256(&Bytes::from_array(&env, &round.to_be_bytes()))
            .into();
        let h_point = bls.hash_to_g1(&msg_hash, &dst);
        let forged_sig = bls.g1_mul(&h_point, &wrong_sk);

        client.submit_drand_pulse(&round, &forged_sig.to_bytes());
    }

    #[test]
    fn test_dev_pulse_for_sandbox() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let g2_gen = bls12_381_g2_generator(&env);
        let contract_id = env.register(
            RiftOracle,
            (&admin, g2_gen.to_bytes(), Bytes::new(&env)),
        );
        let client = RiftOracleClient::new(&env, &contract_id);

        let entropy = BytesN::from_array(&env, &[0xABu8; 32]);
        let stored = client.submit_dev_pulse(&7, &entropy);
        assert_eq!(stored, entropy);
        assert_eq!(client.get_randomness(&7), entropy);
        assert_eq!(client.latest_round(), 7);
    }

    #[test]
    fn test_lock_dev_pulses_permanently_disables_dev_mode() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let g2_gen = bls12_381_g2_generator(&env);
        let contract_id = env.register(
            RiftOracle,
            (&admin, g2_gen.to_bytes(), Bytes::new(&env)),
        );
        let client = RiftOracleClient::new(&env, &contract_id);

        assert!(!client.is_dev_locked());
        let entropy = BytesN::from_array(&env, &[0x11u8; 32]);
        assert_eq!(client.submit_dev_pulse(&1, &entropy), entropy);

        client.lock_dev_pulses();
        assert!(client.is_dev_locked());

        let err = client
            .try_submit_dev_pulse(&2, &BytesN::from_array(&env, &[0x22u8; 32]))
            .unwrap_err()
            .unwrap();
        assert_eq!(err, RiftOracleError::DevModeLocked.into());
        assert!(client.is_dev_locked());
    }

    #[test]
    fn test_get_fresh_randomness() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let g2_gen = bls12_381_g2_generator(&env);
        let contract_id = env.register(
            RiftOracle,
            (&admin, g2_gen.to_bytes(), Bytes::new(&env)),
        );
        let client = RiftOracleClient::new(&env, &contract_id);

        // No pulses yet (latest == 0) must reject even min_round = 0
        let empty_err = client.try_get_fresh_randomness(&0).unwrap_err().unwrap();
        assert_eq!(empty_err, RiftOracleError::StaleRound.into());

        let entropy = BytesN::from_array(&env, &[0xCDu8; 32]);
        client.submit_dev_pulse(&42, &entropy);

        assert_eq!(client.get_fresh_randomness(&42), (42, entropy.clone()));
        assert_eq!(client.get_fresh_randomness(&10), (42, entropy));

        let stale_err = client.try_get_fresh_randomness(&43).unwrap_err().unwrap();
        assert_eq!(stale_err, RiftOracleError::StaleRound.into());
    }
}
