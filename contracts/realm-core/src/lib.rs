#![no_std]

pub mod clients;
pub mod combat;
pub mod types;

use clients::{RealmAssetsClient, RealmGoldClient, RiftOracleClient, ZkVeilClient};
use combat::{hex_distance, simulate_combat};
use soroban_sdk::{
    contract, contractimpl, panic_with_error, symbol_short, vec, xdr::ToXdr, Address, Bytes,
    BytesN, Env, MuxedAddress, Symbol, U256,
};
use types::*;

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_TTL_THRESHOLD: u32 = INSTANCE_EXTEND_AMOUNT - DAY_IN_LEDGERS;
const PERSISTENT_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_TTL_THRESHOLD: u32 = PERSISTENT_EXTEND_AMOUNT - DAY_IN_LEDGERS;
const TEMP_TTL_LEDGERS: u32 = 17_280; // ~24h temporary TTL for active marches/rifts/scouts

const MAX_STRUCTURE_LEVEL: u32 = 5;
const STARTING_UNITS: u32 = 10;

/// Base durations at `speed_bps = 10_000` (1x). Scaled inversely by `speed_bps` (e.g. 60_000 = 6x Blitz).
const BASE_TRAIN_SECS_PER_UNIT: u64 = 60;
const BASE_MARCH_TRAVEL_SECS: u64 = 120;
const BASE_REVEAL_WINDOW_SECS: u64 = 180;
const BASE_SCOUT_WINDOW_SECS: u64 = 180;
const BASE_RIFT_TELEGRAPH_SECS: u64 = 120;
const BASE_RIFT_COLLAPSE_SECS: u64 = 600;
const BASE_CATACLYSM_SECS: u64 = 600;

#[contract]
pub struct RealmCore;

// ################## STORAGE & HELPER FUNCTIONS ##################

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
}

fn read_admin(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::NotInitialized))
}

fn read_deps(env: &Env) -> Dependencies {
    env.storage()
        .instance()
        .get(&DataKey::Dependencies)
        .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::NotInitialized))
}

fn read_realm(env: &Env, realm_id: u32) -> RealmConfig {
    let key = DataKey::RealmConfig(realm_id);
    let cfg: RealmConfig = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::RealmNotFound));
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
    cfg
}

fn write_realm(env: &Env, cfg: &RealmConfig) {
    let key = DataKey::RealmConfig(cfg.realm_id);
    env.storage().persistent().set(&key, cfg);
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
}

fn read_tile(env: &Env, realm_id: u32, q: u32, r: u32) -> TileState {
    let key = DataKey::Tile(realm_id, q, r);
    let tile: TileState = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::TileNotOwned));
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
    tile
}

fn write_tile(env: &Env, tile: &TileState) {
    let key = DataKey::Tile(tile.realm_id, tile.q, tile.r);
    env.storage().persistent().set(&key, tile);
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
}

fn read_or_create_lord(env: &Env, lord: &Address) -> LordProfile {
    let key = DataKey::Lord(lord.clone());
    if let Some(profile) = env.storage().persistent().get::<_, LordProfile>(&key) {
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
        profile
    } else {
        LordProfile {
            lord: lord.clone(),
            essence: 0,
            xp: 0,
            tiles_owned: 0,
            battles_won: 0,
            rifts_claimed: 0,
            warband_id: None,
            oathbreaker: false,
            action_nonce: 0,
        }
    }
}

fn write_lord(env: &Env, profile: &LordProfile) {
    let key = DataKey::Lord(profile.lord.clone());
    env.storage().persistent().set(&key, profile);
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
}

/// Derives a collision-free `u64` entity ID from the actor's own per-lord nonce
/// (ZERO global counter write contention across concurrent agents).
fn next_entity_id(env: &Env, profile: &mut LordProfile, tag: u8) -> u64 {
    profile.action_nonce = profile.action_nonce.saturating_add(1);
    let mut preimage = Bytes::new(env);
    preimage.push_back(tag);
    preimage.append(&profile.lord.clone().to_xdr(env));
    preimage.append(&Bytes::from_array(env, &profile.action_nonce.to_be_bytes()));
    let digest: BytesN<32> = env.crypto().sha256(&preimage).into();
    let arr = digest.to_array();
    let id = u64::from_be_bytes([
        arr[0], arr[1], arr[2], arr[3], arr[4], arr[5], arr[6], arr[7],
    ]);
    if id == 0 {
        1
    } else {
        id
    }
}

fn validate_coords(env: &Env, q: u32, r: u32) {
    if q >= GRID_SIZE || r >= GRID_SIZE {
        panic_with_error!(env, RealmCoreError::InvalidCoords);
    }
}

fn scale_duration(base_secs: u64, speed_bps: u32) -> u64 {
    let scaled = base_secs.saturating_mul(10_000) / (speed_bps as u64);
    if scaled == 0 {
        1
    } else {
        scaled
    }
}

fn derive_biome(env: &Env, seed: &BytesN<32>, q: u32, r: u32) -> u32 {
    let mut buf = Bytes::new(env);
    buf.append(&seed.clone().into());
    buf.append(&Bytes::from_array(env, &q.to_be_bytes()));
    buf.append(&Bytes::from_array(env, &r.to_be_bytes()));
    let h: BytesN<32> = env.crypto().sha256(&buf).into();
    (h.to_array()[0] as u32) % 5
}

fn max_units_for_tile(tile: &TileState) -> u32 {
    20u32
        .saturating_add(tile.keep_level.saturating_mul(10))
        .saturating_add(tile.barracks_level.saturating_mul(15))
}

fn max_march_range(tile: &TileState) -> u32 {
    3u32.saturating_add(tile.watchtower_level)
}

fn settle_training(tile: &mut TileState, now: u64) {
    if tile.training_queued > 0 && now >= tile.training_complete_at {
        let cap = max_units_for_tile(tile);
        tile.available_units = tile
            .available_units
            .saturating_add(tile.training_queued)
            .min(cap);
        tile.training_queued = 0;
        tile.training_complete_at = 0;
    }
}

fn canonical_pair(a: &Address, b: &Address) -> (Address, Address) {
    if a <= b {
        (a.clone(), b.clone())
    } else {
        (b.clone(), a.clone())
    }
}

fn bytes32_to_u256(env: &Env, b: &BytesN<32>) -> U256 {
    U256::from_be_bytes(env, &b.clone().into())
}

fn active_cataclysm_kind(realm: &RealmConfig, now: u64) -> u32 {
    if now <= realm.cataclysm_until {
        realm.active_cataclysm
    } else {
        CATACLYSM_NONE
    }
}

#[contractimpl]
impl RealmCore {
    /// Initializes `realm-core` with its sibling contract addresses:
    /// SEP-41 `realm-gold`, SEP-50 `realm-assets`, CAP-59 `rift-oracle`, and CAP-74/75 `zk-veil`.
    pub fn __constructor(
        env: &Env,
        admin: Address,
        gold_token: Address,
        assets_nft: Address,
        rift_oracle: Address,
        zk_veil: Address,
    ) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(
            &DataKey::Dependencies,
            &Dependencies {
                gold_token,
                assets_nft,
                rift_oracle,
                zk_veil,
            },
        );
        bump_instance(env);
    }

    // ################## REALM & STRONGHOLD LIFECYCLE ##################

    /// Initializes a new persistent hex realm with configurable speed (`speed_bps`, e.g. `60_000` for 6x Blitz).
    pub fn init_realm(
        env: &Env,
        admin: Address,
        realm_id: u32,
        speed_bps: u32,
        seed: BytesN<32>,
    ) -> RealmConfig {
        let stored_admin = read_admin(env);
        if admin != stored_admin {
            panic_with_error!(env, RealmCoreError::NotAuthorized);
        }
        admin.require_auth();

        if speed_bps == 0 {
            panic_with_error!(env, RealmCoreError::InvalidSpeed);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::RealmConfig(realm_id))
        {
            panic_with_error!(env, RealmCoreError::RealmAlreadyExists);
        }

        let cfg = RealmConfig {
            realm_id,
            speed_bps,
            seed: seed.clone(),
            created_at: env.ledger().timestamp(),
            active_cataclysm: CATACLYSM_NONE,
            cataclysm_until: 0,
        };
        write_realm(env, &cfg);
        bump_instance(env);

        RealmInitialized {
            realm_id,
            speed_bps,
            seed,
        }
        .publish(env);
        cfg
    }

    /// Claims an unowned hex tile as a Stronghold:
    /// - Verifies `garrison_commit` Groth16 ZK proof via `zk-veil`
    /// - Bonds SEP-41 RealmGold (`100 GLD`)
    /// - Mints a SEP-50 Land Deed NFT via `realm-assets`
    pub fn claim_stronghold(
        env: &Env,
        lord: Address,
        realm_id: u32,
        q: u32,
        r: u32,
        commitment: BytesN<32>,
        threat_tier: u32,
        zk_proof: Groth16Proof,
    ) -> u32 {
        lord.require_auth();
        validate_coords(env, q, r);

        let realm = read_realm(env, realm_id);
        let tile_key = DataKey::Tile(realm_id, q, r);
        if env.storage().persistent().has(&tile_key) {
            panic_with_error!(env, RealmCoreError::TileAlreadyOwned);
        }

        let deps = read_deps(env);

        // Verify GarrisonCommit Groth16 proof: public signals = [commitment, threatTier, maxTotalUnits]
        let zk = ZkVeilClient::new(env, &deps.zk_veil);
        let pub_inputs = vec![
            env,
            bytes32_to_u256(env, &commitment),
            U256::from_u32(env, threat_tier),
            U256::from_u32(env, STARTING_UNITS),
        ];
        if !zk.verify_proof(&CIRCUIT_GARRISON_COMMIT, &zk_proof, &pub_inputs) {
            panic_with_error!(env, RealmCoreError::InvalidZkProof);
        }

        // Bond SEP-41 RealmGold into realm-core
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        let self_addr = env.current_contract_address();
        gold.transfer(&lord, &MuxedAddress::from(self_addr.clone()), &CLAIM_BOND_GOLD);

        // Mint SEP-50 Land Deed NFT
        let biome = derive_biome(env, &realm.seed, q, r);
        let assets = RealmAssetsClient::new(env, &deps.assets_nft);
        let deed_token_id =
            assets.mint_land_deed(&self_addr, &lord, &realm_id, &q, &r, &biome, &1);

        let now = env.ledger().timestamp();
        let tile = TileState {
            realm_id,
            q,
            r,
            biome,
            owner: lord.clone(),
            deed_token_id,
            keep_level: 1,
            barracks_level: 1,
            watchtower_level: 1,
            vault_level: 1,
            garrison_commitment: commitment,
            threat_tier,
            available_units: STARTING_UNITS,
            training_queued: 0,
            training_complete_at: 0,
            last_harvest_ts: now,
        };
        write_tile(env, &tile);

        let mut profile = read_or_create_lord(env, &lord);
        profile.tiles_owned = profile.tiles_owned.saturating_add(1);
        profile.xp = profile.xp.saturating_add(25);
        write_lord(env, &profile);
        bump_instance(env);

        StrongholdClaimed {
            realm_id,
            lord,
            q,
            r,
            deed_token_id,
            threat_tier,
        }
        .publish(env);

        deed_token_id
    }

    /// Upgrades a tile structure (`0=Keep, 1=Barracks, 2=Watchtower, 3=Vault`).
    /// Keep upgrades update the SEP-50 Land Deed metadata and emit a SEP-50 metadata event.
    pub fn upgrade_structure(
        env: &Env,
        lord: Address,
        realm_id: u32,
        q: u32,
        r: u32,
        structure_kind: u32,
    ) -> u32 {
        lord.require_auth();
        validate_coords(env, q, r);

        let mut tile = read_tile(env, realm_id, q, r);
        if tile.owner != lord {
            panic_with_error!(env, RealmCoreError::NotTileOwner);
        }

        let current_level = match structure_kind {
            STRUCT_KEEP => tile.keep_level,
            STRUCT_BARRACKS => tile.barracks_level,
            STRUCT_WATCHTOWER => tile.watchtower_level,
            STRUCT_VAULT => tile.vault_level,
            _ => panic_with_error!(env, RealmCoreError::InvalidStructureKind),
        };
        if current_level >= MAX_STRUCTURE_LEVEL {
            panic_with_error!(env, RealmCoreError::MaxLevelReached);
        }

        let new_level = current_level + 1;
        let cost = UPGRADE_BASE_GOLD.saturating_mul(new_level as i128);

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(&lord, &MuxedAddress::from(self_addr.clone()), &cost);

        match structure_kind {
            STRUCT_KEEP => {
                tile.keep_level = new_level;
                let assets = RealmAssetsClient::new(env, &deps.assets_nft);
                assets.update_deed_level(&self_addr, &tile.deed_token_id, &new_level);
            }
            STRUCT_BARRACKS => tile.barracks_level = new_level,
            STRUCT_WATCHTOWER => tile.watchtower_level = new_level,
            STRUCT_VAULT => tile.vault_level = new_level,
            _ => {}
        }

        write_tile(env, &tile);
        let mut profile = read_or_create_lord(env, &lord);
        profile.xp = profile.xp.saturating_add(15 * new_level as u64);
        write_lord(env, &profile);
        bump_instance(env);

        StructureUpgraded {
            realm_id,
            lord,
            q,
            r,
            structure_kind,
            new_level,
        }
        .publish(env);

        new_level
    }

    /// Queues unit recruitment on an owned tile using a ledger-timestamp training queue.
    pub fn recruit_units(
        env: &Env,
        lord: Address,
        realm_id: u32,
        q: u32,
        r: u32,
        count: u32,
    ) -> u64 {
        lord.require_auth();
        validate_coords(env, q, r);
        if count == 0 {
            panic_with_error!(env, RealmCoreError::InvalidCount);
        }

        let realm = read_realm(env, realm_id);
        let mut tile = read_tile(env, realm_id, q, r);
        if tile.owner != lord {
            panic_with_error!(env, RealmCoreError::NotTileOwner);
        }

        let now = env.ledger().timestamp();
        settle_training(&mut tile, now);

        let cap = max_units_for_tile(&tile);
        let new_total = tile
            .available_units
            .saturating_add(tile.training_queued)
            .saturating_add(count);
        if new_total > cap {
            panic_with_error!(env, RealmCoreError::UnitCapExceeded);
        }

        let cost = UNIT_RECRUIT_GOLD.saturating_mul(count as i128);
        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(&lord, &MuxedAddress::from(self_addr), &cost);

        // Faster training with higher Barracks level
        let per_unit = scale_duration(
            BASE_TRAIN_SECS_PER_UNIT.saturating_sub((tile.barracks_level as u64).saturating_mul(6)).max(15),
            realm.speed_bps,
        );
        let added_secs = per_unit.saturating_mul(count as u64);
        let base_start = if tile.training_complete_at > now {
            tile.training_complete_at
        } else {
            now
        };
        tile.training_queued = tile.training_queued.saturating_add(count);
        tile.training_complete_at = base_start.saturating_add(added_secs);
        write_tile(env, &tile);
        bump_instance(env);

        UnitsRecruited {
            realm_id,
            lord,
            q,
            r,
            count,
            complete_at: tile.training_complete_at,
        }
        .publish(env);

        tile.training_complete_at
    }

    /// Harvests time-accrued Gold (minted as SEP-41 RealmGold) and Essence minus army upkeep.
    pub fn harvest_tile(
        env: &Env,
        lord: Address,
        realm_id: u32,
        q: u32,
        r: u32,
    ) -> HarvestResult {
        lord.require_auth();
        validate_coords(env, q, r);

        let realm = read_realm(env, realm_id);
        let mut tile = read_tile(env, realm_id, q, r);
        if tile.owner != lord {
            panic_with_error!(env, RealmCoreError::NotTileOwner);
        }

        let now = env.ledger().timestamp();
        settle_training(&mut tile, now);

        let elapsed = now.saturating_sub(tile.last_harvest_ts);
        tile.last_harvest_ts = now;
        write_tile(env, &tile);

        if elapsed == 0 {
            return HarvestResult {
                gold_minted: 0,
                essence_gained: 0,
                upkeep_deducted: 0,
            };
        }

        let cataclysm = active_cataclysm_kind(&realm, now);
        // Gross gold per minute at 1x speed = 10 GLD * (100 + vault_level * 25)%
        let vault_mult_bps = 10_000i128 + (tile.vault_level as i128) * 2_500;
        let gold_cat_bps = if cataclysm == CATACLYSM_GOLD_SURGE {
            15_000i128
        } else {
            10_000i128
        };
        let gross_gold = (elapsed as i128)
            .saturating_mul(10 * ONE_GOLD)
            .saturating_mul(realm.speed_bps as i128)
            .saturating_mul(vault_mult_bps)
            .saturating_mul(gold_cat_bps)
            / (60i128 * 10_000 * 10_000 * 10_000);

        // Upkeep = 0.05 GLD per active unit per minute scaled by speed
        let upkeep = (elapsed as i128)
            .saturating_mul(tile.available_units as i128)
            .saturating_mul(ONE_GOLD / 20)
            .saturating_mul(realm.speed_bps as i128)
            / (60i128 * 10_000);

        let net_gold = if gross_gold > upkeep {
            gross_gold - upkeep
        } else {
            0
        };

        // Essence yield boosted on ArcaneMarsh (biome 3) and during ArcaneStorm
        let biome_ess_mult = if tile.biome == 3 { 150u64 } else { 100u64 };
        let cat_ess_mult = if cataclysm == CATACLYSM_ARCANE_STORM {
            150u64
        } else {
            100u64
        };
        let essence_gained = elapsed
            .saturating_mul(realm.speed_bps as u64)
            .saturating_mul(biome_ess_mult)
            .saturating_mul(cat_ess_mult)
            / (60u64 * 10_000 * 100 * 100);

        if net_gold > 0 {
            let deps = read_deps(env);
            let self_addr = env.current_contract_address();
            let gold = RealmGoldClient::new(env, &deps.gold_token);
            gold.mint(&self_addr, &lord, &net_gold);
        }

        if essence_gained > 0 {
            let mut profile = read_or_create_lord(env, &lord);
            profile.essence = profile.essence.saturating_add(essence_gained);
            write_lord(env, &profile);
        }
        bump_instance(env);

        TileHarvested {
            realm_id,
            lord,
            q,
            r,
            gold_minted: net_gold,
            essence_gained,
        }
        .publish(env);

        HarvestResult {
            gold_minted: net_gold,
            essence_gained,
            upkeep_deducted: upkeep,
        }
    }

    /// Updates a Stronghold's hidden garrison commitment & public threat tier with a Groth16 proof.
    pub fn commit_garrison(
        env: &Env,
        lord: Address,
        realm_id: u32,
        q: u32,
        r: u32,
        commitment: BytesN<32>,
        threat_tier: u32,
        zk_proof: Groth16Proof,
    ) {
        lord.require_auth();
        validate_coords(env, q, r);

        let mut tile = read_tile(env, realm_id, q, r);
        if tile.owner != lord {
            panic_with_error!(env, RealmCoreError::NotTileOwner);
        }

        let now = env.ledger().timestamp();
        settle_training(&mut tile, now);

        let deps = read_deps(env);
        let zk = ZkVeilClient::new(env, &deps.zk_veil);
        let pub_inputs = vec![
            env,
            bytes32_to_u256(env, &commitment),
            U256::from_u32(env, threat_tier),
            U256::from_u32(env, tile.available_units),
        ];
        if !zk.verify_proof(&CIRCUIT_GARRISON_COMMIT, &zk_proof, &pub_inputs) {
            panic_with_error!(env, RealmCoreError::InvalidZkProof);
        }

        tile.garrison_commitment = commitment.clone();
        tile.threat_tier = threat_tier;
        write_tile(env, &tile);
        bump_instance(env);

        GarrisonCommitted {
            realm_id,
            lord,
            q,
            r,
            commitment,
            threat_tier,
        }
        .publish(env);
    }

    // ################## RIFT DUNGEONS & WORLD CATACLYSMS ##################

    /// Spawns a mechanical Tier I–III Rift Dungeon from a verified `drand` round in `rift-oracle`.
    /// Stored in Temporary storage keyed by `(realm_id, drand_round)` for zero contention.
    pub fn spawn_rift(env: &Env, caller: Address, realm_id: u32, drand_round: u64) -> RiftState {
        caller.require_auth();
        let realm = read_realm(env, realm_id);

        let rift_key = DataKey::Rift(realm_id, drand_round);
        if env.storage().temporary().has(&rift_key) {
            panic_with_error!(env, RealmCoreError::RiftAlreadySpawned);
        }

        let deps = read_deps(env);
        let oracle = RiftOracleClient::new(env, &deps.rift_oracle);
        let entropy = oracle.derive_entropy(&drand_round, &symbol_short!("RIFT"), &(realm_id as u64));
        let e = entropy.to_array();

        let q = (e[0] as u32) % GRID_SIZE;
        let r = (e[1] as u32) % GRID_SIZE;
        let tier = 1u32 + ((e[2] as u32) % 3); // Tier 1..=3

        let base_g = tier * 4;
        let guardians = Squad {
            shellbasher: base_g + ((e[3] as u32) % 4),
            peepbow: base_g + ((e[4] as u32) % 4),
            fizzlewiz: base_g + ((e[5] as u32) % 4),
            stabnib: base_g + ((e[6] as u32) % 4),
        };

        let now = env.ledger().timestamp();
        let telegraph_ends_at = now.saturating_add(scale_duration(BASE_RIFT_TELEGRAPH_SECS, realm.speed_bps));
        let collapse_at =
            telegraph_ends_at.saturating_add(scale_duration(BASE_RIFT_COLLAPSE_SECS, realm.speed_bps));

        let cataclysm = active_cataclysm_kind(&realm, now);
        let res_mult = if cataclysm == CATACLYSM_RIFT_RESONANCE { 2u64 } else { 1u64 };
        let essence_pool = (tier as u64) * 250 * res_mult;

        let rift = RiftState {
            realm_id,
            rift_id: drand_round,
            q,
            r,
            tier,
            guardians,
            spawned_at: now,
            telegraph_ends_at,
            collapse_at,
            essence_pool,
            controller: None,
            collapsed: false,
        };

        env.storage().temporary().set(&rift_key, &rift);
        env.storage()
            .temporary()
            .extend_ttl(&rift_key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);

        let tile_rift_key = DataKey::TileRift(realm_id, q, r);
        env.storage().temporary().set(&tile_rift_key, &drand_round);
        env.storage()
            .temporary()
            .extend_ttl(&tile_rift_key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);
        bump_instance(env);

        RiftSpawned {
            realm_id,
            rift_id: drand_round,
            q,
            r,
            tier,
            telegraph_ends_at,
            collapse_at,
        }
        .publish(env);

        rift
    }

    /// Triggers a mechanical realm-wide Cataclysm derived from a verified `drand` round.
    pub fn trigger_cataclysm(
        env: &Env,
        caller: Address,
        realm_id: u32,
        drand_round: u64,
    ) -> CataclysmOutcome {
        caller.require_auth();
        let mut realm = read_realm(env, realm_id);

        let cat_key = DataKey::Cataclysm(realm_id, drand_round);
        if env.storage().temporary().has(&cat_key) {
            panic_with_error!(env, RealmCoreError::CataclysmAlreadyTriggered);
        }

        let deps = read_deps(env);
        let oracle = RiftOracleClient::new(env, &deps.rift_oracle);
        let entropy = oracle.derive_entropy(&drand_round, &symbol_short!("CATA"), &(realm_id as u64));
        let kind = 1u32 + ((entropy.to_array()[0] as u32) % 4); // 1..=4

        let now = env.ledger().timestamp();
        let active_until = now.saturating_add(scale_duration(BASE_CATACLYSM_SECS, realm.speed_bps));

        realm.active_cataclysm = kind;
        realm.cataclysm_until = active_until;
        write_realm(env, &realm);

        env.storage().temporary().set(&cat_key, &kind);
        env.storage()
            .temporary()
            .extend_ttl(&cat_key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);
        bump_instance(env);

        CataclysmTriggered {
            realm_id,
            drand_round,
            kind,
            active_until,
        }
        .publish(env);

        CataclysmOutcome {
            realm_id,
            drand_round,
            kind,
            active_until,
        }
    }

    // ################## ZK SCOUTING ##################

    /// Requests a ZK scout answer (`query_type` in `0..=4`) against an enemy stronghold.
    /// Escrows `SCOUT_FEE_GOLD` paid to the defender upon submitting a valid Groth16 proof.
    pub fn request_scout(
        env: &Env,
        attacker: Address,
        realm_id: u32,
        q: u32,
        r: u32,
        query_type: u32,
        threshold: u32,
    ) -> u64 {
        attacker.require_auth();
        validate_coords(env, q, r);
        if query_type > 4 {
            panic_with_error!(env, RealmCoreError::InvalidQueryType);
        }

        let realm = read_realm(env, realm_id);
        let tile = read_tile(env, realm_id, q, r);

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(&attacker, &MuxedAddress::from(self_addr), &SCOUT_FEE_GOLD);

        let mut profile = read_or_create_lord(env, &attacker);
        let req_id = next_entity_id(env, &mut profile, b'S');
        write_lord(env, &profile);

        let now = env.ledger().timestamp();
        let deadline = now.saturating_add(scale_duration(BASE_SCOUT_WINDOW_SECS, realm.speed_bps));
        let req = ScoutRequest {
            req_id,
            realm_id,
            q,
            r,
            attacker: attacker.clone(),
            defender: tile.owner.clone(),
            commitment: tile.garrison_commitment,
            query_type,
            threshold,
            fee_escrow: SCOUT_FEE_GOLD,
            deadline,
            answered: false,
            meets_threshold: false,
        };

        let key = DataKey::ScoutReq(req_id);
        env.storage().temporary().set(&key, &req);
        env.storage()
            .temporary()
            .extend_ttl(&key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);
        bump_instance(env);

        ScoutRequested {
            req_id,
            attacker,
            defender: tile.owner,
            query_type,
            threshold,
        }
        .publish(env);

        req_id
    }

    /// Responds to a scout request with a Groth16 `ScoutResponse` proof (`circuit_id = 1`)
    /// proving whether the committed garrison meets the queried threshold without leaking exact counts.
    pub fn respond_scout(
        env: &Env,
        defender: Address,
        req_id: u64,
        meets_threshold: bool,
        zk_proof: Groth16Proof,
    ) {
        defender.require_auth();
        let key = DataKey::ScoutReq(req_id);
        let mut req: ScoutRequest = env
            .storage()
            .temporary()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::ScoutReqNotFound));

        if req.defender != defender {
            panic_with_error!(env, RealmCoreError::NotAuthorized);
        }
        if req.answered {
            panic_with_error!(env, RealmCoreError::ScoutAlreadyAnswered);
        }
        if env.ledger().timestamp() > req.deadline {
            panic_with_error!(env, RealmCoreError::ScoutExpired);
        }

        let deps = read_deps(env);
        let zk = ZkVeilClient::new(env, &deps.zk_veil);
        // Public signals in scout_response.circom: [meetsThreshold, commitment, queryType, threshold]
        let pub_inputs = vec![
            env,
            U256::from_u32(env, if meets_threshold { 1 } else { 0 }),
            bytes32_to_u256(env, &req.commitment),
            U256::from_u32(env, req.query_type),
            U256::from_u32(env, req.threshold),
        ];
        if !zk.verify_proof(&CIRCUIT_SCOUT_RESPONSE, &zk_proof, &pub_inputs) {
            panic_with_error!(env, RealmCoreError::InvalidZkProof);
        }

        req.answered = true;
        req.meets_threshold = meets_threshold;
        env.storage().temporary().set(&key, &req);
        env.storage()
            .temporary()
            .extend_ttl(&key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);

        // Release escrowed scout fee to defender
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(
            &self_addr,
            &MuxedAddress::from(defender.clone()),
            &req.fee_escrow,
        );
        bump_instance(env);

        ScoutResponded {
            req_id,
            defender,
            meets_threshold,
        }
        .publish(env);
    }

    // ################## STEALTH MARCH & COMBAT ##################

    /// Launches a ZK-hidden stealth march from an owned stronghold (`circuit_id = 2`).
    /// Destination coordinates and squad composition remain hidden until `arrive_and_reveal_march`.
    pub fn launch_stealth_march(
        env: &Env,
        attacker: Address,
        realm_id: u32,
        from_q: u32,
        from_r: u32,
        march_commitment: BytesN<32>,
        squad_size: u32,
        zk_proof: Groth16Proof,
    ) -> u64 {
        attacker.require_auth();
        validate_coords(env, from_q, from_r);
        if squad_size == 0 {
            panic_with_error!(env, RealmCoreError::InvalidCount);
        }

        let realm = read_realm(env, realm_id);
        let mut origin = read_tile(env, realm_id, from_q, from_r);
        if origin.owner != attacker {
            panic_with_error!(env, RealmCoreError::NotTileOwner);
        }

        let now = env.ledger().timestamp();
        settle_training(&mut origin, now);
        if squad_size > origin.available_units {
            panic_with_error!(env, RealmCoreError::InsufficientUnits);
        }

        let range = max_march_range(&origin);
        let deps = read_deps(env);
        let zk = ZkVeilClient::new(env, &deps.zk_veil);
        // Public signals in stealth_march.circom:
        // [marchCommitment, squadSize, originQ, originR, maxRange, maxSquadUnits]
        let pub_inputs = vec![
            env,
            bytes32_to_u256(env, &march_commitment),
            U256::from_u32(env, squad_size),
            U256::from_u32(env, from_q),
            U256::from_u32(env, from_r),
            U256::from_u32(env, range),
            U256::from_u32(env, origin.available_units),
        ];
        if !zk.verify_proof(&CIRCUIT_STEALTH_MARCH, &zk_proof, &pub_inputs) {
            panic_with_error!(env, RealmCoreError::InvalidZkProof);
        }

        origin.available_units = origin.available_units.saturating_sub(squad_size);
        write_tile(env, &origin);

        let mut profile = read_or_create_lord(env, &attacker);
        let march_id = next_entity_id(env, &mut profile, b'M');
        write_lord(env, &profile);

        let arrival_at = now.saturating_add(scale_duration(BASE_MARCH_TRAVEL_SECS, realm.speed_bps));
        let march = MarchState {
            march_id,
            realm_id,
            attacker: attacker.clone(),
            from_q,
            from_r,
            march_commitment,
            squad_size,
            max_range: range,
            departed_at: now,
            arrival_at,
            status: MARCH_IN_TRANSIT,
            target_q: 0,
            target_r: 0,
            revealed_squad: Squad::zero(),
            reveal_deadline: 0,
        };

        let key = DataKey::March(march_id);
        env.storage().temporary().set(&key, &march);
        env.storage()
            .temporary()
            .extend_ttl(&key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);
        bump_instance(env);

        StealthMarchLaunched {
            march_id,
            attacker,
            realm_id,
            from_q,
            from_r,
            squad_size,
            arrival_at,
        }
        .publish(env);

        march_id
    }

    /// Reveals a stealth march's destination and squad upon arrival, verifying its CAP-75 Poseidon(7)
    /// commitment via `zk-veil`. Attacking an active Treaty ally immediately slashes the attacker's
    /// staked SEP-41 bond and flags them as an Oathbreaker.
    pub fn arrive_and_reveal_march(
        env: &Env,
        attacker: Address,
        march_id: u64,
        target_q: u32,
        target_r: u32,
        squad: Squad,
        salt: U256,
    ) {
        attacker.require_auth();
        validate_coords(env, target_q, target_r);

        let key = DataKey::March(march_id);
        let mut march: MarchState = env
            .storage()
            .temporary()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::MarchNotFound));

        if march.attacker != attacker {
            panic_with_error!(env, RealmCoreError::NotAuthorized);
        }
        if march.status != MARCH_IN_TRANSIT {
            panic_with_error!(env, RealmCoreError::InvalidMarchState);
        }
        let now = env.ledger().timestamp();
        if now < march.arrival_at {
            panic_with_error!(env, RealmCoreError::MarchNotArrived);
        }
        if squad.total() != march.squad_size {
            panic_with_error!(env, RealmCoreError::InvalidCommitmentPreimage);
        }
        if hex_distance(march.from_q, march.from_r, target_q, target_r) > march.max_range {
            panic_with_error!(env, RealmCoreError::MarchOutOfRange);
        }

        let deps = read_deps(env);
        let zk = ZkVeilClient::new(env, &deps.zk_veil);
        let expected_hash = zk.commit_march(
            &target_q,
            &target_r,
            &squad.shellbasher,
            &squad.peepbow,
            &squad.fizzlewiz,
            &squad.stabnib,
            &salt,
        );
        if expected_hash != march.march_commitment {
            panic_with_error!(env, RealmCoreError::InvalidCommitmentPreimage);
        }

        // Check if target is owned by an active Treaty ally -> slash bond & mark Oathbreaker!
        if let Some(target_tile) = env
            .storage()
            .persistent()
            .get::<_, TileState>(&DataKey::Tile(march.realm_id, target_q, target_r))
        {
            if target_tile.owner != attacker {
                let (p_a, p_b) = canonical_pair(&attacker, &target_tile.owner);
                let treaty_key = DataKey::Treaty(p_a, p_b);
                if let Some(mut treaty) = env.storage().persistent().get::<_, TreatyState>(&treaty_key)
                {
                    if treaty.active && now < treaty.expires_at {
                        treaty.active = false;
                        treaty.broken_by = Some(attacker.clone());
                        env.storage().persistent().set(&treaty_key, &treaty);
                        env.storage().persistent().extend_ttl(
                            &treaty_key,
                            PERSISTENT_TTL_THRESHOLD,
                            PERSISTENT_EXTEND_AMOUNT,
                        );

                        // Victim receives both their own bond back AND the breaker's slashed bond!
                        let payout = treaty.bond_amount.saturating_mul(2);
                        let self_addr = env.current_contract_address();
                        let gold = RealmGoldClient::new(env, &deps.gold_token);
                        gold.transfer(
                            &self_addr,
                            &MuxedAddress::from(target_tile.owner.clone()),
                            &payout,
                        );

                        let mut atk_profile = read_or_create_lord(env, &attacker);
                        atk_profile.oathbreaker = true;
                        write_lord(env, &atk_profile);

                        OathBroken {
                            breaker: attacker.clone(),
                            victim: target_tile.owner,
                            slashed_bond: treaty.bond_amount,
                        }
                        .publish(env);
                    }
                }
            }
        }

        let realm = read_realm(env, march.realm_id);
        let reveal_deadline =
            now.saturating_add(scale_duration(BASE_REVEAL_WINDOW_SECS, realm.speed_bps));

        march.status = MARCH_REVEALED;
        march.target_q = target_q;
        march.target_r = target_r;
        march.revealed_squad = squad;
        march.reveal_deadline = reveal_deadline;

        env.storage().temporary().set(&key, &march);
        env.storage()
            .temporary()
            .extend_ttl(&key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);
        bump_instance(env);

        MarchRevealed {
            march_id,
            attacker,
            target_q,
            target_r,
            reveal_deadline,
        }
        .publish(env);
    }

    /// Resolves combat for a revealed march against either an active Rift Dungeon or a Player Stronghold.
    /// - Uses 4-class RPS + traps + fort + biome + `drand` crit variance.
    /// - Enforces defender Poseidon(6) garrison reveal OR applies the Routed penalty after `reveal_deadline`.
    /// - Transfers the SEP-50 Land Deed NFT on Stronghold conquest, or claims Rift control on Rift victory.
    pub fn resolve_battle(
        env: &Env,
        caller: Address,
        march_id: u64,
        defender_squad: Squad,
        defender_trap: u32,
        defender_salt: U256,
        drand_round: u64,
    ) -> BattleOutcome {
        caller.require_auth();
        if defender_trap > TRAP_DECOY_BANNER {
            panic_with_error!(env, RealmCoreError::InvalidTrapKind);
        }

        let march_key = DataKey::March(march_id);
        let mut march: MarchState = env
            .storage()
            .temporary()
            .get(&march_key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::MarchNotFound));

        if march.status != MARCH_REVEALED {
            panic_with_error!(env, RealmCoreError::InvalidMarchState);
        }

        let realm = read_realm(env, march.realm_id);
        let deps = read_deps(env);
        let now = env.ledger().timestamp();
        let cataclysm = active_cataclysm_kind(&realm, now);

        let oracle = RiftOracleClient::new(env, &deps.rift_oracle);
        let entropy = oracle.derive_entropy(&drand_round, &symbol_short!("BTL"), &march_id);
        let entropy_arr = entropy.to_array();

        // Check if an active, open, uncollapsed Rift Dungeon sits at (target_q, target_r)
        let tile_rift_key = DataKey::TileRift(march.realm_id, march.target_q, march.target_r);
        let active_rift: Option<RiftState> = env
            .storage()
            .temporary()
            .get::<_, u64>(&tile_rift_key)
            .and_then(|rift_id| {
                env.storage()
                    .temporary()
                    .get::<_, RiftState>(&DataKey::Rift(march.realm_id, rift_id))
            })
            .filter(|r| !r.collapsed && now >= r.telegraph_ends_at && now <= r.collapse_at);

        let outcome = if let Some(mut rift) = active_rift {
            // Rift Dungeon assault against mechanical Guardian Roster
            let sim = simulate_combat(
                &march.revealed_squad,
                &rift.guardians,
                TRAP_NONE,
                rift.tier,
                3, // ArcaneMarsh affinity
                cataclysm,
                false,
                &entropy_arr,
            );

            if sim.attacker_won {
                rift.controller = Some(march.attacker.clone());
                let rkey = DataKey::Rift(rift.realm_id, rift.rift_id);
                env.storage().temporary().set(&rkey, &rift);
                env.storage()
                    .temporary()
                    .extend_ttl(&rkey, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);

                let mut atk_profile = read_or_create_lord(env, &march.attacker);
                atk_profile.battles_won = atk_profile.battles_won.saturating_add(1);
                atk_profile.essence = atk_profile.essence.saturating_add(50 * rift.tier as u64);
                atk_profile.xp = atk_profile.xp.saturating_add(75 * rift.tier as u64);
                write_lord(env, &atk_profile);
            }

            BattleOutcome {
                march_id,
                attacker_won: sim.attacker_won,
                is_rift_battle: true,
                defender_routed: false,
                attacker_score: sim.attacker_score,
                defender_score: sim.defender_score,
                attacker_crit: sim.attacker_crit,
                defender_crit: sim.defender_crit,
                deed_transferred: false,
            }
        } else {
            // Player Stronghold Siege
            let mut tile = read_tile(env, march.realm_id, march.target_q, march.target_r);
            let defender = tile.owner.clone();

            let zk = ZkVeilClient::new(env, &deps.zk_veil);
            let computed_def_commit = zk.commit_garrison(
                &defender_squad.shellbasher,
                &defender_squad.peepbow,
                &defender_squad.fizzlewiz,
                &defender_squad.stabnib,
                &defender_trap,
                &defender_salt,
            );

            let valid_reveal = computed_def_commit == tile.garrison_commitment;
            let defender_routed = if valid_reveal {
                false
            } else if now > march.reveal_deadline {
                // Defender timed out without revealing -> Routed penalty!
                true
            } else {
                panic_with_error!(env, RealmCoreError::InvalidCommitmentPreimage);
            };

            let effective_def_squad = if defender_routed {
                // Routed defender fights with reduced militia strength
                Squad {
                    shellbasher: tile.available_units / 4,
                    peepbow: tile.available_units / 4,
                    fizzlewiz: 0,
                    stabnib: 0,
                }
            } else {
                defender_squad
            };

            let sim = simulate_combat(
                &march.revealed_squad,
                &effective_def_squad,
                defender_trap,
                tile.keep_level,
                tile.biome,
                cataclysm,
                defender_routed,
                &entropy_arr,
            );

            let mut deed_transferred = false;
            if sim.attacker_won {
                // Conquest: transfer SEP-50 Land Deed NFT and Stronghold ownership!
                let self_addr = env.current_contract_address();
                let assets = RealmAssetsClient::new(env, &deps.assets_nft);
                assets.game_transfer_deed(
                    &self_addr,
                    &defender,
                    &march.attacker,
                    &tile.deed_token_id,
                );
                deed_transferred = true;

                tile.owner = march.attacker.clone();
                tile.garrison_commitment = BytesN::from_array(env, &[0u8; 32]);
                tile.threat_tier = 0;
                tile.available_units = (march.squad_size / 2).max(1);
                tile.training_queued = 0;
                tile.training_complete_at = 0;
                tile.last_harvest_ts = now;
                write_tile(env, &tile);

                let mut atk_profile = read_or_create_lord(env, &march.attacker);
                atk_profile.tiles_owned = atk_profile.tiles_owned.saturating_add(1);
                atk_profile.battles_won = atk_profile.battles_won.saturating_add(1);
                atk_profile.xp = atk_profile.xp.saturating_add(100);
                atk_profile.essence = atk_profile.essence.saturating_add(40);
                write_lord(env, &atk_profile);

                let mut def_profile = read_or_create_lord(env, &defender);
                def_profile.tiles_owned = def_profile.tiles_owned.saturating_sub(1);
                write_lord(env, &def_profile);
            } else {
                // Defender holds the stronghold
                let mut def_profile = read_or_create_lord(env, &defender);
                def_profile.battles_won = def_profile.battles_won.saturating_add(1);
                def_profile.xp = def_profile.xp.saturating_add(60);
                def_profile.essence = def_profile.essence.saturating_add(25);
                write_lord(env, &def_profile);
            }

            BattleOutcome {
                march_id,
                attacker_won: sim.attacker_won,
                is_rift_battle: false,
                defender_routed,
                attacker_score: sim.attacker_score,
                defender_score: sim.defender_score,
                attacker_crit: sim.attacker_crit,
                defender_crit: sim.defender_crit,
                deed_transferred,
            }
        };

        march.status = MARCH_RESOLVED;
        env.storage().temporary().set(&march_key, &march);
        env.storage()
            .temporary()
            .extend_ttl(&march_key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);
        bump_instance(env);

        BattleResolved {
            march_id,
            attacker: march.attacker,
            attacker_won: outcome.attacker_won,
            is_rift_battle: outcome.is_rift_battle,
            defender_routed: outcome.defender_routed,
            deed_transferred: outcome.deed_transferred,
        }
        .publish(env);

        outcome
    }

    /// Claims the collapse of a controlled Rift Dungeon once `now >= rift.collapse_at`.
    /// Awards the final Essence burst, mints bonus RealmGold, and mints a SEP-50 Relic NFT!
    pub fn claim_rift_collapse(
        env: &Env,
        caller: Address,
        realm_id: u32,
        rift_id: u64,
        drand_round: u64,
    ) -> RelicAward {
        caller.require_auth();
        let rift_key = DataKey::Rift(realm_id, rift_id);
        let mut rift: RiftState = env
            .storage()
            .temporary()
            .get(&rift_key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::RiftNotFound));

        if rift.collapsed {
            panic_with_error!(env, RealmCoreError::RiftAlreadyCollapsed);
        }
        if rift.controller != Some(caller.clone()) {
            panic_with_error!(env, RealmCoreError::NotRiftController);
        }
        if env.ledger().timestamp() < rift.collapse_at {
            panic_with_error!(env, RealmCoreError::RiftNotReady);
        }

        let deps = read_deps(env);
        let oracle = RiftOracleClient::new(env, &deps.rift_oracle);
        let entropy = oracle.derive_entropy(&drand_round, &symbol_short!("RELIC"), &rift_id);
        let e = entropy.to_array();

        let relic_kind = (e[0] as u32) % 4; // 0..=3
        // Rarity 1..=4 weighted by Rift Tier
        let rarity = (rift.tier + ((e[1] as u32) % 2)).min(4);
        let power_bonus = rarity * 10 + ((e[2] as u32) % 10);

        // Collision-free Relic token ID (high bit set so it never collides with Land Deed IDs)
        let relic_token_id =
            0x8000_0000u32 | ((realm_id & 0xFF) << 23) | ((rift_id as u32) & 0x007F_FFFF);

        let self_addr = env.current_contract_address();
        let assets = RealmAssetsClient::new(env, &deps.assets_nft);
        assets.mint_relic(
            &self_addr,
            &caller,
            &relic_token_id,
            &relic_kind,
            &power_bonus,
            &rarity,
        );

        let gold_bonus = (rift.tier as i128) * 150 * ONE_GOLD;
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.mint(&self_addr, &caller, &gold_bonus);

        let essence_burst = rift.essence_pool;
        let mut profile = read_or_create_lord(env, &caller);
        profile.essence = profile.essence.saturating_add(essence_burst);
        profile.rifts_claimed = profile.rifts_claimed.saturating_add(1);
        profile.xp = profile.xp.saturating_add(200 * rift.tier as u64);
        write_lord(env, &profile);

        rift.collapsed = true;
        env.storage().temporary().set(&rift_key, &rift);
        env.storage()
            .temporary()
            .extend_ttl(&rift_key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);
        bump_instance(env);

        RiftCollapsed {
            realm_id,
            rift_id,
            claimant: caller,
            relic_token_id,
            rarity,
        }
        .publish(env);

        RelicAward {
            token_id: relic_token_id,
            relic_kind,
            power_bonus,
            rarity,
            essence_burst,
            gold_bonus,
        }
    }

    // ################## COORDINATION PRIMITIVES ##################

    /// Creates a Warband alliance led by `leader` (zero-contention per-entity storage).
    pub fn create_warband(env: &Env, leader: Address, name: Symbol) -> u64 {
        leader.require_auth();
        let mut profile = read_or_create_lord(env, &leader);
        let warband_id = next_entity_id(env, &mut profile, b'W');
        profile.warband_id = Some(warband_id);
        write_lord(env, &profile);

        let wb = WarbandState {
            warband_id,
            name: name.clone(),
            leader: leader.clone(),
            member_count: 1,
            created_at: env.ledger().timestamp(),
        };
        let key = DataKey::Warband(warband_id);
        env.storage().persistent().set(&key, &wb);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
        bump_instance(env);

        WarbandCreated {
            warband_id,
            leader,
            name,
        }
        .publish(env);

        warband_id
    }

    /// Joins an existing Warband.
    pub fn join_warband(env: &Env, member: Address, warband_id: u64) {
        member.require_auth();
        let key = DataKey::Warband(warband_id);
        let mut wb: WarbandState = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::WarbandNotFound));

        wb.member_count = wb.member_count.saturating_add(1);
        env.storage().persistent().set(&key, &wb);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);

        let mut profile = read_or_create_lord(env, &member);
        profile.warband_id = Some(warband_id);
        write_lord(env, &profile);
        bump_instance(env);

        WarbandJoined { warband_id, member }.publish(env);
    }

    /// Signs a mutual non-aggression Treaty backed by staked SEP-41 RealmGold bonds from both lords.
    /// Attacking a Treaty partner slashes the attacker's bond to the victim and flags Oathbreaker.
    pub fn sign_treaty(
        env: &Env,
        party_a: Address,
        party_b: Address,
        bond_amount: i128,
        duration_secs: u64,
    ) {
        if party_a == party_b {
            panic_with_error!(env, RealmCoreError::SelfTreatyNotAllowed);
        }
        if bond_amount <= 0 || duration_secs == 0 {
            panic_with_error!(env, RealmCoreError::InvalidAmount);
        }
        party_a.require_auth();
        party_b.require_auth();

        let (p_a, p_b) = canonical_pair(&party_a, &party_b);
        let key = DataKey::Treaty(p_a.clone(), p_b.clone());
        let now = env.ledger().timestamp();
        if let Some(existing) = env.storage().persistent().get::<_, TreatyState>(&key) {
            if existing.active && now < existing.expires_at {
                panic_with_error!(env, RealmCoreError::TreatyAlreadyExists);
            }
        }

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(&p_a, &MuxedAddress::from(self_addr.clone()), &bond_amount);
        gold.transfer(&p_b, &MuxedAddress::from(self_addr), &bond_amount);

        let expires_at = now.saturating_add(duration_secs);
        let treaty = TreatyState {
            party_a: p_a.clone(),
            party_b: p_b.clone(),
            bond_amount,
            signed_at: now,
            expires_at,
            active: true,
            broken_by: None,
        };
        env.storage().persistent().set(&key, &treaty);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
        bump_instance(env);

        TreatySigned {
            party_a: p_a,
            party_b: p_b,
            bond_amount,
            expires_at,
        }
        .publish(env);
    }

    /// Settles an expired intact Treaty and refunds staked bonds to both parties.
    pub fn expire_treaty(env: &Env, caller: Address, party_a: Address, party_b: Address) {
        caller.require_auth();
        let (p_a, p_b) = canonical_pair(&party_a, &party_b);
        let key = DataKey::Treaty(p_a.clone(), p_b.clone());
        let mut treaty: TreatyState = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::TreatyNotFound));

        if !treaty.active || env.ledger().timestamp() < treaty.expires_at {
            panic_with_error!(env, RealmCoreError::TreatyNotExpired);
        }

        treaty.active = false;
        env.storage().persistent().set(&key, &treaty);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(&self_addr, &MuxedAddress::from(p_a), &treaty.bond_amount);
        gold.transfer(&self_addr, &MuxedAddress::from(p_b), &treaty.bond_amount);
        bump_instance(env);
    }

    /// Posts an escrowed SEP-41 Gold bounty for conquering `(realm_id, target_q, target_r)` from `target_lord`.
    pub fn post_bounty(
        env: &Env,
        poster: Address,
        realm_id: u32,
        target_q: u32,
        target_r: u32,
        target_lord: Address,
        reward_amount: i128,
        duration_secs: u64,
    ) -> u64 {
        poster.require_auth();
        validate_coords(env, target_q, target_r);
        if reward_amount <= 0 || duration_secs == 0 {
            panic_with_error!(env, RealmCoreError::InvalidAmount);
        }

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(&poster, &MuxedAddress::from(self_addr), &reward_amount);

        let mut profile = read_or_create_lord(env, &poster);
        let bounty_id = next_entity_id(env, &mut profile, b'B');
        write_lord(env, &profile);

        let bounty = BountyState {
            bounty_id,
            poster: poster.clone(),
            realm_id,
            target_q,
            target_r,
            target_lord: target_lord.clone(),
            reward_amount,
            expires_at: env.ledger().timestamp().saturating_add(duration_secs),
            claimed: false,
            claimant: None,
        };
        let key = DataKey::Bounty(bounty_id);
        env.storage().persistent().set(&key, &bounty);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
        bump_instance(env);

        BountyPosted {
            bounty_id,
            poster,
            target_lord,
            reward_amount,
        }
        .publish(env);

        bounty_id
    }

    /// Claims a posted bounty after conquering the target Stronghold from `target_lord`.
    pub fn claim_bounty(env: &Env, claimant: Address, bounty_id: u64) {
        claimant.require_auth();
        let key = DataKey::Bounty(bounty_id);
        let mut bounty: BountyState = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::BountyNotFound));

        if bounty.claimed {
            panic_with_error!(env, RealmCoreError::BountyAlreadyClaimed);
        }
        if env.ledger().timestamp() > bounty.expires_at || claimant == bounty.target_lord {
            panic_with_error!(env, RealmCoreError::BountyNotEligible);
        }

        let tile = read_tile(env, bounty.realm_id, bounty.target_q, bounty.target_r);
        if tile.owner != claimant {
            panic_with_error!(env, RealmCoreError::BountyNotEligible);
        }

        bounty.claimed = true;
        bounty.claimant = Some(claimant.clone());
        env.storage().persistent().set(&key, &bounty);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(
            &self_addr,
            &MuxedAddress::from(claimant.clone()),
            &bounty.reward_amount,
        );
        bump_instance(env);

        BountyClaimed {
            bounty_id,
            claimant,
            reward_amount: bounty.reward_amount,
        }
        .publish(env);
    }

    // ################## READ-ONLY VIEWS ##################

    pub fn get_realm(env: &Env, realm_id: u32) -> RealmConfig {
        read_realm(env, realm_id)
    }

    pub fn get_tile(env: &Env, realm_id: u32, q: u32, r: u32) -> Option<TileState> {
        env.storage().persistent().get(&DataKey::Tile(realm_id, q, r))
    }

    pub fn get_lord(env: &Env, lord: Address) -> LordProfile {
        read_or_create_lord(env, &lord)
    }

    pub fn get_rift(env: &Env, realm_id: u32, rift_id: u64) -> Option<RiftState> {
        env.storage()
            .temporary()
            .get(&DataKey::Rift(realm_id, rift_id))
    }

    pub fn get_march(env: &Env, march_id: u64) -> Option<MarchState> {
        env.storage().temporary().get(&DataKey::March(march_id))
    }

    pub fn get_scout_req(env: &Env, req_id: u64) -> Option<ScoutRequest> {
        env.storage().temporary().get(&DataKey::ScoutReq(req_id))
    }

    pub fn get_warband(env: &Env, warband_id: u64) -> Option<WarbandState> {
        env.storage().persistent().get(&DataKey::Warband(warband_id))
    }

    pub fn get_treaty(env: &Env, party_a: Address, party_b: Address) -> Option<TreatyState> {
        let (p_a, p_b) = canonical_pair(&party_a, &party_b);
        env.storage().persistent().get(&DataKey::Treaty(p_a, p_b))
    }

    pub fn get_bounty(env: &Env, bounty_id: u64) -> Option<BountyState> {
        env.storage().persistent().get(&DataKey::Bounty(bounty_id))
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use realm_assets::{AssetMetadata, LandDeedMeta, RealmAssets, RealmAssetsClient};
    use realm_gold::{RealmGold, RealmGoldClient};
    use rift_oracle::{bls12_381_g2_generator, RiftOracle, RiftOracleClient};
    use soroban_sdk::{
        bytesn,
        crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
        testutils::{Address as _, Ledger},
        Env, String, Vec,
    };
    use zk_veil::{Groth16Vk as ZkVk, ZkVeil, ZkVeilClient};

    fn bn254_g1_gen(env: &Env) -> Bn254G1Affine {
        Bn254G1Affine::from_bytes(bytesn!(
            env,
            0x00000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002
        ))
    }

    fn bn254_g2_gen(env: &Env) -> Bn254G2Affine {
        Bn254G2Affine::from_bytes(bytesn!(
            env,
            0x198e9393920d483a7260bfb731fb5d25f1aa493335a9e71297e485b7aef312c21800deef121f1e76426a00665e5c4479674322d4f75edadd46debd5cd992f6ed090689d0585ff075ec9e99ad690c3395bc4b313370b38ef355acdadcd122975b12c85ea5db8c6deb4aab71808dcb408fe3d1e7690c43d37b4ce6cc0166fa7daa
        ))
    }

    /// Generates a real BN254 Groth16 VK + valid proof matching our circuit public input arity.
    fn make_real_vk_and_proof(env: &Env, n_inputs: u32) -> (ZkVk, Vec<Bn254Fr>) {
        let bn = env.crypto().bn254();
        let g1 = bn254_g1_gen(env);
        let g2 = bn254_g2_gen(env);

        let alpha_s = Bn254Fr::from_u256(U256::from_u32(env, 7));
        let mut ic = Vec::new(env);
        let mut coeffs = Vec::new(env);

        for k in 0..=n_inputs {
            let c = Bn254Fr::from_u256(U256::from_u32(env, 11 + k));
            ic.push_back(bn.g1_mul(&g1, &c).to_bytes());
            coeffs.push_back(c);
        }

        let vk = ZkVk {
            alpha_g1: bn.g1_mul(&g1, &alpha_s).to_bytes(),
            beta_g2: g2.to_bytes(),
            gamma_g2: g2.to_bytes(),
            delta_g2: g2.to_bytes(),
            ic,
        };
        (vk, coeffs)
    }

    fn prove_for_inputs(env: &Env, coeffs: &Vec<Bn254Fr>, inputs: &Vec<U256>) -> Groth16Proof {
        let bn = env.crypto().bn254();
        let g1 = bn254_g1_gen(env);
        let g2 = bn254_g2_gen(env);

        let alpha_s = Bn254Fr::from_u256(U256::from_u32(env, 7));
        let mut v_s = coeffs.get(0).unwrap();
        for i in 0..inputs.len() {
            let x = Bn254Fr::from_u256(inputs.get(i).unwrap());
            let term = bn.fr_mul(&x, &coeffs.get(i + 1).unwrap());
            v_s = bn.fr_add(&v_s, &term);
        }
        let a_s = Bn254Fr::from_u256(U256::from_u32(env, 555));
        let c_s = bn.fr_sub(&bn.fr_sub(&a_s, &alpha_s), &v_s);
        Groth16Proof {
            a: bn.g1_mul(&g1, &a_s).to_bytes(),
            b: g2.to_bytes(),
            c: bn.g1_mul(&g1, &c_s).to_bytes(),
        }
    }

    struct WorldFixture<'a> {
        admin: Address,
        gold: RealmGoldClient<'a>,
        assets: RealmAssetsClient<'a>,
        oracle: RiftOracleClient<'a>,
        zk: ZkVeilClient<'a>,
        core: RealmCoreClient<'a>,
        c_garrison: Vec<Bn254Fr>,
        c_scout: Vec<Bn254Fr>,
        c_march: Vec<Bn254Fr>,
    }

    fn setup_world(env: &Env) -> WorldFixture<'_> {
        env.mock_all_auths();
        env.ledger().with_mut(|l| {
            l.timestamp = 1_700_000_000;
            l.sequence_number = 100;
        });

        let admin = Address::generate(env);
        let gold_id = env.register(RealmGold, (&admin,));
        let assets_id = env.register(
            RealmAssets,
            (&admin, String::from_str(env, "https://hexanddagger.game/meta/")),
        );
        let g2 = bls12_381_g2_generator(env);
        let oracle_id = env.register(RiftOracle, (&admin, g2.to_bytes(), Bytes::new(env)));
        let zk_id = env.register(ZkVeil, (&admin,));
        let core_id = env.register(
            RealmCore,
            (&admin, &gold_id, &assets_id, &oracle_id, &zk_id),
        );

        let gold = RealmGoldClient::new(env, &gold_id);
        let assets = RealmAssetsClient::new(env, &assets_id);
        let oracle = RiftOracleClient::new(env, &oracle_id);
        let zk = ZkVeilClient::new(env, &zk_id);
        let core = RealmCoreClient::new(env, &core_id);

        gold.set_minter(&core_id, &true);
        assets.set_minter(&core_id, &true);

        // Register REAL BN254 Groth16 Verification Keys for all 3 circuits (dev_mode stays FALSE!)
        let (vk0, c_garrison) = make_real_vk_and_proof(env, 3);
        let (vk1, c_scout) = make_real_vk_and_proof(env, 4);
        let (vk2, c_march) = make_real_vk_and_proof(env, 6);
        zk.set_vk(&CIRCUIT_GARRISON_COMMIT, &vk0);
        zk.set_vk(&CIRCUIT_SCOUT_RESPONSE, &vk1);
        zk.set_vk(&CIRCUIT_STEALTH_MARCH, &vk2);

        // Initialize Blitz realm 1 (6x speed = 60_000 bps)
        let seed = BytesN::from_array(env, &[0x42u8; 32]);
        core.init_realm(&admin, &1, &60_000, &seed);

        WorldFixture {
            admin,
            gold,
            assets,
            oracle,
            zk,
            core,
            c_garrison,
            c_scout,
            c_march,
        }
    }

    #[test]
    fn test_full_end_to_end_conquest_zk_scouting_treaty_bounty() {
        let env = Env::default();
        let w = setup_world(&env);

        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let sponsor = Address::generate(&env);

        // Fund players with RealmGold
        w.gold.mint(&w.admin, &alice, &(10_000 * ONE_GOLD));
        w.gold.mint(&w.admin, &bob, &(10_000 * ONE_GOLD));
        w.gold.mint(&w.admin, &sponsor, &(1_000 * ONE_GOLD));

        // 1. Alice claims (2, 2) with real Poseidon(6) commitment + real BN254 Groth16 proof
        let alice_salt = U256::from_u128(&env, 111_222_333);
        let alice_commit = w.zk.commit_garrison(&4, &3, &2, &1, &0, &alice_salt);
        let alice_proof = prove_for_inputs(
            &env,
            &w.c_garrison,
            &vec![
                &env,
                bytes32_to_u256(&env, &alice_commit),
                U256::from_u32(&env, 1),
                U256::from_u32(&env, STARTING_UNITS),
            ],
        );
        let alice_deed = w
            .core
            .claim_stronghold(&alice, &1, &2, &2, &alice_commit, &1, &alice_proof);
        assert_eq!(w.assets.owner_of(&alice_deed), alice);

        // 2. Bob claims adjacent (3, 2) with SpikePits trap (1) and decoy/weak garrison (2 units)
        let bob_salt = U256::from_u128(&env, 999_888_777);
        let bob_commit = w.zk.commit_garrison(&1, &0, &1, &0, &1, &bob_salt);
        let bob_proof = prove_for_inputs(
            &env,
            &w.c_garrison,
            &vec![
                &env,
                bytes32_to_u256(&env, &bob_commit),
                U256::from_u32(&env, 1),
                U256::from_u32(&env, STARTING_UNITS),
            ],
        );
        let bob_deed = w
            .core
            .claim_stronghold(&bob, &1, &3, &2, &bob_commit, &1, &bob_proof);
        assert_eq!(w.assets.owner_of(&bob_deed), bob);

        // 3. Upgrade Alice's Keep -> verifies SEP-50 Land Deed metadata updates!
        let new_keep = w.core.upgrade_structure(&alice, &1, &2, &2, &STRUCT_KEEP);
        assert_eq!(new_keep, 2);
        match w.assets.get_asset_metadata(&alice_deed) {
            AssetMetadata::LandDeed(LandDeedMeta { keep_level, .. }) => assert_eq!(keep_level, 2),
            _ => panic!("expected LandDeed metadata"),
        }

        // 4. Recruit units + advance time + harvest tile
        let complete_at = w.core.recruit_units(&alice, &1, &2, &2, &15);
        env.ledger().with_mut(|l| l.timestamp = complete_at + 120);
        let harvest = w.core.harvest_tile(&alice, &1, &2, &2);
        assert!(harvest.gold_minted > 0);
        assert!(harvest.essence_gained > 0);
        assert_eq!(w.core.get_tile(&1, &2, &2).unwrap().available_units, 25);

        // 5. ZK Scouting: Alice scouts Bob's trap status (query_type=4, threshold=1)
        let req_id = w.core.request_scout(&alice, &1, &3, &2, &4, &1);
        let scout_proof = prove_for_inputs(
            &env,
            &w.c_scout,
            &vec![
                &env,
                U256::from_u32(&env, 1), // meetsThreshold = true (trap=1)
                bytes32_to_u256(&env, &bob_commit),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 1),
            ],
        );
        let bob_bal_before = w.gold.balance(&bob);
        w.core.respond_scout(&bob, &req_id, &true, &scout_proof);
        assert_eq!(w.gold.balance(&bob), bob_bal_before + SCOUT_FEE_GOLD);
        assert!(w.core.get_scout_req(&req_id).unwrap().meets_threshold);

        // 6. Coordination: Warband + Treaty (which Alice will break!) + Bounty on Bob's tile
        let wb_id = w.core.create_warband(&alice, &symbol_short!("IRON"));
        w.core.join_warband(&sponsor, &wb_id);
        assert_eq!(w.core.get_warband(&wb_id).unwrap().member_count, 2);

        let treaty_bond = 200 * ONE_GOLD;
        w.core.sign_treaty(&alice, &bob, &treaty_bond, &3600);
        assert!(w.core.get_treaty(&alice, &bob).unwrap().active);

        let bounty_reward = 300 * ONE_GOLD;
        let bounty_id = w
            .core
            .post_bounty(&sponsor, &1, &3, &2, &bob, &bounty_reward, &3600);

        // 7. Alice launches Stealth March (20 units) with real Poseidon(7) + Groth16 proof
        let march_squad = Squad {
            shellbasher: 5,
            peepbow: 5,
            fizzlewiz: 5,
            stabnib: 5,
        };
        let march_salt = U256::from_u128(&env, 777_666_555);
        let march_commit = w.zk.commit_march(
            &3,
            &2,
            &march_squad.shellbasher,
            &march_squad.peepbow,
            &march_squad.fizzlewiz,
            &march_squad.stabnib,
            &march_salt,
        );
        let march_proof = prove_for_inputs(
            &env,
            &w.c_march,
            &vec![
                &env,
                bytes32_to_u256(&env, &march_commit),
                U256::from_u32(&env, 20),
                U256::from_u32(&env, 2),
                U256::from_u32(&env, 2),
                U256::from_u32(&env, 4),  // maxRange = 3 + watchtower(1)
                U256::from_u32(&env, 25), // available_units
            ],
        );
        let march_id = w
            .core
            .launch_stealth_march(&alice, &1, &2, &2, &march_commit, &20, &march_proof);

        // Advance to arrival & reveal -> breaks Treaty, slashes Alice's bond to Bob, flags Oathbreaker!
        let arrival = w.core.get_march(&march_id).unwrap().arrival_at;
        env.ledger().with_mut(|l| l.timestamp = arrival);
        let bob_before_slash = w.gold.balance(&bob);
        w.core
            .arrive_and_reveal_march(&alice, &march_id, &3, &2, &march_squad, &march_salt);

        assert!(w.core.get_lord(&alice).oathbreaker);
        assert!(!w.core.get_treaty(&alice, &bob).unwrap().active);
        assert_eq!(w.gold.balance(&bob), bob_before_slash + treaty_bond * 2);

        // 8. Submit drand pulse & resolve battle -> Alice (20 units) crushes Bob (2 units), claims Land Deed!
        w.oracle
            .submit_dev_pulse(&10, &BytesN::from_array(&env, &[0x55u8; 32]));
        let bob_squad = Squad {
            shellbasher: 1,
            peepbow: 0,
            fizzlewiz: 1,
            stabnib: 0,
        };
        let outcome = w
            .core
            .resolve_battle(&bob, &march_id, &bob_squad, &1, &bob_salt, &10);
        assert!(outcome.attacker_won);
        assert!(outcome.deed_transferred);
        assert!(!outcome.defender_routed);
        assert_eq!(w.assets.owner_of(&bob_deed), alice);
        assert_eq!(w.core.get_tile(&1, &3, &2).unwrap().owner, alice);

        // 9. Alice claims the escrowed Bounty!
        let alice_before_bounty = w.gold.balance(&alice);
        w.core.claim_bounty(&alice, &bounty_id);
        assert_eq!(w.gold.balance(&alice), alice_before_bounty + bounty_reward);
        assert!(w.core.get_bounty(&bounty_id).unwrap().claimed);
    }

    #[test]
    fn test_rift_spawn_assault_collapse_relic_and_cataclysm() {
        let env = Env::default();
        let w = setup_world(&env);

        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(20_000 * ONE_GOLD));

        // Submit drand rounds
        w.oracle
            .submit_dev_pulse(&100, &BytesN::from_array(&env, &[0x12u8; 32]));
        w.oracle
            .submit_dev_pulse(&101, &BytesN::from_array(&env, &[0x34u8; 32]));
        w.oracle
            .submit_dev_pulse(&102, &BytesN::from_array(&env, &[0x56u8; 32]));

        // Trigger Cataclysm
        let cat = w.core.trigger_cataclysm(&alice, &1, &100);
        assert!(cat.kind >= 1 && cat.kind <= 4);

        // Prepare Alice's army first on a stronghold adjacent to where round 101 will spawn
        let rift_ent = w.oracle.derive_entropy(&101, &symbol_short!("RIFT"), &1).to_array();
        let expected_q = (rift_ent[0] as u32) % GRID_SIZE;
        let expected_r = (rift_ent[1] as u32) % GRID_SIZE;
        let origin_q = if expected_q > 0 { expected_q - 1 } else { expected_q + 1 };
        let origin_r = expected_r;

        let salt = U256::from_u128(&env, 42);
        let commit = w.zk.commit_garrison(&5, &2, &2, &1, &0, &salt);
        let proof = prove_for_inputs(
            &env,
            &w.c_garrison,
            &vec![
                &env,
                bytes32_to_u256(&env, &commit),
                U256::from_u32(&env, 1),
                U256::from_u32(&env, STARTING_UNITS),
            ],
        );
        w.core
            .claim_stronghold(&alice, &1, &origin_q, &origin_r, &commit, &1, &proof);

        // Upgrade Barracks to Lv5 & Keep to Lv3 (unit cap = 125) and recruit an 85-unit Rift-clearing army
        for _ in 0..4 {
            w.core
                .upgrade_structure(&alice, &1, &origin_q, &origin_r, &STRUCT_BARRACKS);
        }
        for _ in 0..2 {
            w.core
                .upgrade_structure(&alice, &1, &origin_q, &origin_r, &STRUCT_KEEP);
        }
        let done = w
            .core
            .recruit_units(&alice, &1, &origin_q, &origin_r, &75);
        env.ledger().with_mut(|l| l.timestamp = done + 1);
        w.core.harvest_tile(&alice, &1, &origin_q, &origin_r);

        // Spawn Rift Dungeon from drand round 101
        let rift = w.core.spawn_rift(&alice, &1, &101);
        assert_eq!(rift.rift_id, 101);
        assert_eq!(rift.q, expected_q);
        assert_eq!(rift.r, expected_r);
        assert!(rift.tier >= 1 && rift.tier <= 3);

        // Launch stealth march immediately during telegraph window; arrives right as Rift opens!
        let raid_squad = Squad {
            shellbasher: 20,
            peepbow: 20,
            fizzlewiz: 20,
            stabnib: 20,
        };
        let msalt = U256::from_u128(&env, 888);
        let mcommit = w.zk.commit_march(
            &rift.q,
            &rift.r,
            &raid_squad.shellbasher,
            &raid_squad.peepbow,
            &raid_squad.fizzlewiz,
            &raid_squad.stabnib,
            &msalt,
        );
        let mproof = prove_for_inputs(
            &env,
            &w.c_march,
            &vec![
                &env,
                bytes32_to_u256(&env, &mcommit),
                U256::from_u32(&env, 80),
                U256::from_u32(&env, origin_q),
                U256::from_u32(&env, origin_r),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 85),
            ],
        );
        let march_id = w.core.launch_stealth_march(
            &alice,
            &1,
            &origin_q,
            &origin_r,
            &mcommit,
            &80,
            &mproof,
        );

        let arrival = w.core.get_march(&march_id).unwrap().arrival_at;
        env.ledger().with_mut(|l| {
            l.timestamp = arrival.max(rift.telegraph_ends_at + 1);
        });
        assert!(env.ledger().timestamp() < rift.collapse_at);
        w.core.arrive_and_reveal_march(
            &alice,
            &march_id,
            &rift.q,
            &rift.r,
            &raid_squad,
            &msalt,
        );

        let btl = w.core.resolve_battle(
            &alice,
            &march_id,
            &Squad::zero(),
            &0,
            &U256::from_u32(&env, 0),
            &102,
        );
        assert!(btl.is_rift_battle);
        assert!(btl.attacker_won);
        assert_eq!(
            w.core.get_rift(&1, &101).unwrap().controller,
            Some(alice.clone())
        );

        // Advance past Rift collapse & claim SEP-50 Relic NFT + Essence + Gold!
        env.ledger().with_mut(|l| l.timestamp = rift.collapse_at + 1);
        let award = w.core.claim_rift_collapse(&alice, &1, &101, &102);
        assert_eq!(w.assets.owner_of(&award.token_id), alice);
        assert!(award.rarity >= 1 && award.rarity <= 4);
        assert_eq!(award.essence_burst, rift.essence_pool);
        assert!(w.core.get_rift(&1, &101).unwrap().collapsed);
    }

    #[test]
    fn test_defender_reveal_timeout_routed_penalty() {
        let env = Env::default();
        let w = setup_world(&env);

        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(5_000 * ONE_GOLD));
        w.gold.mint(&w.admin, &bob, &(5_000 * ONE_GOLD));

        // Claim adjacent strongholds
        let c_a = w.zk.commit_garrison(&5, &5, &0, &0, &0, &U256::from_u32(&env, 1));
        let p_a = prove_for_inputs(
            &env,
            &w.c_garrison,
            &vec![
                &env,
                bytes32_to_u256(&env, &c_a),
                U256::from_u32(&env, 1),
                U256::from_u32(&env, STARTING_UNITS),
            ],
        );
        w.core.claim_stronghold(&alice, &1, &0, &0, &c_a, &1, &p_a);

        let c_b = w.zk.commit_garrison(&5, &5, &0, &0, &0, &U256::from_u32(&env, 2));
        let p_b = prove_for_inputs(
            &env,
            &w.c_garrison,
            &vec![
                &env,
                bytes32_to_u256(&env, &c_b),
                U256::from_u32(&env, 1),
                U256::from_u32(&env, STARTING_UNITS),
            ],
        );
        let bob_deed = w.core.claim_stronghold(&bob, &1, &1, &0, &c_b, &1, &p_b);

        // Alice attacks Bob with 10 units
        let atk_squad = Squad {
            shellbasher: 4,
            peepbow: 3,
            fizzlewiz: 2,
            stabnib: 1,
        };
        let msalt = U256::from_u32(&env, 77);
        let mc = w.zk.commit_march(&1, &0, &4, &3, &2, &1, &msalt);
        let mp = prove_for_inputs(
            &env,
            &w.c_march,
            &vec![
                &env,
                bytes32_to_u256(&env, &mc),
                U256::from_u32(&env, 10),
                U256::from_u32(&env, 0),
                U256::from_u32(&env, 0),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 10),
            ],
        );
        let mid = w
            .core
            .launch_stealth_march(&alice, &1, &0, &0, &mc, &10, &mp);

        let arr = w.core.get_march(&mid).unwrap().arrival_at;
        env.ledger().with_mut(|l| l.timestamp = arr);
        w.core
            .arrive_and_reveal_march(&alice, &mid, &1, &0, &atk_squad, &msalt);

        // Bob goes AFK past reveal_deadline -> Alice resolves with Routed penalty!
        let deadline = w.core.get_march(&mid).unwrap().reveal_deadline;
        env.ledger().with_mut(|l| l.timestamp = deadline + 5);
        w.oracle
            .submit_dev_pulse(&55, &BytesN::from_array(&env, &[0x44u8; 32]));

        let res = w.core.resolve_battle(
            &alice,
            &mid,
            &Squad::zero(),
            &0,
            &U256::from_u32(&env, 0),
            &55,
        );
        assert!(res.defender_routed);
        assert!(res.attacker_won);
        assert!(res.deed_transferred);
        assert_eq!(w.assets.owner_of(&bob_deed), alice);
    }

    #[test]
    fn test_4class_rps_and_treaty_expiry_refund() {
        let env = Env::default();
        let w = setup_world(&env);

        // Pure Fizzlewiz (20) counters pure Shellbasher (20) on neutral ground
        let neutral_entropy = [10u8, 100u8, 10u8, 100u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let wiz = Squad { shellbasher: 0, peepbow: 0, fizzlewiz: 20, stabnib: 0 };
        let shl = Squad { shellbasher: 20, peepbow: 0, fizzlewiz: 0, stabnib: 0 };
        let sim = simulate_combat(&wiz, &shl, TRAP_NONE, 0, 0, CATACLYSM_NONE, false, &neutral_entropy);
        assert!(sim.attacker_won);
        assert!(sim.attacker_score > sim.defender_score);

        // Intact Treaty refunds both parties on expiry
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(500 * ONE_GOLD));
        w.gold.mint(&w.admin, &bob, &(500 * ONE_GOLD));

        let bond = 100 * ONE_GOLD;
        w.core.sign_treaty(&alice, &bob, &bond, &600);
        assert_eq!(w.gold.balance(&alice), 400 * ONE_GOLD);
        assert_eq!(w.gold.balance(&bob), 400 * ONE_GOLD);

        env.ledger().with_mut(|l| l.timestamp += 601);
        w.core.expire_treaty(&alice, &alice, &bob);
        assert_eq!(w.gold.balance(&alice), 500 * ONE_GOLD);
        assert_eq!(w.gold.balance(&bob), 500 * ONE_GOLD);
        assert!(!w.core.get_treaty(&alice, &bob).unwrap().active);
    }

    #[test]
    fn test_grid_size_16x16_corner_valid() {
        assert_eq!(GRID_SIZE, 16);
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(500 * ONE_GOLD));

        let salt = U256::from_u128(&env, 777);
        let commit = w.zk.commit_garrison(&4, &3, &2, &1, &0, &salt);
        let proof = prove_for_inputs(
            &env,
            &w.c_garrison,
            &vec![
                &env,
                bytes32_to_u256(&env, &commit),
                U256::from_u32(&env, 1),
                U256::from_u32(&env, STARTING_UNITS),
            ],
        );
        w.core
            .claim_stronghold(&alice, &1, &15, &15, &commit, &1, &proof);
        assert_eq!(w.core.get_tile(&1, &15, &15).unwrap().owner, alice);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #5)")]
    fn test_grid_size_16x16_rejects_coord_16() {
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(500 * ONE_GOLD));

        let salt = U256::from_u128(&env, 778);
        let commit = w.zk.commit_garrison(&4, &3, &2, &1, &0, &salt);
        let proof = prove_for_inputs(
            &env,
            &w.c_garrison,
            &vec![
                &env,
                bytes32_to_u256(&env, &commit),
                U256::from_u32(&env, 1),
                U256::from_u32(&env, STARTING_UNITS),
            ],
        );
        w.core
            .claim_stronghold(&alice, &1, &16, &0, &commit, &1, &proof);
    }
}
