#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, MuxedAddress, String,
};
use stellar_tokens::fungible::{
    burnable::FungibleBurnable, Base, Compose, FungibleToken, INSTANCE_EXTEND_AMOUNT,
    INSTANCE_TTL_THRESHOLD,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RealmGoldError {
    NotAuthorized = 1,
    AdminNotSet = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Minter(Address),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MinterUpdated {
    #[topic]
    pub minter: Address,
    pub allowed: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferred {
    #[topic]
    pub old_admin: Address,
    #[topic]
    pub new_admin: Address,
}

#[contract]
pub struct RealmGold;

fn read_admin(e: &Env) -> Address {
    e.storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| panic_with_error!(e, RealmGoldError::AdminNotSet))
}

fn bump_instance(e: &Env) {
    e.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
}

#[contractimpl]
impl RealmGold {
    /// Initializes the SEP-41 RealmGold token (`GLD`, 7 decimals) with an admin.
    /// Uses `Compose<(Base,)>` (no global total-supply counter) for zero-contention parallel mints.
    pub fn __constructor(e: &Env, admin: Address) {
        e.storage().instance().set(&DataKey::Admin, &admin);
        Base::set_metadata(
            e,
            7,
            String::from_str(e, "RealmGold"),
            String::from_str(e, "GLD"),
        );
        bump_instance(e);
    }

    /// Returns the contract admin address.
    pub fn admin(e: &Env) -> Address {
        bump_instance(e);
        read_admin(e)
    }

    /// Transfers contract admin rights to a new address.
    pub fn transfer_admin(e: &Env, new_admin: Address) {
        let old_admin = read_admin(e);
        old_admin.require_auth();
        e.storage().instance().set(&DataKey::Admin, &new_admin);
        bump_instance(e);
        AdminTransferred {
            old_admin,
            new_admin,
        }
        .publish(e);
    }

    /// Authorizes or revokes a minter contract (such as `realm-core`).
    pub fn set_minter(e: &Env, minter: Address, allowed: bool) {
        let admin = read_admin(e);
        admin.require_auth();
        let key = DataKey::Minter(minter.clone());
        if allowed {
            e.storage().persistent().set(&key, &true);
            e.storage()
                .persistent()
                .extend_ttl(&key, INSTANCE_TTL_THRESHOLD, INSTANCE_EXTEND_AMOUNT);
        } else {
            e.storage().persistent().remove(&key);
        }
        bump_instance(e);
        MinterUpdated { minter, allowed }.publish(e);
    }

    /// Checks whether `addr` is an authorized minter.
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

    /// Mints `amount` of RealmGold to `to`. Requires authorization from the admin or an authorized minter.
    pub fn mint(e: &Env, caller: Address, to: Address, amount: i128) {
        caller.require_auth();
        let admin = read_admin(e);
        let authorized = caller == admin
            || e.storage()
                .persistent()
                .get(&DataKey::Minter(caller))
                .unwrap_or(false);
        if !authorized {
            panic_with_error!(e, RealmGoldError::NotAuthorized);
        }
        <Self as FungibleToken>::ContractType::mint(e, &to, amount);
        bump_instance(e);
    }
}

#[contractimpl(contracttrait)]
impl FungibleToken for RealmGold {
    type ContractType = Compose<(Base,)>;
}

#[contractimpl(contracttrait)]
impl FungibleBurnable for RealmGold {}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, Env, MuxedAddress};

    #[test]
    fn test_metadata_mint_transfer_approve_burn() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let core = Address::generate(&env);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);

        let contract_id = env.register(RealmGold, (&admin,));
        let client = RealmGoldClient::new(&env, &contract_id);

        assert_eq!(client.name(), String::from_str(&env, "RealmGold"));
        assert_eq!(client.symbol(), String::from_str(&env, "GLD"));
        assert_eq!(client.decimals(), 7);
        assert_eq!(client.admin(), admin);

        // Authorize realm-core as minter
        client.set_minter(&core, &true);
        assert!(client.is_minter(&core));

        // Mint from authorized minter
        client.mint(&core, &alice, &1_000_0000000);
        assert_eq!(client.balance(&alice), 1_000_0000000);

        // Transfer SEP-41
        client.transfer(&alice, &MuxedAddress::from(bob.clone()), &250_0000000);
        assert_eq!(client.balance(&alice), 750_0000000);
        assert_eq!(client.balance(&bob), 250_0000000);

        // Approve & transfer_from
        let ledger = env.ledger().sequence() + 100;
        client.approve(&bob, &core, &100_0000000, &ledger);
        assert_eq!(client.allowance(&bob, &core), 100_0000000);
        client.transfer_from(&core, &bob, &alice, &60_0000000);
        assert_eq!(client.balance(&alice), 810_0000000);
        assert_eq!(client.balance(&bob), 190_0000000);
        assert_eq!(client.allowance(&bob, &core), 40_0000000);

        // Burn
        client.burn(&alice, &10_0000000);
        assert_eq!(client.balance(&alice), 800_0000000);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #1)")]
    fn test_unauthorized_mint_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let attacker = Address::generate(&env);
        let contract_id = env.register(RealmGold, (&admin,));
        let client = RealmGoldClient::new(&env, &contract_id);

        client.mint(&attacker, &attacker, &500);
    }
}
