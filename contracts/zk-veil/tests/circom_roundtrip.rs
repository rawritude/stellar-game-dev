use soroban_sdk::{testutils::Address as _, Address, Bytes, BytesN, Env, Vec, U256};
use zk_veil::{Groth16Proof, Groth16Vk, ZkVeil, ZkVeilClient, CIRCUIT_GARRISON_COMMIT};

const FIXTURE_JSON: &str = include_str!("circom_groth16_fixture.json");

fn hex_nibble(b: u8) -> u8 {
    match b {
        b'0'..=b'9' => b - b'0',
        b'a'..=b'f' => b - b'a' + 10,
        b'A'..=b'F' => b - b'A' + 10,
        _ => panic!("invalid hex byte: {}", b as char),
    }
}

fn decode_hex<const N: usize>(hex: &str) -> [u8; N] {
    let clean = hex.strip_prefix("0x").unwrap_or(hex);
    assert_eq!(clean.len(), N * 2, "expected {} hex chars, got {}", N * 2, clean.len());
    let bytes = clean.as_bytes();
    let mut out = [0u8; N];
    for i in 0..N {
        out[i] = (hex_nibble(bytes[2 * i]) << 4) | hex_nibble(bytes[2 * i + 1]);
    }
    out
}

fn json_string_field<'a>(json: &'a str, key: &str) -> &'a str {
    let needle = format!("\"{key}\"");
    let start = json.find(&needle).unwrap_or_else(|| panic!("missing key {key}"));
    let rest = &json[start + needle.len()..];
    let colon = rest.find(':').expect("missing colon");
    let after_colon = rest[colon + 1..].trim_start();
    assert!(after_colon.starts_with('"'), "expected string value for {key}");
    let content = &after_colon[1..];
    let end = content.find('"').expect("unterminated string");
    &content[..end]
}

fn json_u32_field(json: &str, key: &str) -> u32 {
    let needle = format!("\"{key}\"");
    let start = json.find(&needle).unwrap_or_else(|| panic!("missing key {key}"));
    let rest = &json[start + needle.len()..];
    let colon = rest.find(':').expect("missing colon");
    let after_colon = rest[colon + 1..].trim_start();
    let end = after_colon
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(after_colon.len());
    after_colon[..end].parse::<u32>().expect("invalid u32")
}

fn json_string_array<'a>(json: &'a str, key: &str) -> std::vec::Vec<&'a str> {
    let needle = format!("\"{key}\"");
    let start = json.find(&needle).unwrap_or_else(|| panic!("missing key {key}"));
    let rest = &json[start + needle.len()..];
    let bracket_open = rest.find('[').expect("missing '['");
    let inner = &rest[bracket_open + 1..];
    let bracket_close = inner.find(']').expect("missing ']'");
    let body = &inner[..bracket_close];
    let mut items = std::vec::Vec::new();
    let mut cursor = body;
    while let Some(q1) = cursor.find('"') {
        let after = &cursor[q1 + 1..];
        let q2 = after.find('"').expect("unterminated array string");
        items.push(&after[..q2]);
        cursor = &after[q2 + 1..];
    }
    items
}

fn u256_from_hex(env: &Env, hex: &str) -> U256 {
    let arr = decode_hex::<32>(hex);
    U256::from_be_bytes(env, &Bytes::from_array(env, &arr))
}

fn u256_from_decimal(env: &Env, dec: &str) -> U256 {
    let mut acc = [0u8; 32];
    for ch in dec.bytes() {
        let digit = (ch - b'0') as u16;
        let mut carry = digit;
        for byte in acc.iter_mut().rev() {
            let val = (*byte as u16) * 10 + carry;
            *byte = (val & 0xff) as u8;
            carry = val >> 8;
        }
        assert_eq!(carry, 0, "decimal overflows 256 bits");
    }
    U256::from_be_bytes(env, &Bytes::from_array(env, &acc))
}

#[test]
fn test_real_circom_garrison_commit_proof_verifies_on_soroban() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let contract_id = env.register(ZkVeil, (&admin,));
    let client = ZkVeilClient::new(&env, &contract_id);

    // Build Groth16Vk directly from real Circom garrison_commit_vk.json encoded by @hex-and-dagger/stellar-bridge
    let mut ic = Vec::new(&env);
    for ic_hex in json_string_array(FIXTURE_JSON, "ic") {
        ic.push_back(BytesN::from_array(&env, &decode_hex::<64>(ic_hex)));
    }
    let vk = Groth16Vk {
        alpha_g1: BytesN::from_array(&env, &decode_hex::<64>(json_string_field(FIXTURE_JSON, "alpha_g1"))),
        beta_g2: BytesN::from_array(&env, &decode_hex::<128>(json_string_field(FIXTURE_JSON, "beta_g2"))),
        gamma_g2: BytesN::from_array(&env, &decode_hex::<128>(json_string_field(FIXTURE_JSON, "gamma_g2"))),
        delta_g2: BytesN::from_array(&env, &decode_hex::<128>(json_string_field(FIXTURE_JSON, "delta_g2"))),
        ic,
    };

    // Build Groth16Proof directly from real snarkjs proof encoded by @hex-and-dagger/stellar-bridge
    let proof = Groth16Proof {
        a: BytesN::from_array(&env, &decode_hex::<64>(json_string_field(FIXTURE_JSON, "a"))),
        b: BytesN::from_array(&env, &decode_hex::<128>(json_string_field(FIXTURE_JSON, "b"))),
        c: BytesN::from_array(&env, &decode_hex::<64>(json_string_field(FIXTURE_JSON, "c"))),
    };

    // Build public_inputs Vec<U256> from encoded BN254 Fr scalars
    let raw_inputs = json_string_array(FIXTURE_JSON, "publicInputs");
    assert_eq!(raw_inputs.len(), 3, "garrison_commit has 3 public signals");
    let mut public_inputs = Vec::new(&env);
    for hex_sig in &raw_inputs {
        public_inputs.push_back(u256_from_hex(&env, hex_sig));
    }

    client.set_vk(&CIRCUIT_GARRISON_COMMIT, &vk);
    assert!(client.has_vk(&CIRCUIT_GARRISON_COMMIT));

    // 1. Real Circom -> stellar-bridge -> Soroban CAP-74 BN254 Groth16 verification MUST pass!
    assert!(
        client.verify_proof(&CIRCUIT_GARRISON_COMMIT, &proof, &public_inputs),
        "Real Circom garrison_commit Groth16 proof must verify on Soroban CAP-74 BN254 host"
    );

    // 2. Flipping one bit in public_inputs MUST fail pairing verification!
    let mut flipped_bytes = decode_hex::<32>(raw_inputs[0]);
    flipped_bytes[31] ^= 0x01;
    let mut tampered_inputs = Vec::new(&env);
    tampered_inputs.push_back(U256::from_be_bytes(&env, &Bytes::from_array(&env, &flipped_bytes)));
    tampered_inputs.push_back(public_inputs.get(1).unwrap());
    tampered_inputs.push_back(public_inputs.get(2).unwrap());
    assert!(
        !client.verify_proof(&CIRCUIT_GARRISON_COMMIT, &proof, &tampered_inputs),
        "Flipping 1 bit in public_inputs[0] must invalidate the Groth16 proof"
    );

    // 3. On-chain CAP-75 Poseidon(6) commitment MUST match public_inputs[0] bit-for-bit!
    let vanguard = json_u32_field(FIXTURE_JSON, "vanguard");
    let ranger = json_u32_field(FIXTURE_JSON, "ranger");
    let arcanist = json_u32_field(FIXTURE_JSON, "arcanist");
    let raider = json_u32_field(FIXTURE_JSON, "raider");
    let trap = json_u32_field(FIXTURE_JSON, "trap");
    let salt = u256_from_decimal(&env, json_string_field(FIXTURE_JSON, "salt"));

    let on_chain_commit = client.commit_garrison(&vanguard, &ranger, &arcanist, &raider, &trap, &salt);
    let expected_commit = BytesN::from_array(&env, &decode_hex::<32>(raw_inputs[0]));
    assert_eq!(
        on_chain_commit, expected_commit,
        "On-chain CAP-75 Poseidon(6) commitment must equal Circom proof public_inputs[0]"
    );
}
