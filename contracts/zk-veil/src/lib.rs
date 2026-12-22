#![no_std]

mod poseidon_constants;

use poseidon_constants::{
    P6_MDS, P6_RC, P6_ROUNDS_F, P6_ROUNDS_P, P6_T, P7_MDS, P7_RC, P7_ROUNDS_F, P7_ROUNDS_P, P7_T,
};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    panic_with_error, vec, Address, Bytes, BytesN, Env, Symbol, Vec, U256,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_TTL_THRESHOLD: u32 = INSTANCE_EXTEND_AMOUNT - DAY_IN_LEDGERS;
const VK_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const VK_TTL_THRESHOLD: u32 = VK_EXTEND_AMOUNT - DAY_IN_LEDGERS;

/// Circuit IDs for HEX & DAGGER Groth16 circuits.
pub const CIRCUIT_GARRISON_COMMIT: u32 = 0;
pub const CIRCUIT_SCOUT_RESPONSE: u32 = 1;
pub const CIRCUIT_STEALTH_MARCH: u32 = 2;

/// BN254 scalar field modulus `r` (big-endian):
/// `0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001`
const BN254_FR_MODULUS_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
    0x28, 0x33, 0xe8, 0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00, 0x00, 0x01,
];

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ZkVeilError {
    AdminNotSet = 1,
    VkNotSet = 2,
    InvalidVk = 3,
    PublicInputLengthMismatch = 4,
    ScalarOutOfRange = 5,
    InvalidProofPoint = 6,
}

/// Groth16 Verification Key over BN254 (Ethereum / snarkjs / CAP-74 uncompressed point format).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Groth16Vk {
    pub alpha_g1: BytesN<64>,
    pub beta_g2: BytesN<128>,
    pub gamma_g2: BytesN<128>,
    pub delta_g2: BytesN<128>,
    /// Public-input commitment points `IC[0..=n]`.
    pub ic: Vec<BytesN<64>>,
}

/// Groth16 Proof over BN254 (`A in G1`, `B in G2`, `C in G1`).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Groth16Proof {
    pub a: BytesN<64>,
    pub b: BytesN<128>,
    pub c: BytesN<64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    DevMode,
    Vk(u32),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VkRegistered {
    #[topic]
    pub circuit_id: u32,
    pub num_public_inputs: u32,
}

#[contract]
pub struct ZkVeil;

fn read_admin(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| panic_with_error!(env, ZkVeilError::AdminNotSet))
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
}

fn bn254_fr_modulus(env: &Env) -> U256 {
    U256::from_be_bytes(env, &Bytes::from_array(env, &BN254_FR_MODULUS_BE))
}

fn build_matrix(env: &Env, flat: &[[u8; 32]], rows: usize, cols: usize) -> Vec<Vec<U256>> {
    let mut mat = Vec::new(env);
    for r in 0..rows {
        let mut row = Vec::new(env);
        for c in 0..cols {
            let b = Bytes::from_array(env, &flat[r * cols + c]);
            row.push_back(U256::from_be_bytes(env, &b));
        }
        mat.push_back(row);
    }
    mat
}

fn run_poseidon(
    env: &Env,
    inputs: &Vec<U256>,
    t: u32,
    rounds_f: u32,
    rounds_p: u32,
    mds_flat: &[[u8; 32]],
    rc_flat: &[[u8; 32]],
) -> U256 {
    let modulus = bn254_fr_modulus(env);
    let mut state = Vec::new(env);
    state.push_back(U256::from_u32(env, 0));
    for inp in inputs.iter() {
        if inp >= modulus {
            panic_with_error!(env, ZkVeilError::ScalarOutOfRange);
        }
        state.push_back(inp);
    }

    let t_usize = t as usize;
    let total_rounds = (rounds_f + rounds_p) as usize;
    let mds = build_matrix(env, mds_flat, t_usize, t_usize);
    let rc = build_matrix(env, rc_flat, total_rounds, t_usize);

    let out = env.crypto_hazmat().poseidon_permutation(
        &state,
        Symbol::new(env, "BN254"),
        t,
        5,
        rounds_f,
        rounds_p,
        &mds,
        &rc,
    );
    out.get(0).unwrap()
}

fn u256_to_bytes32(env: &Env, val: &U256) -> BytesN<32> {
    let bytes = val.to_be_bytes();
    let mut arr = [0u8; 32];
    bytes.copy_into_slice(&mut arr);
    BytesN::from_array(env, &arr)
}

#[contractimpl]
impl ZkVeil {
    /// Initializes the Protocol 25 CAP-74 BN254 Groth16 + CAP-75 Poseidon verifier.
    /// Production mode (`dev_mode = false`) is enabled by default.
    pub fn __constructor(env: &Env, admin: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::DevMode, &false);
        bump_instance(env);
    }

    /// Registers or updates the Groth16 verification key for a circuit ID
    /// (`0 = garrison_commit`, `1 = scout_response`, `2 = stealth_march`).
    pub fn set_vk(env: &Env, circuit_id: u32, vk: Groth16Vk) {
        let admin = read_admin(env);
        admin.require_auth();

        if vk.ic.is_empty() {
            panic_with_error!(env, ZkVeilError::InvalidVk);
        }

        let bn = env.crypto().bn254();
        let alpha = Bn254G1Affine::from_bytes(vk.alpha_g1.clone());
        if !bn.g1_is_on_curve(&alpha) {
            panic_with_error!(env, ZkVeilError::InvalidVk);
        }
        for ic_pt in vk.ic.iter() {
            if !bn.g1_is_on_curve(&Bn254G1Affine::from_bytes(ic_pt)) {
                panic_with_error!(env, ZkVeilError::InvalidVk);
            }
        }

        let num_public_inputs = vk.ic.len() - 1;
        let key = DataKey::Vk(circuit_id);
        env.storage().persistent().set(&key, &vk);
        env.storage()
            .persistent()
            .extend_ttl(&key, VK_TTL_THRESHOLD, VK_EXTEND_AMOUNT);
        bump_instance(env);

        VkRegistered {
            circuit_id,
            num_public_inputs,
        }
        .publish(env);
    }

    pub fn get_vk(env: &Env, circuit_id: u32) -> Groth16Vk {
        let key = DataKey::Vk(circuit_id);
        let vk: Groth16Vk = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, ZkVeilError::VkNotSet));
        env.storage()
            .persistent()
            .extend_ttl(&key, VK_TTL_THRESHOLD, VK_EXTEND_AMOUNT);
        vk
    }

    pub fn has_vk(env: &Env, circuit_id: u32) -> bool {
        env.storage().persistent().has(&DataKey::Vk(circuit_id))
    }

    /// Toggles sandbox dev-mode bypass (admin-only). Keep `false` in production / testnet.
    pub fn set_dev_mode(env: &Env, enabled: bool) {
        let admin = read_admin(env);
        admin.require_auth();
        env.storage().instance().set(&DataKey::DevMode, &enabled);
        bump_instance(env);
    }

    pub fn is_dev_mode(env: &Env) -> bool {
        bump_instance(env);
        env.storage()
            .instance()
            .get(&DataKey::DevMode)
            .unwrap_or(false)
    }

    /// Verifies a BN254 Groth16 proof using Soroban Protocol 25 CAP-74 native host functions:
    /// `e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1`
    /// where `vk_x = IC[0] + sum_i(public_inputs[i] * IC[i + 1])`.
    pub fn verify_proof(
        env: &Env,
        circuit_id: u32,
        proof: Groth16Proof,
        public_inputs: Vec<U256>,
    ) -> bool {
        let dev_mode: bool = env
            .storage()
            .instance()
            .get(&DataKey::DevMode)
            .unwrap_or(false);
        if dev_mode && !env.storage().persistent().has(&DataKey::Vk(circuit_id)) {
            return circuit_id <= CIRCUIT_STEALTH_MARCH;
        }

        let vk = Self::get_vk(env, circuit_id);
        if vk.ic.len() != public_inputs.len() + 1 {
            panic_with_error!(env, ZkVeilError::PublicInputLengthMismatch);
        }

        let modulus = bn254_fr_modulus(env);
        let bn = env.crypto().bn254();

        let a = Bn254G1Affine::from_bytes(proof.a);
        let c = Bn254G1Affine::from_bytes(proof.c);
        if !bn.g1_is_on_curve(&a) || !bn.g1_is_on_curve(&c) {
            panic_with_error!(env, ZkVeilError::InvalidProofPoint);
        }

        // Compute vk_x = IC[0] + sum_{i=0}^{n-1} public_inputs[i] * IC[i+1]
        let ic0 = Bn254G1Affine::from_bytes(vk.ic.get(0).unwrap());
        let vk_x = if public_inputs.is_empty() {
            ic0
        } else {
            let mut pts = Vec::new(env);
            let mut scalars = Vec::new(env);
            for i in 0..public_inputs.len() {
                let inp = public_inputs.get(i).unwrap();
                if inp >= modulus {
                    panic_with_error!(env, ZkVeilError::ScalarOutOfRange);
                }
                pts.push_back(Bn254G1Affine::from_bytes(vk.ic.get(i + 1).unwrap()));
                scalars.push_back(Bn254Fr::from_u256(inp));
            }
            let msm = bn.g1_msm(pts, scalars);
            bn.g1_add(&ic0, &msm)
        };

        let alpha = Bn254G1Affine::from_bytes(vk.alpha_g1);
        let b = Bn254G2Affine::from_bytes(proof.b);
        let beta = Bn254G2Affine::from_bytes(vk.beta_g2);
        let gamma = Bn254G2Affine::from_bytes(vk.gamma_g2);
        let delta = Bn254G2Affine::from_bytes(vk.delta_g2);

        // Multi-pairing check: e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1
        let vp1 = vec![env, -a, alpha, vk_x, c];
        let vp2 = vec![env, b, beta, gamma, delta];
        bn.pairing_check(vp1, vp2)
    }

    /// Computes canonical Circomlib `Poseidon(6)` over BN254 using Soroban CAP-75 native
    /// `poseidon_permutation` host function (`t = 7`, `rounds_f = 8`, `rounds_p = 63`, `d = 5`).
    /// Matches `circuits/src/garrison_commit.circom` and `scout_response.circom` bit-for-bit.
    pub fn commit_garrison(
        env: &Env,
        vanguard: u32,
        ranger: u32,
        arcanist: u32,
        raider: u32,
        trap: u32,
        salt: U256,
    ) -> BytesN<32> {
        let inputs = vec![
            env,
            U256::from_u32(env, vanguard),
            U256::from_u32(env, ranger),
            U256::from_u32(env, arcanist),
            U256::from_u32(env, raider),
            U256::from_u32(env, trap),
            salt,
        ];
        let hash = run_poseidon(env, &inputs, P6_T, P6_ROUNDS_F, P6_ROUNDS_P, P6_MDS, P6_RC);
        u256_to_bytes32(env, &hash)
    }

    /// Computes canonical Circomlib `Poseidon(7)` over BN254 using Soroban CAP-75 native
    /// `poseidon_permutation` host function (`t = 8`, `rounds_f = 8`, `rounds_p = 64`, `d = 5`).
    /// Matches `circuits/src/stealth_march.circom` bit-for-bit.
    pub fn commit_march(
        env: &Env,
        target_q: u32,
        target_r: u32,
        vanguard: u32,
        ranger: u32,
        arcanist: u32,
        raider: u32,
        salt: U256,
    ) -> BytesN<32> {
        let inputs = vec![
            env,
            U256::from_u32(env, target_q),
            U256::from_u32(env, target_r),
            U256::from_u32(env, vanguard),
            U256::from_u32(env, ranger),
            U256::from_u32(env, arcanist),
            U256::from_u32(env, raider),
            salt,
        ];
        let hash = run_poseidon(env, &inputs, P7_T, P7_ROUNDS_F, P7_ROUNDS_P, P7_MDS, P7_RC);
        u256_to_bytes32(env, &hash)
    }
}

#[cfg(test)]
pub mod test_helpers {
    use super::*;
    use soroban_sdk::bytesn;

    /// BN254 G1 generator `(1, 2)` in Soroban big-endian uncompressed format.
    pub fn bn254_g1_gen(env: &Env) -> Bn254G1Affine {
        Bn254G1Affine::from_bytes(bytesn!(
            env,
            0x00000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002
        ))
    }

    /// BN254 G2 generator in Soroban big-endian uncompressed format (`X_c1 || X_c0 || Y_c1 || Y_c0`).
    pub fn bn254_g2_gen(env: &Env) -> Bn254G2Affine {
        Bn254G2Affine::from_bytes(bytesn!(
            env,
            0x198e9393920d483a7260bfb731fb5d25f1aa493335a9e71297e485b7aef312c21800deef121f1e76426a00665e5c4479674322d4f75edadd46debd5cd992f6ed090689d0585ff075ec9e99ad690c3395bc4b313370b38ef355acdadcd122975b12c85ea5db8c6deb4aab71808dcb408fe3d1e7690c43d37b4ce6cc0166fa7daa
        ))
    }

    /// Generates a cryptographically valid BN254 Groth16 Verification Key + Proof pair
    /// for `n` public inputs using a known toxic-waste trapdoor (`beta = gamma = delta = 1` on G2,
    /// non-trivial `alpha`, `ic[]`, `a`, `b = G2`, and solved `c` satisfying the exact pairing check).
    pub fn make_valid_vk_and_proof(
        env: &Env,
        public_inputs: &Vec<U256>,
    ) -> (Groth16Vk, Groth16Proof) {
        let bn = env.crypto().bn254();
        let g1 = bn254_g1_gen(env);
        let g2 = bn254_g2_gen(env);

        let alpha_s = Bn254Fr::from_u256(U256::from_u32(env, 7));
        let alpha_g1 = bn.g1_mul(&g1, &alpha_s);

        // Build IC[0..=n] = (11 + k) * G1 and accumulate v = ic0 + sum(x_i * ic_{i+1})
        let mut ic = Vec::new(env);
        let ic0_s = Bn254Fr::from_u256(U256::from_u32(env, 11));
        ic.push_back(bn.g1_mul(&g1, &ic0_s).to_bytes());
        let mut v_s = ic0_s;

        for i in 0..public_inputs.len() {
            let coeff = Bn254Fr::from_u256(U256::from_u32(env, 13 + i));
            ic.push_back(bn.g1_mul(&g1, &coeff).to_bytes());
            let x_fr = Bn254Fr::from_u256(public_inputs.get(i).unwrap());
            let term = bn.fr_mul(&x_fr, &coeff);
            v_s = bn.fr_add(&v_s, &term);
        }

        // Choose A = a_s * G1, B = 1 * G2, beta = gamma = delta = 1 * G2.
        // Equation: -a_s * 1 + alpha_s * 1 + v_s * 1 + c_s * 1 == 0 (mod r)
        // => c_s = a_s - alpha_s - v_s (mod r)
        let a_s = Bn254Fr::from_u256(U256::from_u32(env, 999));
        let c_s = bn.fr_sub(&bn.fr_sub(&a_s, &alpha_s), &v_s);

        let a_pt = bn.g1_mul(&g1, &a_s);
        let c_pt = bn.g1_mul(&g1, &c_s);

        let vk = Groth16Vk {
            alpha_g1: alpha_g1.to_bytes(),
            beta_g2: g2.to_bytes(),
            gamma_g2: g2.to_bytes(),
            delta_g2: g2.to_bytes(),
            ic,
        };
        let proof = Groth16Proof {
            a: a_pt.to_bytes(),
            b: g2.to_bytes(),
            c: c_pt.to_bytes(),
        };
        (vk, proof)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{bytesn, testutils::Address as _, Env};
    use test_helpers::{bn254_g1_gen, make_valid_vk_and_proof};

    #[test]
    fn test_real_bn254_groth16_pairing_verification() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let contract_id = env.register(ZkVeil, (&admin,));
        let client = ZkVeilClient::new(&env, &contract_id);

        let pub_inputs = vec![
            &env,
            U256::from_u32(&env, 42),
            U256::from_u32(&env, 2),
            U256::from_u32(&env, 100),
        ];
        let (vk, proof) = make_valid_vk_and_proof(&env, &pub_inputs);

        client.set_vk(&CIRCUIT_GARRISON_COMMIT, &vk);
        assert!(client.has_vk(&CIRCUIT_GARRISON_COMMIT));

        // Real CAP-74 BN254 pairing check MUST succeed
        assert!(client.verify_proof(&CIRCUIT_GARRISON_COMMIT, &proof, &pub_inputs));

        // Tampering with public inputs MUST fail pairing check
        let bad_inputs = vec![
            &env,
            U256::from_u32(&env, 43),
            U256::from_u32(&env, 2),
            U256::from_u32(&env, 100),
        ];
        assert!(!client.verify_proof(&CIRCUIT_GARRISON_COMMIT, &proof, &bad_inputs));

        // Tampering with proof.c MUST fail pairing check
        let bn = env.crypto().bn254();
        let bad_c = bn.g1_add(&Bn254G1Affine::from_bytes(proof.c.clone()), &bn254_g1_gen(&env));
        let bad_proof = Groth16Proof {
            a: proof.a.clone(),
            b: proof.b.clone(),
            c: bad_c.to_bytes(),
        };
        assert!(!client.verify_proof(&CIRCUIT_GARRISON_COMMIT, &bad_proof, &pub_inputs));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #5)")]
    fn test_groth16_rejects_unreduced_scalar() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let contract_id = env.register(ZkVeil, (&admin,));
        let client = ZkVeilClient::new(&env, &contract_id);

        let pub_inputs = vec![&env, U256::from_u32(&env, 1)];
        let (vk, proof) = make_valid_vk_and_proof(&env, &pub_inputs);
        client.set_vk(&CIRCUIT_GARRISON_COMMIT, &vk);

        let unreduced = vec![&env, bn254_fr_modulus(&env)];
        client.verify_proof(&CIRCUIT_GARRISON_COMMIT, &proof, &unreduced);
    }

    #[test]
    fn test_cap75_poseidon_matches_circomlib_bit_for_bit() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let contract_id = env.register(ZkVeil, (&admin,));
        let client = ZkVeilClient::new(&env, &contract_id);

        // Verified against circomlibjs buildPoseidon()
        let garrison_hash = client.commit_garrison(
            &5,
            &3,
            &2,
            &1,
            &1,
            &U256::from_u128(&env, 123_456_789),
        );
        let expected_garrison = bytesn!(
            &env,
            0x02e6d0d9511485b8f530684c5c1821043af74d2a2c8cea28805b1374d467023f
        );
        assert_eq!(garrison_hash, expected_garrison);

        let march_hash = client.commit_march(
            &4,
            &5,
            &5,
            &3,
            &2,
            &1,
            &U256::from_u128(&env, 987_654_321),
        );
        let expected_march = bytesn!(
            &env,
            0x0d96daebfbc5ed7dc61569ebf740a9926aca30d80b1fced792160caac2acb2a5
        );
        assert_eq!(march_hash, expected_march);
    }
}
