#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, String,
};
use stellar_tokens::non_fungible::{
    burnable::NonFungibleBurnable, emit_transfer, Base, Compose, NonFungibleToken,
    OWNER_EXTEND_AMOUNT, OWNER_TTL_THRESHOLD,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_TTL_THRESHOLD: u32 = INSTANCE_EXTEND_AMOUNT - DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RealmAssetsError {
    NotAuthorized = 1,
    AdminNotSet = 2,
    TokenAlreadyExists = 3,
    MetadataNotFound = 4,
    NotALandDeed = 5,
    InvalidOwner = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LandDeedMeta {
    pub realm_id: u32,
    pub q: u32,
    pub r: u32,
    pub biome: u32,
    pub keep_level: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelicMeta {
    pub relic_kind: u32,
    pub power_bonus: u32,
    pub rarity: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AssetMetadata {
    LandDeed(LandDeedMeta),
    Relic(RelicMeta),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Minter(Address),
    AssetMeta(u32),
}

/// SEP-50 Metadata update event emitted on mints, upgrades, and transfers.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MetadataUpdate {
    #[topic]
    pub token_id: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeedMinted {
    #[topic]
    pub to: Address,
    #[topic]
    pub token_id: u32,
    pub realm_id: u32,
    pub q: u32,
    pub r: u32,
    pub biome: u32,
    pub keep_level: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelicMinted {
    #[topic]
    pub to: Address,
    #[topic]
    pub token_id: u32,
    pub relic_kind: u32,
    pub power_bonus: u32,
    pub rarity: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeedUpgraded {
    #[topic]
    pub token_id: u32,
    pub new_keep_level: u32,
}

#[contract]
pub struct RealmAssets;

fn read_admin(e: &Env) -> Address {
    e.storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| panic_with_error!(e, RealmAssetsError::AdminNotSet))
}

fn require_authorized_minter(e: &Env, caller: &Address) {
    caller.require_auth();
    let admin = read_admin(e);
    let ok = *caller == admin
        || e.storage()
            .persistent()
            .get(&DataKey::Minter(caller.clone()))
            .unwrap_or(false);
    if !ok {
        panic_with_error!(e, RealmAssetsError::NotAuthorized);
    }
}

fn bump_instance(e: &Env) {
    e.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
}

fn save_asset_meta(e: &Env, token_id: u32, meta: &AssetMetadata) {
    let key = DataKey::AssetMeta(token_id);
    e.storage().persistent().set(&key, meta);
    e.storage()
        .persistent()
        .extend_ttl(&key, OWNER_TTL_THRESHOLD, OWNER_EXTEND_AMOUNT);
}

#[contractimpl]
impl RealmAssets {
    /// Initializes the SEP-50 RealmAssets collection for Land Deeds and Dungeon Relics.
    pub fn __constructor(e: &Env, admin: Address, base_uri: String) {
        e.storage().instance().set(&DataKey::Admin, &admin);
        Base::set_metadata(
            e,
            base_uri,
            String::from_str(e, "Hex & Dagger Assets"),
            String::from_str(e, "HXD"),
        );
        bump_instance(e);
    }

    pub fn admin(e: &Env) -> Address {
        bump_instance(e);
        read_admin(e)
    }

    /// Authorizes or revokes a game contract (such as `realm-core`) to mint/upgrade/conquer assets.
    pub fn set_minter(e: &Env, minter: Address, allowed: bool) {
        let admin = read_admin(e);
        admin.require_auth();
        let key = DataKey::Minter(minter);
        if allowed {
            e.storage().persistent().set(&key, &true);
            e.storage()
                .persistent()
                .extend_ttl(&key, OWNER_TTL_THRESHOLD, OWNER_EXTEND_AMOUNT);
        } else {
            e.storage().persistent().remove(&key);
        }
        bump_instance(e);
    }

    pub fn is_minter(e: &Env, addr: Address) -> bool {
        let admin = read_admin(e);
        if addr == admin {
            return true;
        }
        e.storage()
            .persistent()
            .get(&DataKey::Minter(addr))
            .unwrap_or(false)
    }

    /// Deterministic Land Deed token ID for zero-contention parallel mints:
    /// `1 + realm_id * 10_000 + q * 100 + r`.
    pub fn deed_token_id(_e: &Env, realm_id: u32, q: u32, r: u32) -> u32 {
        1u32.saturating_add(realm_id.saturating_mul(10_000))
            .saturating_add(q.saturating_mul(100))
            .saturating_add(r)
    }

    /// Mints an ownable Land Deed NFT for `(realm_id, q, r)` with deterministic token ID.
    pub fn mint_land_deed(
        e: &Env,
        caller: Address,
        to: Address,
        realm_id: u32,
        q: u32,
        r: u32,
        biome: u32,
        keep_level: u32,
    ) -> u32 {
        require_authorized_minter(e, &caller);
        let token_id = Self::deed_token_id(e, realm_id, q, r);
        if e.storage().persistent().has(&DataKey::AssetMeta(token_id)) {
            panic_with_error!(e, RealmAssetsError::TokenAlreadyExists);
        }

        Base::mint_with_id(e, &to, token_id);
        let meta = AssetMetadata::LandDeed(LandDeedMeta {
            realm_id,
            q,
            r,
            biome,
            keep_level,
        });
        save_asset_meta(e, token_id, &meta);
        bump_instance(e);

        MetadataUpdate { token_id }.publish(e);
        DeedMinted {
            to,
            token_id,
            realm_id,
            q,
            r,
            biome,
            keep_level,
        }
        .publish(e);

        token_id
    }

    /// Mints a lootable Dungeon Relic NFT with a caller-supplied unique ID (high bit set by convention).
    pub fn mint_relic(
        e: &Env,
        caller: Address,
        to: Address,
        token_id: u32,
        relic_kind: u32,
        power_bonus: u32,
        rarity: u32,
    ) -> u32 {
        require_authorized_minter(e, &caller);
        if e.storage().persistent().has(&DataKey::AssetMeta(token_id)) {
            panic_with_error!(e, RealmAssetsError::TokenAlreadyExists);
        }

        Base::mint_with_id(e, &to, token_id);
        let meta = AssetMetadata::Relic(RelicMeta {
            relic_kind,
            power_bonus,
            rarity,
        });
        save_asset_meta(e, token_id, &meta);
        bump_instance(e);

        MetadataUpdate { token_id }.publish(e);
        RelicMinted {
            to,
            token_id,
            relic_kind,
            power_bonus,
            rarity,
        }
        .publish(e);

        token_id
    }

    /// Updates a Land Deed's Keep level metadata and emits a SEP-50 metadata update event.
    pub fn update_deed_level(e: &Env, caller: Address, token_id: u32, new_keep_level: u32) {
        require_authorized_minter(e, &caller);
        let key = DataKey::AssetMeta(token_id);
        let meta: AssetMetadata = e
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(e, RealmAssetsError::MetadataNotFound));

        let updated = match meta {
            AssetMetadata::LandDeed(mut deed) => {
                deed.keep_level = new_keep_level;
                AssetMetadata::LandDeed(deed)
            }
            AssetMetadata::Relic(_) => {
                panic_with_error!(e, RealmAssetsError::NotALandDeed);
            }
        };

        save_asset_meta(e, token_id, &updated);
        bump_instance(e);
        MetadataUpdate { token_id }.publish(e);
        DeedUpgraded {
            token_id,
            new_keep_level,
        }
        .publish(e);
    }

    /// Authorized conquest transfer used by `realm-core` when a Stronghold changes hands in battle.
    /// Emits standard SEP-50 `Transfer` and `MetadataUpdate` events.
    pub fn game_transfer_deed(
        e: &Env,
        caller: Address,
        from: Address,
        to: Address,
        token_id: u32,
    ) {
        require_authorized_minter(e, &caller);
        let current_owner = Base::owner_of(e, token_id);
        if current_owner != from {
            panic_with_error!(e, RealmAssetsError::InvalidOwner);
        }
        Base::update(e, Some(&from), Some(&to), token_id);
        emit_transfer(e, &from, &to, token_id);
        MetadataUpdate { token_id }.publish(e);
        bump_instance(e);
    }

    /// Returns on-chain metadata for a Land Deed or Dungeon Relic.
    pub fn get_asset_metadata(e: &Env, token_id: u32) -> AssetMetadata {
        let key = DataKey::AssetMeta(token_id);
        let meta: AssetMetadata = e
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(e, RealmAssetsError::MetadataNotFound));
        e.storage()
            .persistent()
            .extend_ttl(&key, OWNER_TTL_THRESHOLD, OWNER_EXTEND_AMOUNT);
        meta
    }
}

#[contractimpl(contracttrait)]
impl NonFungibleToken for RealmAssets {
    type ContractType = Compose<(Base,)>;

    fn transfer(e: &Env, from: Address, to: Address, token_id: u32) {
        Self::ContractType::transfer(e, &from, &to, token_id);
        MetadataUpdate { token_id }.publish(e);
    }

    fn transfer_from(e: &Env, spender: Address, from: Address, to: Address, token_id: u32) {
        Self::ContractType::transfer_from(e, &spender, &from, &to, token_id);
        MetadataUpdate { token_id }.publish(e);
    }
}

#[contractimpl(contracttrait)]
impl NonFungibleBurnable for RealmAssets {
    fn burn(e: &Env, from: Address, token_id: u32) {
        <Self as NonFungibleToken>::ContractType::burn(e, &from, token_id);
        e.storage().persistent().remove(&DataKey::AssetMeta(token_id));
    }

    fn burn_from(e: &Env, spender: Address, from: Address, token_id: u32) {
        <Self as NonFungibleToken>::ContractType::burn_from(e, &spender, &from, token_id);
        e.storage().persistent().remove(&DataKey::AssetMeta(token_id));
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, Env};

    #[test]
    fn test_sep50_deeds_and_relics_lifecycle() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let core = Address::generate(&env);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);

        let contract_id = env.register(
            RealmAssets,
            (&admin, String::from_str(&env, "https://hexanddagger.game/meta/")),
        );
        let client = RealmAssetsClient::new(&env, &contract_id);

        assert_eq!(client.name(), String::from_str(&env, "Hex & Dagger Assets"));
        assert_eq!(client.symbol(), String::from_str(&env, "HXD"));

        client.set_minter(&core, &true);

        // Mint Land Deed
        let deed_id = client.mint_land_deed(&core, &alice, &1, &3, &4, &2, &1);
        assert_eq!(deed_id, 10_305);
        assert_eq!(client.owner_of(&deed_id), alice);
        assert_eq!(client.balance(&alice), 1);
        assert_eq!(
            client.token_uri(&deed_id),
            String::from_str(&env, "https://hexanddagger.game/meta/10305")
        );
        assert_eq!(
            client.get_asset_metadata(&deed_id),
            AssetMetadata::LandDeed(LandDeedMeta {
                realm_id: 1,
                q: 3,
                r: 4,
                biome: 2,
                keep_level: 1,
            })
        );

        // Upgrade deed level
        client.update_deed_level(&core, &deed_id, &3);
        assert_eq!(
            client.get_asset_metadata(&deed_id),
            AssetMetadata::LandDeed(LandDeedMeta {
                realm_id: 1,
                q: 3,
                r: 4,
                biome: 2,
                keep_level: 3,
            })
        );

        // Conquest transfer via realm-core
        client.game_transfer_deed(&core, &alice, &bob, &deed_id);
        assert_eq!(client.owner_of(&deed_id), bob);
        assert_eq!(client.balance(&alice), 0);
        assert_eq!(client.balance(&bob), 1);

        // Standard SEP-50 approve + transfer_from
        let exp = env.ledger().sequence() + 50;
        client.approve(&bob, &alice, &deed_id, &exp);
        assert_eq!(client.get_approved(&deed_id), Some(alice.clone()));
        client.transfer_from(&alice, &bob, &alice, &deed_id);
        assert_eq!(client.owner_of(&deed_id), alice);

        // Mint Dungeon Relic & burn it
        let relic_id = 0x8000_0001u32;
        client.mint_relic(&core, &bob, &relic_id, &2, &25, &4);
        assert_eq!(client.owner_of(&relic_id), bob);
        assert_eq!(
            client.get_asset_metadata(&relic_id),
            AssetMetadata::Relic(RelicMeta {
                relic_kind: 2,
                power_bonus: 25,
                rarity: 4,
            })
        );

        client.burn(&bob, &relic_id);
        assert_eq!(client.balance(&bob), 0);
    }
}
