use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, Symbol};

pub const DEFAULT_GRID_SIZE: u32 = 16;
pub const MAX_GRID_SIZE: u32 = 32;
pub const GRID_SIZE: u32 = DEFAULT_GRID_SIZE;
pub const MAX_ACTIVE_TREATIES: u32 = 16;

/// Structure kinds for `upgrade_structure`.
pub const STRUCT_KEEP: u32 = 0;
pub const STRUCT_BARRACKS: u32 = 1;
pub const STRUCT_WATCHTOWER: u32 = 2;
pub const STRUCT_VAULT: u32 = 3;

/// Trap kinds (matching `circuits/src/garrison_commit.circom`).
pub const TRAP_NONE: u32 = 0;
pub const TRAP_SPIKE_PITS: u32 = 1;
pub const TRAP_ARCANE_SNARE: u32 = 2;
pub const TRAP_DECOY_BANNER: u32 = 3;

/// Cataclysm kinds.
pub const CATACLYSM_NONE: u32 = 0;
pub const CATACLYSM_GOLD_SURGE: u32 = 1;
pub const CATACLYSM_ARCANE_STORM: u32 = 2;
pub const CATACLYSM_SIEGE_FOG: u32 = 3;
pub const CATACLYSM_RIFT_RESONANCE: u32 = 4;

/// Circuit IDs in `zk-veil`.
pub const CIRCUIT_GARRISON_COMMIT: u32 = 0;
pub const CIRCUIT_SCOUT_RESPONSE: u32 = 1;
pub const CIRCUIT_STEALTH_MARCH: u32 = 2;

/// March statuses.
pub const MARCH_IN_TRANSIT: u32 = 0;
pub const MARCH_REVEALED: u32 = 1;
pub const MARCH_RESOLVED: u32 = 2;

/// Economy constants (7 decimals = 10_000_000 per 1 GLD).
pub const ONE_GOLD: i128 = 10_000_000;
pub const CLAIM_BOND_GOLD: i128 = 100 * ONE_GOLD;
pub const UPGRADE_BASE_GOLD: i128 = 35 * ONE_GOLD;
pub const UNIT_RECRUIT_GOLD: i128 = 5 * ONE_GOLD;
pub const SCOUT_FEE_GOLD: i128 = 8 * ONE_GOLD;
pub const SCOUT_DEFENDER_REWARD_GOLD: i128 = 5 * ONE_GOLD;
pub const MIN_TREATY_BOND_GOLD: i128 = 5 * ONE_GOLD;
pub const MAX_TREATY_BOND_GOLD: i128 = 500 * ONE_GOLD;

/// Wave 13 balance, Crown & anti-cheat constants.
pub const MAX_MARCH_RANGE: u32 = 4;
pub const CROWN_ESSENCE_TARGET: u64 = 200;
pub const CROWN_DEEDS_TARGET: u32 = 8;
pub const CROWN_DEEDS_ESSENCE_TARGET: u64 = 120;
pub const RIFT_ESSENCE_CAP_T1: u64 = 45;
pub const RIFT_ESSENCE_CAP_T2: u64 = 85;
pub const RIFT_ESSENCE_CAP_T3: u64 = 140;
pub const MAX_WARBAND_MEMBERS: u32 = 5;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RealmCoreError {
    NotAuthorized = 1,
    NotInitialized = 2,
    RealmAlreadyExists = 3,
    RealmNotFound = 4,
    InvalidCoords = 5,
    TileAlreadyOwned = 6,
    TileNotOwned = 7,
    NotTileOwner = 8,
    InvalidZkProof = 9,
    InvalidStructureKind = 10,
    MaxLevelReached = 11,
    InvalidCount = 12,
    UnitCapExceeded = 13,
    RiftAlreadySpawned = 14,
    RiftNotFound = 15,
    RiftNotReady = 16,
    RiftAlreadyCollapsed = 17,
    NotRiftController = 18,
    InvalidQueryType = 19,
    ScoutReqNotFound = 20,
    ScoutAlreadyAnswered = 21,
    ScoutExpired = 22,
    MarchNotFound = 23,
    InvalidMarchState = 24,
    MarchNotArrived = 25,
    MarchOutOfRange = 26,
    InvalidCommitmentPreimage = 27,
    InvalidTrapKind = 28,
    WarbandNotFound = 29,
    TreatyAlreadyExists = 30,
    TreatyNotFound = 31,
    TreatyNotExpired = 32,
    InvalidAmount = 33,
    BountyNotFound = 34,
    BountyAlreadyClaimed = 35,
    BountyNotEligible = 36,
    CataclysmAlreadyTriggered = 37,
    InvalidSpeed = 38,
    SelfTreatyNotAllowed = 39,
    InsufficientUnits = 40,
    CommitmentAlreadyUsed = 41,
    OathbreakerForbidden = 42,
    WarbandFull = 43,
    RiftAlreadyDelved = 44,
    DelveNotReady = 45,
    TreatyNotPending = 46,
    SeasonAlreadyCrowned = 47,
    TooManyTreaties = 48,
    InvalidGridSize = 49,
    StaleDrandRound = 50,
}

/// Zero-contention per-entity storage keys. No global maps or shared write locks.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Dependencies,
    RealmConfig(u32),
    Tile(u32, u32, u32),
    TileRift(u32, u32, u32),
    Lord(Address),
    Rift(u32, u64),
    March(u64),
    ScoutReq(u64),
    Warband(u64),
    Treaty(Address, Address),
    TreatyPartners(Address),
    Bounty(u64),
    Cataclysm(u32, u64),
    LastRiftRound(u32),
    LastCataclysmRound(u32),
    UsedMarchCommitment(BytesN<32>),
    ScoutIntel(Address, u32, u32, u32),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Dependencies {
    pub gold_token: Address,
    pub assets_nft: Address,
    pub rift_oracle: Address,
    pub zk_veil: Address,
}

/// Groth16 Proof over BN254 (matches `zk-veil::Groth16Proof` XDR layout).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Groth16Proof {
    pub a: BytesN<64>,
    pub b: BytesN<128>,
    pub c: BytesN<64>,
}

/// 4-class RPS army composition:
/// - `shellbasher` (Vanguard) beats `stabnib`
/// - `peepbow` (Ranger) beats `fizzlewiz`
/// - `fizzlewiz` (Arcanist) beats `shellbasher`
/// - `stabnib` (Raider) beats `peepbow`
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Squad {
    pub shellbasher: u32,
    pub peepbow: u32,
    pub fizzlewiz: u32,
    pub stabnib: u32,
}

impl Squad {
    pub fn total(&self) -> u32 {
        self.shellbasher
            .saturating_add(self.peepbow)
            .saturating_add(self.fizzlewiz)
            .saturating_add(self.stabnib)
    }

    pub fn zero() -> Self {
        Self {
            shellbasher: 0,
            peepbow: 0,
            fizzlewiz: 0,
            stabnib: 0,
        }
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RealmConfig {
    pub realm_id: u32,
    pub grid_size: u32,
    /// Speed multiplier in basis points (10_000 = 1x, 60_000 = 6x Blitz).
    pub speed_bps: u32,
    pub seed: BytesN<32>,
    pub created_at: u64,
    pub active_cataclysm: u32,
    pub cataclysm_until: u64,
    pub crown_winner: Option<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TileState {
    pub realm_id: u32,
    pub q: u32,
    pub r: u32,
    pub biome: u32,
    pub owner: Address,
    pub deed_token_id: u32,
    pub keep_level: u32,
    pub barracks_level: u32,
    pub watchtower_level: u32,
    pub vault_level: u32,
    pub garrison_commitment: BytesN<32>,
    pub threat_tier: u32,
    pub available_units: u32,
    pub training_queued: u32,
    pub training_complete_at: u64,
    pub last_harvest_ts: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LordProfile {
    pub lord: Address,
    pub essence: u64,
    pub xp: u64,
    pub tiles_owned: u32,
    pub battles_won: u32,
    pub rifts_claimed: u32,
    pub warband_id: Option<u64>,
    pub oathbreaker: bool,
    /// Per-lord monotonic nonce used to derive collision-free entity IDs without global locks.
    pub action_nonce: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RiftState {
    pub realm_id: u32,
    pub rift_id: u64,
    pub q: u32,
    pub r: u32,
    pub tier: u32,
    pub guardians: Squad,
    pub spawned_at: u64,
    pub telegraph_ends_at: u64,
    pub collapse_at: u64,
    pub essence_pool: u64,
    pub controller: Option<Address>,
    pub collapsed: bool,
    pub claimed_at: u64,
    pub delved: bool,
    pub relic_empowered: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarchState {
    pub march_id: u64,
    pub realm_id: u32,
    pub attacker: Address,
    pub from_q: u32,
    pub from_r: u32,
    pub march_commitment: BytesN<32>,
    pub squad_size: u32,
    pub max_range: u32,
    pub departed_at: u64,
    pub arrival_at: u64,
    pub status: u32,
    pub target_q: u32,
    pub target_r: u32,
    pub revealed_squad: Squad,
    pub reveal_deadline: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScoutRequest {
    pub req_id: u64,
    pub realm_id: u32,
    pub q: u32,
    pub r: u32,
    pub attacker: Address,
    pub defender: Address,
    pub commitment: BytesN<32>,
    pub query_type: u32,
    pub threshold: u32,
    pub fee_escrow: i128,
    pub deadline: u64,
    pub answered: bool,
    pub meets_threshold: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WarbandState {
    pub warband_id: u64,
    pub name: Symbol,
    pub leader: Address,
    pub member_count: u32,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreatyState {
    pub party_a: Address,
    pub party_b: Address,
    pub bond_amount: i128,
    pub signed_at: u64,
    pub expires_at: u64,
    pub active: bool,
    pub pending: bool,
    pub proposer: Option<Address>,
    pub broken_by: Option<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BountyState {
    pub bounty_id: u64,
    pub poster: Address,
    pub realm_id: u32,
    pub target_q: u32,
    pub target_r: u32,
    pub target_lord: Address,
    pub reward_amount: i128,
    pub expires_at: u64,
    pub claimed: bool,
    pub claimant: Option<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarvestResult {
    pub gold_minted: i128,
    pub essence_gained: u64,
    pub upkeep_deducted: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CataclysmOutcome {
    pub realm_id: u32,
    pub drand_round: u64,
    pub kind: u32,
    pub active_until: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BattleOutcome {
    pub march_id: u64,
    pub attacker_won: bool,
    pub is_rift_battle: bool,
    pub defender_routed: bool,
    pub attacker_score: u64,
    pub defender_score: u64,
    pub attacker_crit: bool,
    pub defender_crit: bool,
    pub deed_transferred: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelicAward {
    pub token_id: u32,
    pub relic_kind: u32,
    pub power_bonus: u32,
    pub rarity: u32,
    pub essence_burst: u64,
    pub gold_bonus: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelveOutcome {
    pub rift_id: u64,
    pub choice: u32,
    pub success: bool,
    pub essence_gained: u64,
    pub gold_minted: i128,
    pub units_lost: u32,
    pub relic_empowered: bool,
    pub new_collapse_at: u64,
}

// ################## STRUCTURED EVENTS ##################

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RealmInitialized {
    #[topic]
    pub realm_id: u32,
    pub speed_bps: u32,
    pub seed: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StrongholdClaimed {
    #[topic]
    pub realm_id: u32,
    #[topic]
    pub lord: Address,
    pub q: u32,
    pub r: u32,
    pub deed_token_id: u32,
    pub threat_tier: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StructureUpgraded {
    #[topic]
    pub realm_id: u32,
    #[topic]
    pub lord: Address,
    pub q: u32,
    pub r: u32,
    pub structure_kind: u32,
    pub new_level: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnitsRecruited {
    #[topic]
    pub realm_id: u32,
    #[topic]
    pub lord: Address,
    pub q: u32,
    pub r: u32,
    pub count: u32,
    pub complete_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TileHarvested {
    #[topic]
    pub realm_id: u32,
    #[topic]
    pub lord: Address,
    pub q: u32,
    pub r: u32,
    pub gold_minted: i128,
    pub essence_gained: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GarrisonCommitted {
    #[topic]
    pub realm_id: u32,
    #[topic]
    pub lord: Address,
    pub q: u32,
    pub r: u32,
    pub commitment: BytesN<32>,
    pub threat_tier: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RiftSpawned {
    #[topic]
    pub realm_id: u32,
    #[topic]
    pub rift_id: u64,
    pub q: u32,
    pub r: u32,
    pub tier: u32,
    pub telegraph_ends_at: u64,
    pub collapse_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CataclysmTriggered {
    #[topic]
    pub realm_id: u32,
    #[topic]
    pub drand_round: u64,
    pub kind: u32,
    pub active_until: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScoutRequested {
    #[topic]
    pub req_id: u64,
    #[topic]
    pub attacker: Address,
    pub defender: Address,
    pub query_type: u32,
    pub threshold: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScoutResponded {
    #[topic]
    pub req_id: u64,
    #[topic]
    pub defender: Address,
    pub meets_threshold: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StealthMarchLaunched {
    #[topic]
    pub march_id: u64,
    #[topic]
    pub attacker: Address,
    pub realm_id: u32,
    pub from_q: u32,
    pub from_r: u32,
    pub squad_size: u32,
    pub arrival_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarchRevealed {
    #[topic]
    pub march_id: u64,
    #[topic]
    pub attacker: Address,
    pub target_q: u32,
    pub target_r: u32,
    pub reveal_deadline: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BattleResolved {
    #[topic]
    pub march_id: u64,
    #[topic]
    pub attacker: Address,
    pub attacker_won: bool,
    pub is_rift_battle: bool,
    pub defender_routed: bool,
    pub deed_transferred: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RiftCollapsed {
    #[topic]
    pub realm_id: u32,
    #[topic]
    pub rift_id: u64,
    pub claimant: Address,
    pub relic_token_id: u32,
    pub rarity: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WarbandCreated {
    #[topic]
    pub warband_id: u64,
    #[topic]
    pub leader: Address,
    pub name: Symbol,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WarbandJoined {
    #[topic]
    pub warband_id: u64,
    #[topic]
    pub member: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreatySigned {
    #[topic]
    pub party_a: Address,
    #[topic]
    pub party_b: Address,
    pub bond_amount: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OathBroken {
    #[topic]
    pub breaker: Address,
    #[topic]
    pub victim: Address,
    pub slashed_bond: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BountyPosted {
    #[topic]
    pub bounty_id: u64,
    #[topic]
    pub poster: Address,
    pub target_lord: Address,
    pub reward_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BountyClaimed {
    #[topic]
    pub bounty_id: u64,
    #[topic]
    pub claimant: Address,
    pub reward_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BountyCancelled {
    #[topic]
    pub bounty_id: u64,
    #[topic]
    pub poster: Address,
    pub reward_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreatyProposed {
    #[topic]
    pub proposer: Address,
    #[topic]
    pub partner: Address,
    pub bond_amount: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreatyDeclined {
    #[topic]
    pub caller: Address,
    pub party_a: Address,
    pub party_b: Address,
    pub refunded_to: Address,
    pub bond_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RiftDelved {
    #[topic]
    pub realm_id: u32,
    #[topic]
    pub rift_id: u64,
    pub claimer: Address,
    pub choice: u32,
    pub success: bool,
    pub essence_gained: u64,
    pub gold_minted: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrownClaimed {
    #[topic]
    pub realm_id: u32,
    #[topic]
    pub winner: Address,
    pub essence: u64,
    pub tiles_owned: u32,
}
