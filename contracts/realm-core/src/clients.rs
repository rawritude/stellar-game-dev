use crate::types::Groth16Proof;
use soroban_sdk::{contractclient, Address, BytesN, Env, MuxedAddress, Symbol, Vec, U256};

#[contractclient(name = "RealmGoldClient")]
pub trait RealmGoldInterface {
    fn transfer(e: Env, from: Address, to: MuxedAddress, amount: i128);
    fn mint(e: Env, caller: Address, to: Address, amount: i128);
    fn balance(e: Env, account: Address) -> i128;
}

#[contractclient(name = "RealmAssetsClient")]
pub trait RealmAssetsInterface {
    fn mint_land_deed(
        e: Env,
        caller: Address,
        to: Address,
        realm_id: u32,
        q: u32,
        r: u32,
        biome: u32,
        keep_level: u32,
    ) -> u32;

    fn mint_relic(
        e: Env,
        caller: Address,
        to: Address,
        token_id: u32,
        relic_kind: u32,
        power_bonus: u32,
        rarity: u32,
    ) -> u32;

    fn update_deed_level(e: Env, caller: Address, token_id: u32, new_keep_level: u32);

    fn game_transfer_deed(e: Env, caller: Address, from: Address, to: Address, token_id: u32);
}

#[contractclient(name = "RiftOracleClient")]
pub trait RiftOracleInterface {
    fn get_randomness(env: Env, round: u64) -> BytesN<32>;
    fn derive_entropy(env: Env, round: u64, domain: Symbol, nonce: u64) -> BytesN<32>;
}

#[contractclient(name = "ZkVeilClient")]
pub trait ZkVeilInterface {
    fn verify_proof(
        env: Env,
        circuit_id: u32,
        proof: Groth16Proof,
        public_inputs: Vec<U256>,
    ) -> bool;

    fn commit_garrison(
        env: Env,
        vanguard: u32,
        ranger: u32,
        arcanist: u32,
        raider: u32,
        trap: u32,
        salt: U256,
    ) -> BytesN<32>;

    fn commit_march(
        env: Env,
        target_q: u32,
        target_r: u32,
        vanguard: u32,
        ranger: u32,
        arcanist: u32,
        raider: u32,
        salt: U256,
    ) -> BytesN<32>;
}
