#![no_std]

pub mod clients;
pub mod combat;
pub mod types;

use clients::{RealmAssetsClient, RealmGoldClient, RiftOracleClient, ZkVeilClient};
use combat::resolve_combat;
#[cfg(test)]
use combat::simulate_combat;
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

fn validate_coords(env: &Env, grid_size: u32, q: u32, r: u32) {
    if q >= grid_size || r >= grid_size {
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
        .min(MAX_MARCH_RANGE)
}

fn rift_essence_cap(tier: u32) -> u64 {
    match tier {
        1 => RIFT_ESSENCE_CAP_T1,
        2 => RIFT_ESSENCE_CAP_T2,
        _ => RIFT_ESSENCE_CAP_T3,
    }
}

/// Checks if `profile` satisfies a Crown Victory condition and freezes the season if so.
fn check_crown_victory(env: &Env, realm: &mut RealmConfig, profile: &LordProfile) {
    if realm.crown_winner.is_some() {
        return;
    }
    let by_essence = profile.essence >= CROWN_ESSENCE_TARGET;
    let by_deeds =
        profile.tiles_owned >= CROWN_DEEDS_TARGET && profile.essence >= CROWN_DEEDS_ESSENCE_TARGET;
    if by_essence || by_deeds {
        realm.crown_winner = Some(profile.lord.clone());
        write_realm(env, realm);
        CrownClaimed {
            realm_id: realm.realm_id,
            winner: profile.lord.clone(),
            essence: profile.essence,
            tiles_owned: profile.tiles_owned,
        }
        .publish(env);
    }
}

/// Proportionally scales `squad` down to `limit` using largest-remainder allocation
/// so the returned squad sums to `limit` without dropping traps or routing the defender.
fn scale_squad_to_limit(squad: &Squad, limit: u32) -> Squad {
    let total = squad.total();
    if total <= limit || total == 0 {
        return squad.clone();
    }
    if limit == 0 {
        return Squad::zero();
    }
    let total64 = total as u64;
    let raw = [
        (squad.shellbasher as u64) * (limit as u64),
        (squad.peepbow as u64) * (limit as u64),
        (squad.fizzlewiz as u64) * (limit as u64),
        (squad.stabnib as u64) * (limit as u64),
    ];
    let mut out = [
        (raw[0] / total64) as u32,
        (raw[1] / total64) as u32,
        (raw[2] / total64) as u32,
        (raw[3] / total64) as u32,
    ];
    let mut rems = [
        (raw[0] % total64, 0usize),
        (raw[1] % total64, 1usize),
        (raw[2] % total64, 2usize),
        (raw[3] % total64, 3usize),
    ];
    let assigned = out[0] + out[1] + out[2] + out[3];
    let mut leftover = limit.saturating_sub(assigned);
    for i in 0..4 {
        for j in (i + 1)..4 {
            if rems[j].0 > rems[i].0 {
                rems.swap(i, j);
            }
        }
    }
    let mut idx = 0usize;
    while leftover > 0 && idx < 4 {
        out[rems[idx].1] = out[rems[idx].1].saturating_add(1);
        leftover -= 1;
        idx += 1;
    }
    Squad {
        shellbasher: out[0],
        peepbow: out[1],
        fizzlewiz: out[2],
        stabnib: out[3],
    }
}

/// Computes exact odd-r offset → axial hex distance (`(|dq| + |dr| + |dq + dr|) / 2`),
/// matching the visual Hex Atlas layout and `@hex-and-dagger/game-core`.
fn hex_distance(q1: u32, r1: u32, q2: u32, r2: u32) -> u32 {
    let ax1 = (q1 as i32) - ((r1 / 2) as i32);
    let ax2 = (q2 as i32) - ((r2 / 2) as i32);
    let dq = ax1 - ax2;
    let dr = (r1 as i32) - (r2 as i32);
    ((dq.abs() + dr.abs() + (dq + dr).abs()) / 2) as u32
}

/// Returns true if `attacker` belongs to a Warband and an allied Warband member
/// owns a tile within `hex_distance <= 1` of `(target_q, target_r)`.
fn has_warband_rally(
    env: &Env,
    realm_id: u32,
    grid_size: u32,
    attacker: &Address,
    target_q: u32,
    target_r: u32,
) -> bool {
    let atk_profile = read_or_create_lord(env, attacker);
    let Some(wb_id) = atk_profile.warband_id else {
        return false;
    };
    for dr in -1i32..=1i32 {
        for dq in -1i32..=1i32 {
            let nq = (target_q as i32) + dq;
            let nr = (target_r as i32) + dr;
            if nq < 0 || nr < 0 || nq >= (grid_size as i32) || nr >= (grid_size as i32) {
                continue;
            }
            let nqu = nq as u32;
            let nru = nr as u32;
            if hex_distance(target_q, target_r, nqu, nru) > 1 {
                continue;
            }
            if let Some(adj_tile) = env
                .storage()
                .persistent()
                .get::<_, TileState>(&DataKey::Tile(realm_id, nqu, nru))
            {
                if adj_tile.owner != *attacker {
                    let adj_profile = read_or_create_lord(env, &adj_tile.owner);
                    if adj_profile.warband_id == Some(wb_id) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn record_treaty_partner(env: &Env, lord: &Address, partner: &Address, now: u64) {
    let key = DataKey::TreatyPartners(lord.clone());
    let existing: soroban_sdk::Vec<Address> = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| soroban_sdk::Vec::new(env));
    let mut active_partners: soroban_sdk::Vec<Address> = soroban_sdk::Vec::new(env);
    let mut found = false;
    for p in existing.iter() {
        if p == *partner {
            found = true;
            active_partners.push_back(p);
            continue;
        }
        let (p_a, p_b) = canonical_pair(lord, &p);
        if let Some(treaty) = env
            .storage()
            .persistent()
            .get::<_, TreatyState>(&DataKey::Treaty(p_a, p_b))
        {
            if treaty.active && !treaty.pending && now < treaty.expires_at {
                active_partners.push_back(p);
            }
        }
    }
    if !found {
        if active_partners.len() >= MAX_ACTIVE_TREATIES {
            panic_with_error!(env, RealmCoreError::TooManyTreaties);
        }
        active_partners.push_back(partner.clone());
    }
    env.storage().persistent().set(&key, &active_partners);
    env.storage().persistent().extend_ttl(
        &key,
        PERSISTENT_TTL_THRESHOLD,
        PERSISTENT_EXTEND_AMOUNT,
    );
}

fn has_active_treaty(env: &Env, lord: &Address, now: u64) -> bool {
    let key = DataKey::TreatyPartners(lord.clone());
    let Some(partners) = env
        .storage()
        .persistent()
        .get::<_, soroban_sdk::Vec<Address>>(&key)
    else {
        return false;
    };
    for partner in partners.iter() {
        let (p_a, p_b) = canonical_pair(lord, &partner);
        if let Some(treaty) = env
            .storage()
            .persistent()
            .get::<_, TreatyState>(&DataKey::Treaty(p_a, p_b))
        {
            if treaty.active && !treaty.pending && now < treaty.expires_at {
                return true;
            }
        }
    }
    false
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

    /// Initializes a new persistent hex realm with default grid size (`DEFAULT_GRID_SIZE = 16`)
    /// and configurable speed (`speed_bps`, e.g. `60_000` for 6x Blitz).
    pub fn init_realm(
        env: &Env,
        admin: Address,
        realm_id: u32,
        speed_bps: u32,
        seed: BytesN<32>,
    ) -> RealmConfig {
        Self::init_realm_with_size(env, admin, realm_id, speed_bps, seed, DEFAULT_GRID_SIZE)
    }

    /// Initializes a new persistent hex realm with an explicit `grid_size` (`1..=MAX_GRID_SIZE`).
    pub fn init_realm_with_size(
        env: &Env,
        admin: Address,
        realm_id: u32,
        speed_bps: u32,
        seed: BytesN<32>,
        grid_size: u32,
    ) -> RealmConfig {
        let stored_admin = read_admin(env);
        if admin != stored_admin {
            panic_with_error!(env, RealmCoreError::NotAuthorized);
        }
        admin.require_auth();

        if speed_bps == 0 {
            panic_with_error!(env, RealmCoreError::InvalidSpeed);
        }
        if grid_size == 0 || grid_size > MAX_GRID_SIZE {
            panic_with_error!(env, RealmCoreError::InvalidGridSize);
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
            grid_size,
            speed_bps,
            seed: seed.clone(),
            created_at: env.ledger().timestamp(),
            active_cataclysm: CATACLYSM_NONE,
            cataclysm_until: 0,
            crown_winner: None,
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
        let realm = read_realm(env, realm_id);
        validate_coords(env, realm.grid_size, q, r);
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
        let realm = read_realm(env, realm_id);
        validate_coords(env, realm.grid_size, q, r);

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
        if count == 0 {
            panic_with_error!(env, RealmCoreError::InvalidCount);
        }

        let realm = read_realm(env, realm_id);
        validate_coords(env, realm.grid_size, q, r);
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
        let mut realm = read_realm(env, realm_id);
        validate_coords(env, realm.grid_size, q, r);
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

        let mut profile = read_or_create_lord(env, &lord);
        let cataclysm = active_cataclysm_kind(&realm, now);
        // Gross gold per minute at 1x speed = 10 GLD * (100 + vault_level * 25)%
        let vault_mult_bps = 10_000i128 + (tile.vault_level as i128) * 2_500;
        let gold_cat_bps = if cataclysm == CATACLYSM_GOLD_SURGE {
            15_000i128
        } else {
            10_000i128
        };
        // +10% Trade Gold bonus when caller has an active (non-pending) Treaty
        let treaty_bps = if has_active_treaty(env, &lord, now) {
            11_000i128
        } else {
            10_000i128
        };
        let gross_gold = (elapsed as i128)
            .saturating_mul(10 * ONE_GOLD)
            .saturating_mul(realm.speed_bps as i128)
            .saturating_mul(vault_mult_bps)
            .saturating_mul(gold_cat_bps)
            .saturating_mul(treaty_bps)
            / (60i128 * 10_000 * 10_000 * 10_000 * 10_000);

        // Steeper empire upkeep past 4 tiles: per-tile share of (n*2 + max(0, n-4)^2 * 4) GLD/min
        // plus unit upkeep (0.05 GLD per active unit per minute), scaled by speed_bps
        let tiles_owned = profile.tiles_owned.max(1) as i128;
        let extra_tiles = if tiles_owned > 4 { tiles_owned - 4 } else { 0 };
        let tile_upkeep_per_min = tiles_owned
            .saturating_mul(2)
            .saturating_add(extra_tiles.saturating_mul(extra_tiles).saturating_mul(4))
            .saturating_mul(ONE_GOLD)
            / tiles_owned;
        let unit_upkeep_per_min = (tile.available_units as i128).saturating_mul(ONE_GOLD / 20);
        let upkeep = (elapsed as i128)
            .saturating_mul(tile_upkeep_per_min.saturating_add(unit_upkeep_per_min))
            .saturating_mul(realm.speed_bps as i128)
            / (60i128 * 10_000);

        let net_gold = if gross_gold > upkeep {
            gross_gold - upkeep
        } else {
            0
        };

        // Additive Keep + Vault passive Empire Essence per minute:
        // 1 base + (3 Keep Lv.2 / 5 Keep Lv.3+) + (3 Vault Lv.2 / 5 Vault Lv.3+)
        // Frozen (0) once realm.crown_winner is set.
        let essence_gained = if realm.crown_winner.is_some() {
            0u64
        } else {
            let keep_ess = if tile.keep_level >= 3 {
                5u64
            } else if tile.keep_level == 2 {
                3u64
            } else {
                0u64
            };
            let vault_ess = if tile.vault_level >= 3 {
                5u64
            } else if tile.vault_level == 2 {
                3u64
            } else {
                0u64
            };
            let base_ess_per_min = 1u64.saturating_add(keep_ess).saturating_add(vault_ess);
            let biome_ess_mult = if tile.biome == 3 { 150u64 } else { 100u64 };
            let cat_ess_mult = if cataclysm == CATACLYSM_ARCANE_STORM {
                150u64
            } else {
                100u64
            };
            elapsed
                .saturating_mul(base_ess_per_min)
                .saturating_mul(realm.speed_bps as u64)
                .saturating_mul(biome_ess_mult)
                .saturating_mul(cat_ess_mult)
                / (60u64 * 10_000 * 100 * 100)
        };

        if net_gold > 0 {
            let deps = read_deps(env);
            let self_addr = env.current_contract_address();
            let gold = RealmGoldClient::new(env, &deps.gold_token);
            gold.mint(&self_addr, &lord, &net_gold);
        }

        if essence_gained > 0 {
            profile.essence = profile.essence.saturating_add(essence_gained);
            write_lord(env, &profile);
            check_crown_victory(env, &mut realm, &profile);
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
        let realm = read_realm(env, realm_id);
        validate_coords(env, realm.grid_size, q, r);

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

        let last_rift_key = DataKey::LastRiftRound(realm_id);
        let prev_last_rift_round: u64 = env.storage().persistent().get(&last_rift_key).unwrap_or(0);
        if drand_round <= prev_last_rift_round {
            panic_with_error!(env, RealmCoreError::StaleDrandRound);
        }

        let rift_key = DataKey::Rift(realm_id, drand_round);
        if env.storage().temporary().has(&rift_key) {
            panic_with_error!(env, RealmCoreError::RiftAlreadySpawned);
        }

        let deps = read_deps(env);
        let oracle = RiftOracleClient::new(env, &deps.rift_oracle);
        let entropy = oracle.derive_entropy(&drand_round, &symbol_short!("RIFT"), &(realm_id as u64));
        let e = entropy.to_array();

        let q = (e[0] as u32) % realm.grid_size;
        let r = (e[1] as u32) % realm.grid_size;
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
            claimed_at: 0,
            delved: false,
            relic_empowered: false,
        };

        env.storage().temporary().set(&rift_key, &rift);
        env.storage()
            .temporary()
            .extend_ttl(&rift_key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);

        env.storage().persistent().set(&last_rift_key, &drand_round);
        env.storage().persistent().extend_ttl(
            &last_rift_key,
            PERSISTENT_TTL_THRESHOLD,
            PERSISTENT_EXTEND_AMOUNT,
        );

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

        let last_cat_key = DataKey::LastCataclysmRound(realm_id);
        let prev_last_cat_round: u64 = env.storage().persistent().get(&last_cat_key).unwrap_or(0);
        if drand_round <= prev_last_cat_round {
            panic_with_error!(env, RealmCoreError::StaleDrandRound);
        }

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

        env.storage().persistent().set(&last_cat_key, &drand_round);
        env.storage().persistent().extend_ttl(
            &last_cat_key,
            PERSISTENT_TTL_THRESHOLD,
            PERSISTENT_EXTEND_AMOUNT,
        );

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
        if query_type > 4 {
            panic_with_error!(env, RealmCoreError::InvalidQueryType);
        }

        let realm = read_realm(env, realm_id);
        validate_coords(env, realm.grid_size, q, r);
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

        // Grant attacker ZK Scout Intel Advantage tied to the verified garrison commitment
        let intel_key = DataKey::ScoutIntel(req.attacker.clone(), req.realm_id, req.q, req.r);
        env.storage().temporary().set(&intel_key, &req.commitment);
        env.storage()
            .temporary()
            .extend_ttl(&intel_key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);

        // Release defender's share of scout fee (5 GLD out of 8 GLD escrowed; remainder stays as sink)
        let defender_payout = req.fee_escrow.min(SCOUT_DEFENDER_REWARD_GOLD);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(
            &self_addr,
            &MuxedAddress::from(defender.clone()),
            &defender_payout,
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
        if squad_size == 0 {
            panic_with_error!(env, RealmCoreError::InvalidCount);
        }

        let realm = read_realm(env, realm_id);
        validate_coords(env, realm.grid_size, from_q, from_r);
        let mut origin = read_tile(env, realm_id, from_q, from_r);
        if origin.owner != attacker {
            panic_with_error!(env, RealmCoreError::NotTileOwner);
        }

        let now = env.ledger().timestamp();
        settle_training(&mut origin, now);
        if squad_size > origin.available_units {
            panic_with_error!(env, RealmCoreError::InsufficientUnits);
        }

        let used_key = DataKey::UsedMarchCommitment(march_commitment.clone());
        if env.storage().temporary().has(&used_key) {
            panic_with_error!(env, RealmCoreError::CommitmentAlreadyUsed);
        }

        let range = max_march_range(&origin);
        if range < 1 || range > MAX_MARCH_RANGE {
            panic_with_error!(env, RealmCoreError::MarchOutOfRange);
        }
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

        // Prevent replay of this march commitment across subsequent marches
        env.storage().temporary().set(&used_key, &true);
        env.storage()
            .temporary()
            .extend_ttl(&used_key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);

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

        let key = DataKey::March(march_id);
        let mut march: MarchState = env
            .storage()
            .temporary()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::MarchNotFound));
        let march_realm = read_realm(env, march.realm_id);
        validate_coords(env, march_realm.grid_size, target_q, target_r);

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
        let dist = hex_distance(march.from_q, march.from_r, target_q, target_r);
        if dist > march.max_range || dist > MAX_MARCH_RANGE {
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

        // Check if target is owned by an active (non-pending) Treaty ally -> slash bond & mark Oathbreaker!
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
                    if treaty.active && !treaty.pending && now < treaty.expires_at {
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

        let mut realm = read_realm(env, march.realm_id);
        let deps = read_deps(env);
        let now = env.ledger().timestamp();
        let cataclysm = active_cataclysm_kind(&realm, now);
        let warband_rally = has_warband_rally(
            env,
            march.realm_id,
            realm.grid_size,
            &march.attacker,
            march.target_q,
            march.target_r,
        );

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
            // Rift Dungeon assault against mechanical Guardian Roster (Warband Rally applies on all tiers >= 1)
            let sim = resolve_combat(
                &march.revealed_squad,
                &rift.guardians,
                TRAP_NONE,
                rift.tier,
                3, // ArcaneMarsh affinity
                cataclysm,
                false,
                false,
                warband_rally,
                &entropy_arr,
            );

            if sim.attacker_won {
                rift.controller = Some(march.attacker.clone());
                rift.claimed_at = now;
                let rkey = DataKey::Rift(rift.realm_id, rift.rift_id);
                env.storage().temporary().set(&rkey, &rift);
                env.storage()
                    .temporary()
                    .extend_ttl(&rkey, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);

                let mut atk_profile = read_or_create_lord(env, &march.attacker);
                atk_profile.battles_won = atk_profile.battles_won.saturating_add(1);
                atk_profile.xp = atk_profile.xp.saturating_add(75 * rift.tier as u64);
                if realm.crown_winner.is_none() {
                    atk_profile.essence = atk_profile.essence.saturating_add(50 * rift.tier as u64);
                }
                write_lord(env, &atk_profile);
                check_crown_victory(env, &mut realm, &atk_profile);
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
            } else if defender_squad.total() > tile.available_units {
                // Proportional reserve scaling: preserve trap & non-routed status instead of rejecting reveal
                scale_squad_to_limit(&defender_squad, tile.available_units)
            } else {
                defender_squad
            };

            // Check if attacker holds verified ZK Scout Intel matching the current commitment
            let intel_key = DataKey::ScoutIntel(
                march.attacker.clone(),
                march.realm_id,
                march.target_q,
                march.target_r,
            );
            let scout_intel = env
                .storage()
                .temporary()
                .get::<_, BytesN<32>>(&intel_key)
                .map(|c| c == tile.garrison_commitment)
                .unwrap_or(false);

            let sim = resolve_combat(
                &march.revealed_squad,
                &effective_def_squad,
                defender_trap,
                tile.keep_level,
                tile.biome,
                cataclysm,
                defender_routed,
                scout_intel,
                warband_rally,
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

                let is_stronghold = tile.keep_level >= 1;
                tile.owner = march.attacker.clone();
                tile.garrison_commitment = BytesN::from_array(env, &[0u8; 32]);
                tile.threat_tier = 0;
                tile.available_units = (march.squad_size / 2).max(1);
                tile.training_queued = 0;
                tile.training_complete_at = 0;
                tile.last_harvest_ts = now;
                write_tile(env, &tile);

                let mut atk_profile = read_or_create_lord(env, &march.attacker);
                let mut def_profile = read_or_create_lord(env, &defender);
                atk_profile.tiles_owned = atk_profile.tiles_owned.saturating_add(1);
                atk_profile.battles_won = atk_profile.battles_won.saturating_add(1);
                atk_profile.xp = atk_profile.xp.saturating_add(100);
                def_profile.tiles_owned = def_profile.tiles_owned.saturating_sub(1);

                // PvP Conquest Essence Siphon (frozen post-Crown)
                if realm.crown_winner.is_none() {
                    let (siphoned, awarded) = if is_stronghold {
                        let s = (def_profile.essence.saturating_mul(22) / 100).min(45);
                        (s, s.max(15))
                    } else {
                        let s = (def_profile.essence.saturating_mul(10) / 100).min(15);
                        (s, s.max(6))
                    };
                    def_profile.essence = def_profile.essence.saturating_sub(siphoned);
                    atk_profile.essence = atk_profile.essence.saturating_add(awarded);
                }

                write_lord(env, &atk_profile);
                write_lord(env, &def_profile);
                check_crown_victory(env, &mut realm, &atk_profile);
            } else {
                // Defender holds the stronghold
                let mut def_profile = read_or_create_lord(env, &defender);
                def_profile.battles_won = def_profile.battles_won.saturating_add(1);
                def_profile.xp = def_profile.xp.saturating_add(60);
                if realm.crown_winner.is_none() {
                    def_profile.essence = def_profile.essence.saturating_add(25);
                }
                write_lord(env, &def_profile);
                check_crown_victory(env, &mut realm, &def_profile);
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

    /// Delves a controlled Rift Dungeon once held for at least `10s`.
    /// - `choice == 0` (`smash_boss`): deterministic roll from `rift_id ^ now`; success grants
    ///   `15*tier` Essence + `25*tier` GLD + empowers Relic; fail costs `min(3, max(1, units/4))`
    ///   units with consolation `5*tier` Essence + `8*tier` GLD.
    /// - `choice == 1` (`sneak_vault`): safe heist granting `10*tier` Essence + `20*tier` GLD
    ///   and extending `collapse_at` by `+20s`.
    pub fn delve_rift(
        env: &Env,
        claimer: Address,
        realm_id: u32,
        rift_id: u64,
        choice: u32,
    ) -> DelveOutcome {
        claimer.require_auth();
        if choice > 1 {
            panic_with_error!(env, RealmCoreError::InvalidQueryType);
        }

        let mut realm = read_realm(env, realm_id);
        let rift_key = DataKey::Rift(realm_id, rift_id);
        let mut rift: RiftState = env
            .storage()
            .temporary()
            .get(&rift_key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::RiftNotFound));

        if rift.collapsed {
            panic_with_error!(env, RealmCoreError::RiftAlreadyCollapsed);
        }
        if rift.controller != Some(claimer.clone()) {
            panic_with_error!(env, RealmCoreError::NotRiftController);
        }
        if rift.delved {
            panic_with_error!(env, RealmCoreError::RiftAlreadyDelved);
        }

        let now = env.ledger().timestamp();
        if now < rift.claimed_at.saturating_add(10) {
            panic_with_error!(env, RealmCoreError::DelveNotReady);
        }

        let mut success = true;
        let mut units_lost = 0u32;
        let mut essence_gained: u64;
        let mut gold_minted: i128;

        if choice == 0 {
            // Deterministic roll from rift_id ^ now
            let mix = rift_id ^ now;
            let roll_hash: BytesN<32> = env
                .crypto()
                .sha256(&Bytes::from_array(env, &mix.to_be_bytes()))
                .into();
            let roll = roll_hash.to_array()[0];
            if roll < 199 {
                // Smash boss success (~78%)
                success = true;
                essence_gained = 15u64.saturating_mul(rift.tier as u64);
                gold_minted = (25i128.saturating_mul(rift.tier as i128)).saturating_mul(ONE_GOLD);
                rift.relic_empowered = true;
            } else {
                // Smash boss fail: bruise tile garrison if present, consolation loot
                success = false;
                if let Some(mut tile) = env
                    .storage()
                    .persistent()
                    .get::<_, TileState>(&DataKey::Tile(realm_id, rift.q, rift.r))
                {
                    let raw_loss = 3u32.min((tile.available_units / 4).max(1));
                    let new_units = tile.available_units.saturating_sub(raw_loss).max(1);
                    units_lost = tile.available_units.saturating_sub(new_units);
                    tile.available_units = new_units;
                    write_tile(env, &tile);
                }
                essence_gained = 5u64.saturating_mul(rift.tier as u64);
                gold_minted = (8i128.saturating_mul(rift.tier as i128)).saturating_mul(ONE_GOLD);
            }
        } else {
            // Sneak vault: safe heist +20s stability
            essence_gained = 10u64.saturating_mul(rift.tier as u64);
            gold_minted = (20i128.saturating_mul(rift.tier as i128)).saturating_mul(ONE_GOLD);
            rift.collapse_at = rift.collapse_at.saturating_add(20);
        }

        if realm.crown_winner.is_some() {
            essence_gained = 0;
            gold_minted = 0;
        } else {
            if gold_minted > 0 {
                let deps = read_deps(env);
                let self_addr = env.current_contract_address();
                let gold = RealmGoldClient::new(env, &deps.gold_token);
                gold.mint(&self_addr, &claimer, &gold_minted);
            }
            if essence_gained > 0 {
                let mut profile = read_or_create_lord(env, &claimer);
                profile.essence = profile.essence.saturating_add(essence_gained);
                write_lord(env, &profile);
                check_crown_victory(env, &mut realm, &profile);
            }
        }

        rift.delved = true;
        env.storage().temporary().set(&rift_key, &rift);
        env.storage()
            .temporary()
            .extend_ttl(&rift_key, TEMP_TTL_LEDGERS, TEMP_TTL_LEDGERS);
        bump_instance(env);

        RiftDelved {
            realm_id,
            rift_id,
            claimer,
            choice,
            success,
            essence_gained,
            gold_minted,
        }
        .publish(env);

        DelveOutcome {
            rift_id,
            choice,
            success,
            essence_gained,
            gold_minted,
            units_lost,
            relic_empowered: rift.relic_empowered,
            new_collapse_at: rift.collapse_at,
        }
    }

    /// Claims the collapse of a controlled Rift Dungeon.
    /// - Full collapse (`now >= rift.collapse_at`): capped Essence burst (`45/85/140`), bonus
    ///   RealmGold, and SEP-50 Relic NFT (empowered if `delve_rift` smashed the boss!).
    /// - Early extract (`now < rift.collapse_at`): requires holding at least 25% of the collapse
    ///   window after `claimed_at`, pays 50% capped Essence/Gold, and skips SEP-50 Relic mint (`token_id = 0`).
    pub fn claim_rift_collapse(
        env: &Env,
        caller: Address,
        realm_id: u32,
        rift_id: u64,
        drand_round: u64,
    ) -> RelicAward {
        caller.require_auth();
        let mut realm = read_realm(env, realm_id);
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
        if drand_round <= rift_id {
            panic_with_error!(env, RealmCoreError::StaleDrandRound);
        }

        let now = env.ledger().timestamp();
        let early_extract = now < rift.collapse_at;
        if early_extract {
            let hold_required = rift
                .claimed_at
                .saturating_add(rift.collapse_at.saturating_sub(rift.claimed_at) / 4);
            if now < hold_required {
                panic_with_error!(env, RealmCoreError::RiftNotReady);
            }
        }

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();

        let (relic_token_id, relic_kind, power_bonus, rarity) = if early_extract {
            (0u32, 0u32, 0u32, 0u32)
        } else {
            let oracle = RiftOracleClient::new(env, &deps.rift_oracle);
            let entropy = oracle.derive_entropy(&drand_round, &symbol_short!("RELIC"), &rift_id);
            let e = entropy.to_array();

            let relic_kind = (e[0] as u32) % 4; // 0..=3
            // Rarity 1..=4 weighted by Rift Tier
            let rarity = (rift.tier + ((e[1] as u32) % 2)).min(4);
            let base_power = rarity * 10 + ((e[2] as u32) % 10);
            let power_bonus = if rift.relic_empowered {
                base_power.saturating_add(10)
            } else {
                base_power
            };

            // Collision-free Relic token ID (high bit set so it never collides with Land Deed IDs)
            let token_id =
                0x8000_0000u32 | ((realm_id & 0xFF) << 23) | ((rift_id as u32) & 0x007F_FFFF);

            let assets = RealmAssetsClient::new(env, &deps.assets_nft);
            assets.mint_relic(
                &self_addr,
                &caller,
                &token_id,
                &relic_kind,
                &power_bonus,
                &rarity,
            );
            (token_id, relic_kind, power_bonus, rarity)
        };

        let tier_cap = rift_essence_cap(rift.tier);
        let effective_cap = if early_extract {
            tier_cap / 2
        } else {
            tier_cap
        };
        let raw_essence = if early_extract {
            rift.essence_pool / 2
        } else {
            rift.essence_pool
        };
        let base_gold = (rift.tier as i128) * 150 * ONE_GOLD;
        let raw_gold = if early_extract {
            base_gold / 2
        } else {
            base_gold
        };

        let (essence_burst, gold_bonus) = if realm.crown_winner.is_some() {
            (0u64, 0i128)
        } else {
            (raw_essence.min(effective_cap), raw_gold)
        };

        if gold_bonus > 0 {
            let gold = RealmGoldClient::new(env, &deps.gold_token);
            gold.mint(&self_addr, &caller, &gold_bonus);
        }

        let mut profile = read_or_create_lord(env, &caller);
        if essence_burst > 0 {
            profile.essence = profile.essence.saturating_add(essence_burst);
        }
        profile.rifts_claimed = profile.rifts_claimed.saturating_add(1);
        profile.xp = profile.xp.saturating_add(200 * rift.tier as u64);
        write_lord(env, &profile);
        check_crown_victory(env, &mut realm, &profile);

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

    /// Joins an existing Warband (blocks Oathbreakers and enforces `MAX_WARBAND_MEMBERS = 5`).
    pub fn join_warband(env: &Env, member: Address, warband_id: u64) {
        member.require_auth();
        let mut profile = read_or_create_lord(env, &member);
        if profile.oathbreaker {
            panic_with_error!(env, RealmCoreError::OathbreakerForbidden);
        }

        let key = DataKey::Warband(warband_id);
        let mut wb: WarbandState = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::WarbandNotFound));

        if wb.member_count >= MAX_WARBAND_MEMBERS {
            panic_with_error!(env, RealmCoreError::WarbandFull);
        }

        wb.member_count = wb.member_count.saturating_add(1);
        env.storage().persistent().set(&key, &wb);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);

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
        if bond_amount < MIN_TREATY_BOND_GOLD
            || bond_amount > MAX_TREATY_BOND_GOLD
            || duration_secs == 0
        {
            panic_with_error!(env, RealmCoreError::InvalidAmount);
        }
        party_a.require_auth();
        party_b.require_auth();

        let (p_a, p_b) = canonical_pair(&party_a, &party_b);
        let key = DataKey::Treaty(p_a.clone(), p_b.clone());
        let now = env.ledger().timestamp();
        if let Some(existing) = env.storage().persistent().get::<_, TreatyState>(&key) {
            if existing.pending || (existing.active && now < existing.expires_at) {
                panic_with_error!(env, RealmCoreError::TreatyAlreadyExists);
            }
        }

        record_treaty_partner(env, &p_a, &p_b, now);
        record_treaty_partner(env, &p_b, &p_a, now);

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
            pending: false,
            proposer: None,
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

    /// Two-step async treaty proposal (single signer): locks only `proposer`'s bond and sets `pending = true`.
    pub fn propose_treaty(
        env: &Env,
        proposer: Address,
        partner: Address,
        bond_gold: i128,
        duration_secs: u64,
    ) {
        if proposer == partner {
            panic_with_error!(env, RealmCoreError::SelfTreatyNotAllowed);
        }
        if bond_gold < MIN_TREATY_BOND_GOLD
            || bond_gold > MAX_TREATY_BOND_GOLD
            || duration_secs == 0
        {
            panic_with_error!(env, RealmCoreError::InvalidAmount);
        }
        proposer.require_auth();

        let (p_a, p_b) = canonical_pair(&proposer, &partner);
        let key = DataKey::Treaty(p_a.clone(), p_b.clone());
        let now = env.ledger().timestamp();
        if let Some(existing) = env.storage().persistent().get::<_, TreatyState>(&key) {
            if existing.pending || (existing.active && now < existing.expires_at) {
                panic_with_error!(env, RealmCoreError::TreatyAlreadyExists);
            }
        }

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(&proposer, &MuxedAddress::from(self_addr), &bond_gold);

        let expires_at = now.saturating_add(duration_secs);
        let treaty = TreatyState {
            party_a: p_a,
            party_b: p_b,
            bond_amount: bond_gold,
            signed_at: now,
            expires_at,
            active: false,
            pending: true,
            proposer: Some(proposer.clone()),
            broken_by: None,
        };
        env.storage().persistent().set(&key, &treaty);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
        bump_instance(env);

        TreatyProposed {
            proposer,
            partner,
            bond_amount: bond_gold,
            expires_at,
        }
        .publish(env);
    }

    /// Accepts a pending treaty proposal: only `partner` may accept, locks `partner`'s matching bond,
    /// activates the treaty (`pending = false, active = true`), and resets duration from acceptance.
    pub fn accept_treaty(env: &Env, partner: Address, proposer: Address) {
        if partner == proposer {
            panic_with_error!(env, RealmCoreError::SelfTreatyNotAllowed);
        }
        partner.require_auth();

        let (p_a, p_b) = canonical_pair(&partner, &proposer);
        let key = DataKey::Treaty(p_a.clone(), p_b.clone());
        let mut treaty: TreatyState = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::TreatyNotFound));

        if !treaty.pending {
            panic_with_error!(env, RealmCoreError::TreatyNotPending);
        }
        if treaty.proposer != Some(proposer) {
            panic_with_error!(env, RealmCoreError::NotAuthorized);
        }

        let now = env.ledger().timestamp();
        record_treaty_partner(env, &p_a, &p_b, now);
        record_treaty_partner(env, &p_b, &p_a, now);

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(
            &partner,
            &MuxedAddress::from(self_addr),
            &treaty.bond_amount,
        );

        let duration = treaty.expires_at.saturating_sub(treaty.signed_at).max(1);
        treaty.signed_at = now;
        treaty.expires_at = now.saturating_add(duration);
        treaty.pending = false;
        treaty.active = true;

        env.storage().persistent().set(&key, &treaty);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_EXTEND_AMOUNT);
        bump_instance(env);

        TreatySigned {
            party_a: p_a,
            party_b: p_b,
            bond_amount: treaty.bond_amount,
            expires_at: treaty.expires_at,
        }
        .publish(env);
    }

    /// Declines (or cancels) a pending treaty proposal. Either party may call while `pending`;
    /// refunds the proposer's escrowed bond and removes the treaty record.
    pub fn decline_treaty(env: &Env, caller: Address, party_a: Address, party_b: Address) {
        caller.require_auth();
        if caller != party_a && caller != party_b {
            panic_with_error!(env, RealmCoreError::NotAuthorized);
        }

        let (p_a, p_b) = canonical_pair(&party_a, &party_b);
        let key = DataKey::Treaty(p_a.clone(), p_b.clone());
        let treaty: TreatyState = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::TreatyNotFound));

        if !treaty.pending {
            panic_with_error!(env, RealmCoreError::TreatyNotPending);
        }

        let refund_to = treaty.proposer.unwrap_or_else(|| p_a.clone());
        let bond = treaty.bond_amount;
        env.storage().persistent().remove(&key);

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(&self_addr, &MuxedAddress::from(refund_to.clone()), &bond);
        bump_instance(env);

        TreatyDeclined {
            caller,
            party_a: p_a,
            party_b: p_b,
            refunded_to: refund_to,
            bond_amount: bond,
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

        if !treaty.active || treaty.pending || env.ledger().timestamp() < treaty.expires_at {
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
        let realm = read_realm(env, realm_id);
        validate_coords(env, realm.grid_size, target_q, target_r);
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
        if env.ledger().timestamp() > bounty.expires_at
            || claimant == bounty.target_lord
            || claimant == bounty.poster
        {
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

    /// Cancels an unclaimed bounty posted by `poster`, refunding the escrowed reward gold.
    pub fn cancel_bounty(env: &Env, poster: Address, bounty_id: u64) {
        poster.require_auth();
        let key = DataKey::Bounty(bounty_id);
        let bounty: BountyState = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(env, RealmCoreError::BountyNotFound));

        if bounty.poster != poster {
            panic_with_error!(env, RealmCoreError::NotAuthorized);
        }
        if bounty.claimed {
            panic_with_error!(env, RealmCoreError::BountyAlreadyClaimed);
        }

        let refund = bounty.reward_amount;
        env.storage().persistent().remove(&key);

        let deps = read_deps(env);
        let self_addr = env.current_contract_address();
        let gold = RealmGoldClient::new(env, &deps.gold_token);
        gold.transfer(&self_addr, &MuxedAddress::from(poster.clone()), &refund);
        bump_instance(env);

        BountyCancelled {
            bounty_id,
            poster,
            reward_amount: refund,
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
        assert_eq!(w.gold.balance(&bob), bob_bal_before + SCOUT_DEFENDER_REWARD_GOLD);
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
        assert_eq!(award.essence_burst, rift_essence_cap(rift.tier));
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

    fn claim_helper(w: &WorldFixture<'_>, lord: &Address, q: u32, r: u32, squad: (u32, u32, u32, u32), trap: u32, salt_val: u128) -> (BytesN<32>, U256, u32) {
        let env = w.core.env.clone();
        let salt = U256::from_u128(&env, salt_val);
        let commit = w.zk.commit_garrison(&squad.0, &squad.1, &squad.2, &squad.3, &trap, &salt);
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
        let deed = w.core.claim_stronghold(lord, &1, &q, &r, &commit, &1, &proof);
        (commit, salt, deed)
    }

    #[test]
    fn test_wave13_upgrade_costs_35_70_105() {
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(1_000 * ONE_GOLD));

        claim_helper(&w, &alice, 2, 2, (4, 3, 2, 1), 0, 1001);
        let bal_after_claim = w.gold.balance(&alice);
        assert_eq!(bal_after_claim, 900 * ONE_GOLD);

        assert_eq!(w.core.upgrade_structure(&alice, &1, &2, &2, &STRUCT_KEEP), 2);
        assert_eq!(w.gold.balance(&alice), bal_after_claim - 70 * ONE_GOLD); // 35 * 2 = 70

        assert_eq!(w.core.upgrade_structure(&alice, &1, &2, &2, &STRUCT_KEEP), 3);
        assert_eq!(w.gold.balance(&alice), bal_after_claim - 175 * ONE_GOLD); // 70 + 105 = 175

        // Verify UPGRADE_BASE_GOLD constant = 35 GLD (Lv.1->2 = 70, Lv.2->3 = 105, base = 35)
        assert_eq!(UPGRADE_BASE_GOLD, 35 * ONE_GOLD);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #41)")]
    fn test_wave13_march_commitment_replay_rejected() {
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(1_000 * ONE_GOLD));
        claim_helper(&w, &alice, 0, 0, (5, 5, 0, 0), 0, 2001);

        // Watchtower upgrade still clamps max_range to MAX_MARCH_RANGE = 4
        w.core.upgrade_structure(&alice, &1, &0, &0, &STRUCT_WATCHTOWER);
        let tile = w.core.get_tile(&1, &0, &0).unwrap();
        assert_eq!(max_march_range(&tile), MAX_MARCH_RANGE);
        assert_eq!(MAX_MARCH_RANGE, 4);

        let salt = U256::from_u32(&env, 42);
        let mc = w.zk.commit_march(&1, &0, &2, &0, &0, &0, &salt);
        let mp = prove_for_inputs(
            &env,
            &w.c_march,
            &vec![
                &env,
                bytes32_to_u256(&env, &mc),
                U256::from_u32(&env, 2),
                U256::from_u32(&env, 0),
                U256::from_u32(&env, 0),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 10),
            ],
        );
        w.core.launch_stealth_march(&alice, &1, &0, &0, &mc, &2, &mp);

        // Replay of the exact same march commitment must panic CommitmentAlreadyUsed (#41)
        let mp2 = prove_for_inputs(
            &env,
            &w.c_march,
            &vec![
                &env,
                bytes32_to_u256(&env, &mc),
                U256::from_u32(&env, 2),
                U256::from_u32(&env, 0),
                U256::from_u32(&env, 0),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 8),
            ],
        );
        w.core.launch_stealth_march(&alice, &1, &0, &0, &mc, &2, &mp2);
    }

    #[test]
    fn test_wave13_proportional_defender_reserve_scaling() {
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(2_000 * ONE_GOLD));
        w.gold.mint(&w.admin, &bob, &(2_000 * ONE_GOLD));

        claim_helper(&w, &alice, 4, 4, (5, 5, 0, 0), 0, 3001);
        let (_bob_c, bob_salt, _bob_deed) = claim_helper(&w, &bob, 5, 4, (5, 5, 0, 0), TRAP_SPIKE_PITS, 3002);

        // Bob loses 6 units by marching away -> only 4 available_units remain on (5,4),
        // while Bob's committed garrison still sums to 10 (5 shellbasher + 5 peepbow).
        let bob_away_salt = U256::from_u32(&env, 3003);
        let bob_mc = w.zk.commit_march(&6, &4, &3, &3, &0, &0, &bob_away_salt);
        let bob_mp = prove_for_inputs(
            &env,
            &w.c_march,
            &vec![
                &env,
                bytes32_to_u256(&env, &bob_mc),
                U256::from_u32(&env, 6),
                U256::from_u32(&env, 5),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 10),
            ],
        );
        w.core.launch_stealth_march(&bob, &1, &5, &4, &bob_mc, &6, &bob_mp);
        assert_eq!(w.core.get_tile(&1, &5, &4).unwrap().available_units, 4);

        // Verify scale_squad_to_limit math directly
        let scaled = scale_squad_to_limit(
            &Squad { shellbasher: 5, peepbow: 5, fizzlewiz: 0, stabnib: 0 },
            4,
        );
        assert_eq!(scaled.total(), 4);
        assert_eq!(scaled.shellbasher, 2);
        assert_eq!(scaled.peepbow, 2);

        // Alice attacks Bob's tile (5,4) with 6 units
        let atk_squad = Squad { shellbasher: 3, peepbow: 3, fizzlewiz: 0, stabnib: 0 };
        let msalt = U256::from_u32(&env, 3004);
        let mc = w.zk.commit_march(&5, &4, &3, &3, &0, &0, &msalt);
        let mp = prove_for_inputs(
            &env,
            &w.c_march,
            &vec![
                &env,
                bytes32_to_u256(&env, &mc),
                U256::from_u32(&env, 6),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 10),
            ],
        );
        let mid = w.core.launch_stealth_march(&alice, &1, &4, &4, &mc, &6, &mp);
        let arr = w.core.get_march(&mid).unwrap().arrival_at;
        env.ledger().with_mut(|l| l.timestamp = arr);
        w.core.arrive_and_reveal_march(&alice, &mid, &5, &4, &atk_squad, &msalt);

        // Bob reveals his original 10-unit commitment -> scaled down to 4 units instead of panicking!
        w.oracle.submit_dev_pulse(&200, &BytesN::from_array(&env, &[0x22u8; 32]));
        let outcome = w.core.resolve_battle(
            &bob,
            &mid,
            &Squad { shellbasher: 5, peepbow: 5, fizzlewiz: 0, stabnib: 0 },
            &TRAP_SPIKE_PITS,
            &bob_salt,
            &200,
        );
        assert!(!outcome.defender_routed);
    }

    #[test]
    fn test_wave13_scout_intel_trap_mitigation_and_warband_rally() {
        let neutral_entropy = [10u8, 100u8, 10u8, 100u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let atk = Squad { shellbasher: 20, peepbow: 0, fizzlewiz: 0, stabnib: 0 };
        let empty = Squad::zero();

        // Without intel: Spike Pits shreds 35% -> 20 * 0.65 * 100 = 1300
        let blind = resolve_combat(&atk, &empty, TRAP_SPIKE_PITS, 0, 0, CATACLYSM_NONE, false, false, false, &neutral_entropy);
        assert_eq!(blind.attacker_score, 1300);

        // With Scout Intel: trap halved to 17.5% (1650) + +10% ATK (1650 * 1.10 = 1815)
        let intel = resolve_combat(&atk, &empty, TRAP_SPIKE_PITS, 0, 0, CATACLYSM_NONE, false, true, false, &neutral_entropy);
        assert_eq!(intel.attacker_score, 1815);

        // With Scout Intel + Warband Rally (+10% + +20% = +30%): 1650 * 1.30 = 2145
        let both = resolve_combat(&atk, &empty, TRAP_SPIKE_PITS, 0, 0, CATACLYSM_NONE, false, true, true, &neutral_entropy);
        assert_eq!(both.attacker_score, 2145);

        // Arcane Snare also shreds 35% -> 17.5% with Scout Intel
        let ranged = Squad { shellbasher: 0, peepbow: 10, fizzlewiz: 10, stabnib: 0 };
        let snare_blind = resolve_combat(&ranged, &empty, TRAP_ARCANE_SNARE, 0, 0, CATACLYSM_NONE, false, false, false, &neutral_entropy);
        let snare_intel = resolve_combat(&ranged, &empty, TRAP_ARCANE_SNARE, 0, 0, CATACLYSM_NONE, false, true, false, &neutral_entropy);
        assert_eq!(snare_blind.attacker_score, 1300);
        assert_eq!(snare_intel.attacker_score, 1815);
    }

    #[test]
    fn test_wave13_two_step_treaty_accept_trade_gold_and_decline_refund() {
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let carol = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(1_000 * ONE_GOLD));
        w.gold.mint(&w.admin, &bob, &(1_000 * ONE_GOLD));
        w.gold.mint(&w.admin, &carol, &(1_000 * ONE_GOLD));

        // Propose & decline -> refunds only proposer's bond
        let bond = 10 * ONE_GOLD;
        w.core.propose_treaty(&alice, &bob, &bond, &600);
        assert_eq!(w.gold.balance(&alice), 990 * ONE_GOLD);
        assert_eq!(w.gold.balance(&bob), 1_000 * ONE_GOLD);
        assert!(w.core.get_treaty(&alice, &bob).unwrap().pending);
        assert!(!w.core.get_treaty(&alice, &bob).unwrap().active);

        w.core.decline_treaty(&bob, &alice, &bob);
        assert_eq!(w.gold.balance(&alice), 1_000 * ONE_GOLD);
        assert!(w.core.get_treaty(&alice, &bob).is_none());

        // Propose & accept -> activates treaty, unlocks +10% Trade Gold on harvest_tile!
        claim_helper(&w, &alice, 1, 1, (5, 5, 0, 0), 0, 4001);
        claim_helper(&w, &carol, 9, 9, (5, 5, 0, 0), 0, 4002);

        env.ledger().with_mut(|l| l.timestamp += 60);
        let no_treaty_h = w.core.harvest_tile(&carol, &1, &9, &9);

        w.core.propose_treaty(&alice, &bob, &bond, &600);
        w.core.accept_treaty(&bob, &alice);
        let t = w.core.get_treaty(&alice, &bob).unwrap();
        assert!(t.active && !t.pending);

        let treaty_h = w.core.harvest_tile(&alice, &1, &1, &1);
        assert!(treaty_h.gold_minted > no_treaty_h.gold_minted);
    }

    #[test]
    fn test_wave13_cancel_bounty_and_block_self_claim() {
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(1_000 * ONE_GOLD));
        w.gold.mint(&w.admin, &bob, &(1_000 * ONE_GOLD));

        claim_helper(&w, &alice, 2, 2, (5, 5, 0, 0), 0, 5001);
        let reward = 150 * ONE_GOLD;
        let bid = w.core.post_bounty(&alice, &1, &2, &2, &bob, &reward, &3600);
        assert_eq!(w.gold.balance(&alice), 900 * ONE_GOLD - reward);

        // Cancel refunds poster and removes bounty
        w.core.cancel_bounty(&alice, &bid);
        assert_eq!(w.gold.balance(&alice), 900 * ONE_GOLD);
        assert!(w.core.get_bounty(&bid).is_none());
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #36)")]
    fn test_wave13_bounty_self_claim_blocked() {
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(1_000 * ONE_GOLD));

        claim_helper(&w, &alice, 2, 2, (5, 5, 0, 0), 0, 5002);
        let bid = w.core.post_bounty(&alice, &1, &2, &2, &bob, &(50 * ONE_GOLD), &3600);
        // Poster owns tile (2,2) but cannot self-claim their own bounty!
        w.core.claim_bounty(&alice, &bid);
    }

    #[test]
    fn test_wave13_delve_rift_hold_gate_and_early_extract_no_relic() {
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(20_000 * ONE_GOLD));

        w.oracle.submit_dev_pulse(&301, &BytesN::from_array(&env, &[0x31u8; 32]));
        w.oracle.submit_dev_pulse(&302, &BytesN::from_array(&env, &[0x32u8; 32]));

        let rift_ent = w.oracle.derive_entropy(&301, &symbol_short!("RIFT"), &1).to_array();
        let rq = (rift_ent[0] as u32) % GRID_SIZE;
        let rr = (rift_ent[1] as u32) % GRID_SIZE;
        let oq = if rq > 0 { rq - 1 } else { rq + 1 };
        claim_helper(&w, &alice, oq, rr, (5, 5, 0, 0), 0, 6001);
        for _ in 0..4 {
            w.core.upgrade_structure(&alice, &1, &oq, &rr, &STRUCT_BARRACKS);
        }
        for _ in 0..2 {
            w.core.upgrade_structure(&alice, &1, &oq, &rr, &STRUCT_KEEP);
        }
        let done = w.core.recruit_units(&alice, &1, &oq, &rr, &75);
        env.ledger().with_mut(|l| l.timestamp = done + 1);

        let rift = w.core.spawn_rift(&alice, &1, &301);
        let squad = Squad { shellbasher: 20, peepbow: 20, fizzlewiz: 20, stabnib: 20 };
        let msalt = U256::from_u32(&env, 6002);
        let mc = w.zk.commit_march(&rift.q, &rift.r, &20, &20, &20, &20, &msalt);
        let mp = prove_for_inputs(
            &env,
            &w.c_march,
            &vec![
                &env,
                bytes32_to_u256(&env, &mc),
                U256::from_u32(&env, 80),
                U256::from_u32(&env, oq),
                U256::from_u32(&env, rr),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 85),
            ],
        );
        let mid = w.core.launch_stealth_march(&alice, &1, &oq, &rr, &mc, &80, &mp);
        let arr = w.core.get_march(&mid).unwrap().arrival_at;
        env.ledger().with_mut(|l| l.timestamp = arr.max(rift.telegraph_ends_at + 1));
        w.core.arrive_and_reveal_march(&alice, &mid, &rift.q, &rift.r, &squad, &msalt);
        let btl = w.core.resolve_battle(&alice, &mid, &Squad::zero(), &0, &U256::from_u32(&env, 0), &302);
        assert!(btl.attacker_won);

        let claimed_at = w.core.get_rift(&1, &301).unwrap().claimed_at;
        // Wait 10s hold gate -> delve sneak_vault extends collapse_at by +20s!
        env.ledger().with_mut(|l| l.timestamp = claimed_at + 10);
        let delve = w.core.delve_rift(&alice, &1, &301, &1);
        assert!(delve.success);
        assert_eq!(delve.essence_gained, 10 * rift.tier as u64);
        assert_eq!(delve.new_collapse_at, rift.collapse_at + 20);

        // Advance past 25% hold window (still before collapse_at) -> early extract pays 50% capped & NO Relic (token_id=0)!
        let cur_rift = w.core.get_rift(&1, &301).unwrap();
        let hold_25 = cur_rift.claimed_at + (cur_rift.collapse_at - cur_rift.claimed_at) / 4;
        env.ledger().with_mut(|l| l.timestamp = hold_25 + 1);
        let award = w.core.claim_rift_collapse(&alice, &1, &301, &302);
        assert_eq!(award.token_id, 0);
        assert_eq!(award.rarity, 0);
        assert_eq!(award.essence_burst, rift_essence_cap(rift.tier) / 2);
        assert_eq!(award.gold_bonus, (rift.tier as i128) * 150 * ONE_GOLD / 2);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #43)")]
    fn test_wave13_warband_full_at_5_members() {
        let env = Env::default();
        let w = setup_world(&env);
        let leader = Address::generate(&env);
        let wb_id = w.core.create_warband(&leader, &symbol_short!("PACK"));
        for _ in 0..4 {
            let m = Address::generate(&env);
            w.core.join_warband(&m, &wb_id);
        }
        assert_eq!(w.core.get_warband(&wb_id).unwrap().member_count, 5);
        // 6th member rejected with WarbandFull (#43)
        let extra = Address::generate(&env);
        w.core.join_warband(&extra, &wb_id);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #42)")]
    fn test_wave13_oathbreaker_cannot_join_warband() {
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let leader = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(1_000 * ONE_GOLD));
        w.gold.mint(&w.admin, &bob, &(1_000 * ONE_GOLD));

        claim_helper(&w, &alice, 1, 1, (5, 5, 0, 0), 0, 7001);
        claim_helper(&w, &bob, 2, 1, (5, 5, 0, 0), 0, 7002);
        w.core.sign_treaty(&alice, &bob, &(20 * ONE_GOLD), &3600);

        // Alice breaks treaty -> flagged Oathbreaker
        let msalt = U256::from_u32(&env, 7003);
        let mc = w.zk.commit_march(&2, &1, &2, &0, &0, &0, &msalt);
        let mp = prove_for_inputs(
            &env,
            &w.c_march,
            &vec![
                &env,
                bytes32_to_u256(&env, &mc),
                U256::from_u32(&env, 2),
                U256::from_u32(&env, 1),
                U256::from_u32(&env, 1),
                U256::from_u32(&env, 4),
                U256::from_u32(&env, 10),
            ],
        );
        let mid = w.core.launch_stealth_march(&alice, &1, &1, &1, &mc, &2, &mp);
        let arr = w.core.get_march(&mid).unwrap().arrival_at;
        env.ledger().with_mut(|l| l.timestamp = arr);
        w.core.arrive_and_reveal_march(&alice, &mid, &2, &1, &Squad { shellbasher: 2, peepbow: 0, fizzlewiz: 0, stabnib: 0 }, &msalt);
        assert!(w.core.get_lord(&alice).oathbreaker);

        let wb_id = w.core.create_warband(&leader, &symbol_short!("HONOR"));
        w.core.join_warband(&alice, &wb_id);
    }

    #[test]
    fn test_wave13_additive_passive_essence_and_crown_freeze() {
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(5_000 * ONE_GOLD));

        claim_helper(&w, &alice, 3, 3, (5, 5, 0, 0), 0, 8001);
        // Upgrade Keep to Lv.3 (+5E/min) and Vault to Lv.2 (+3E/min) -> 1 + 5 + 3 = 9E/min base!
        w.core.upgrade_structure(&alice, &1, &3, &3, &STRUCT_KEEP);
        w.core.upgrade_structure(&alice, &1, &3, &3, &STRUCT_KEEP);
        w.core.upgrade_structure(&alice, &1, &3, &3, &STRUCT_VAULT);

        // Advance 60s at 6x Blitz -> 6 min * 9 E/min = 54 E (or 81 E on ArcaneMarsh!)
        env.ledger().with_mut(|l| l.timestamp += 60);
        let h1 = w.core.harvest_tile(&alice, &1, &3, &3);
        assert!(h1.essence_gained >= 54);
        assert!(w.core.get_realm(&1).crown_winner.is_none());

        // Advance 300s -> crosses CROWN_ESSENCE_TARGET (200) and crowns Alice!
        env.ledger().with_mut(|l| l.timestamp += 300);
        let _h2 = w.core.harvest_tile(&alice, &1, &3, &3);
        assert_eq!(w.core.get_realm(&1).crown_winner, Some(alice.clone()));
        let frozen_ess = w.core.get_lord(&alice).essence;
        assert!(frozen_ess >= CROWN_ESSENCE_TARGET);

        // Post-Crown harvests freeze Essence at 0
        env.ledger().with_mut(|l| l.timestamp += 120);
        let h3 = w.core.harvest_tile(&alice, &1, &3, &3);
        assert_eq!(h3.essence_gained, 0);
        assert_eq!(w.core.get_lord(&alice).essence, frozen_ess);
    }

    #[test]
    fn test_init_realm_with_size_24_accepts_23_23() {
        let env = Env::default();
        let w = setup_world(&env);
        let seed = BytesN::from_array(&env, &[0x24u8; 32]);
        let cfg = w
            .core
            .init_realm_with_size(&w.admin, &2, &60_000, &seed, &24);
        assert_eq!(cfg.grid_size, 24);

        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(500 * ONE_GOLD));

        let salt = U256::from_u128(&env, 2423);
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
            .claim_stronghold(&alice, &2, &23, &23, &commit, &1, &proof);
        assert_eq!(w.core.get_tile(&2, &23, &23).unwrap().owner, alice);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #5)")]
    fn test_init_realm_with_size_24_rejects_24_0() {
        let env = Env::default();
        let w = setup_world(&env);
        let seed = BytesN::from_array(&env, &[0x24u8; 32]);
        w.core
            .init_realm_with_size(&w.admin, &2, &60_000, &seed, &24);

        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(500 * ONE_GOLD));

        let salt = U256::from_u128(&env, 2400);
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
            .claim_stronghold(&alice, &2, &24, &0, &commit, &1, &proof);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #48)")]
    fn test_treaty_cap_16_enforced() {
        assert_eq!(MAX_ACTIVE_TREATIES, 16);
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(5_000 * ONE_GOLD));

        let bond = 10 * ONE_GOLD;
        for _ in 0..MAX_ACTIVE_TREATIES {
            let partner = Address::generate(&env);
            w.gold.mint(&w.admin, &partner, &(100 * ONE_GOLD));
            w.core.sign_treaty(&alice, &partner, &bond, &3600);
        }

        // 17th active treaty must panic with TooManyTreaties (#48)
        let extra = Address::generate(&env);
        w.gold.mint(&w.admin, &extra, &(100 * ONE_GOLD));
        w.core.sign_treaty(&alice, &extra, &bond, &3600);
    }

    #[test]
    fn test_odd_r_hex_distance_and_neighbors() {
        // Key regression check: even row (2,10) <-> odd row (1,9) is visually adjacent in odd-r!
        assert_eq!(hex_distance(2, 10, 1, 9), 1);
        assert_eq!(hex_distance(1, 9, 2, 10), 1);

        // Even row (2,10) has exactly 6 odd-r neighbors at distance 1
        let even_neighbors = [(3, 10), (1, 10), (2, 9), (1, 9), (2, 11), (1, 11)];
        for (nq, nr) in even_neighbors {
            assert_eq!(hex_distance(2, 10, nq, nr), 1);
        }
        assert_eq!(hex_distance(2, 10, 3, 9), 2);
        assert_eq!(hex_distance(2, 10, 3, 11), 2);

        // Odd row (2,9) has exactly 6 odd-r neighbors at distance 1
        let odd_neighbors = [(3, 9), (1, 9), (3, 8), (2, 8), (3, 10), (2, 10)];
        for (nq, nr) in odd_neighbors {
            assert_eq!(hex_distance(2, 9, nq, nr), 1);
        }
        assert_eq!(hex_distance(2, 9, 1, 8), 2);
        assert_eq!(hex_distance(2, 9, 1, 10), 2);

        // Verify has_warband_rally matches odd-r adjacency (2,10) <-> (1,9)
        let env = Env::default();
        let w = setup_world(&env);
        let alice = Address::generate(&env);
        let ally = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(500 * ONE_GOLD));
        w.gold.mint(&w.admin, &ally, &(500 * ONE_GOLD));
        let wb_id = w.core.create_warband(&alice, &symbol_short!("ODDR"));
        w.core.join_warband(&ally, &wb_id);
        claim_helper(&w, &ally, 1, 9, (5, 5, 0, 0), 0, 9101);
        env.as_contract(&w.core.address, || {
            assert!(has_warband_rally(&env, 1, 16, &alice, 2, 10));
            assert!(!has_warband_rally(&env, 1, 16, &alice, 3, 9));
        });
    }

    #[test]
    fn test_stale_drand_round_grinding_rejected() {
        let env = Env::default();
        let w = setup_world(&env);

        let alice = Address::generate(&env);
        w.gold.mint(&w.admin, &alice, &(20_000 * ONE_GOLD));

        // Submit drand rounds 99, 100, 101, 102
        w.oracle.submit_dev_pulse(&99, &BytesN::from_array(&env, &[0x01u8; 32]));
        w.oracle.submit_dev_pulse(&100, &BytesN::from_array(&env, &[0x12u8; 32]));
        w.oracle.submit_dev_pulse(&101, &BytesN::from_array(&env, &[0x34u8; 32]));
        w.oracle.submit_dev_pulse(&102, &BytesN::from_array(&env, &[0x56u8; 32]));

        // Cataclysm watermark: round 100 succeeds; reusing 100 or older 99 must fail
        let cat = w.core.trigger_cataclysm(&alice, &1, &100);
        assert!(cat.kind >= 1 && cat.kind <= 4);
        assert_eq!(
            w.core.try_trigger_cataclysm(&alice, &1, &100).unwrap_err().unwrap(),
            RealmCoreError::StaleDrandRound.into()
        );
        assert_eq!(
            w.core.try_trigger_cataclysm(&alice, &1, &99).unwrap_err().unwrap(),
            RealmCoreError::StaleDrandRound.into()
        );

        // Prepare Alice's army adjacent to where round 101 spawns
        let rift_ent = w.oracle.derive_entropy(&101, &symbol_short!("RIFT"), &1).to_array();
        let expected_q = (rift_ent[0] as u32) % GRID_SIZE;
        let expected_r = (rift_ent[1] as u32) % GRID_SIZE;
        let origin_q = if expected_q > 0 { expected_q - 1 } else { expected_q + 1 };
        let origin_r = expected_r;

        claim_helper(&w, &alice, origin_q, origin_r, (5, 2, 2, 1), 0, 9201);
        for _ in 0..4 {
            w.core.upgrade_structure(&alice, &1, &origin_q, &origin_r, &STRUCT_BARRACKS);
        }
        for _ in 0..2 {
            w.core.upgrade_structure(&alice, &1, &origin_q, &origin_r, &STRUCT_KEEP);
        }
        let done = w.core.recruit_units(&alice, &1, &origin_q, &origin_r, &75);
        env.ledger().with_mut(|l| l.timestamp = done + 1);

        // Rift watermark: round 101 succeeds; reusing 101 or older 100 must fail
        let rift = w.core.spawn_rift(&alice, &1, &101);
        assert_eq!(
            w.core.try_spawn_rift(&alice, &1, &101).unwrap_err().unwrap(),
            RealmCoreError::StaleDrandRound.into()
        );
        assert_eq!(
            w.core.try_spawn_rift(&alice, &1, &100).unwrap_err().unwrap(),
            RealmCoreError::StaleDrandRound.into()
        );

        // Conquer rift 101
        let raid_squad = Squad {
            shellbasher: 20,
            peepbow: 20,
            fizzlewiz: 20,
            stabnib: 20,
        };
        let msalt = U256::from_u128(&env, 9202);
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
        w.core.arrive_and_reveal_march(&alice, &march_id, &rift.q, &rift.r, &raid_squad, &msalt);
        let btl = w.core.resolve_battle(
            &alice,
            &march_id,
            &Squad::zero(),
            &0,
            &U256::from_u32(&env, 0),
            &102,
        );
        assert!(btl.attacker_won);

        // Advance past collapse: reusing spawn round (101) or older round (100) must fail
        env.ledger().with_mut(|l| l.timestamp = rift.collapse_at + 1);
        assert_eq!(
            w.core.try_claim_rift_collapse(&alice, &1, &101, &101).unwrap_err().unwrap(),
            RealmCoreError::StaleDrandRound.into()
        );
        assert_eq!(
            w.core.try_claim_rift_collapse(&alice, &1, &101, &100).unwrap_err().unwrap(),
            RealmCoreError::StaleDrandRound.into()
        );

        // Fresh round 102 (> rift_id 101) succeeds
        let award = w.core.claim_rift_collapse(&alice, &1, &101, &102);
        assert_eq!(w.assets.owner_of(&award.token_id), alice);
    }
}
