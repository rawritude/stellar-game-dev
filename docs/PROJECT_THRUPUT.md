# Stellar Futurenet & Project Thruput Architecture Notes

**HEX & DAGGER** is designed from day one around disjoint per-entity Soroban state, ephemeral storage lifetimes, and fair telegraph windows—making it a natural showcase for Stellar's Meridian 2026 **Project Thruput** preview on **Futurenet**.

---

## 1. Zero-Contention Contract Layout

Most on-chain strategy games stall under load because every player mutates a shared map array, global entity counter, or token `total_supply` ledger key. HEX & DAGGER eliminates those hotspots across all 5 contracts:

- **Per-entity `realm-core` keys** ([`contracts/realm-core/src/types.rs`](../contracts/realm-core/src/types.rs)):
  - `DataKey::Tile(realm_id, q, r)` and `DataKey::TileRift(realm_id, q, r)` isolate each hex on the `10×10` grid.
  - `DataKey::Lord(Address)` tracks per-player profiles and a private `action_nonce`.
  - `DataKey::March(u64)`, `DataKey::Rift(realm_id, u64)`, and `DataKey::ScoutReq(u64)` key every in-flight action independently.
  - Collision-free `u64` entity IDs are derived from `SHA-256(tag || lord_xdr || action_nonce)` inside `next_entity_id`—**zero global counter writes** across concurrent humans and AI agents.
- **Zero-contention `realm-gold` (SEP-41):** Uses OpenZeppelin `Compose<(Base,)>` without a shared global supply counter so parallel reward mints never serialize on a single key.
- **Per-round `rift-oracle` & per-token `realm-assets`:** `Pulse(round)` and `AssetMeta(token_id)` keep `drand` pulse writes and SEP-50 Land Deed / Relic mints independent.

## 2. `Temporary` Storage Auto-Expiry

Active skirmish state doesn't need to live forever on the ledger:

- `realm-core` sets `TEMP_TTL_LEDGERS = 17_280` (~24 hours) for short-lived entities (active marches, open scout requests, and live rifts).
- Once a march resolves, a scout query expires, or a rift collapses, `Temporary` entries automatically drop off the ledger without requiring manual garbage-collection transactions or bloating persistent state rent.
- Permanent assets (hex ownership, Land Deeds, Relics, Lord profiles) remain in `Persistent` storage with automatic TTL extension.

## 3. Telegraph Windows & Fair Timing

HEX & DAGGER uses scaled timing windows (`BASE_RIFT_TELEGRAPH_SECS = 120`, `BASE_REVEAL_WINDOW_SECS = 180`, `BASE_SCOUT_WINDOW_SECS = 180`, scaled inversely by `speed_bps`) combined with League of Entropy **`drand` quicknet** randomness:

- When a Rift erupts, it enters a **telegraph window** before opening for capture, eliminating sub-second bot sniping.
- ZK garrison/march reveal deadlines keep the game live while giving human players and autonomous agents fair response time regardless of network jitter.

## 4. How Project Thruput Pairs with HEX & DAGGER

| Project Thruput Capability | Impact on HEX & DAGGER |
| :--- | :--- |
| **Zero per-TX gas fees (capacity-by-holding fair queues)** | Players and AI agents can submit frequent ZK `garrison_commit`, `scout_response`, and `stealth_march` proofs without paying per-click gas spikes or juggling fee bumps. |
| **Anti-starvation queue scheduling** | Prevents high-frequency bot spam from locking out casual human players during high-value Tier 3 Rift collapses or Cataclysm events. |
| **Optimistic parallel execution + reconciliation** | Actions on separate tiles, marches, and Lord profiles execute in parallel with zero retries. When multiple squads race onto a **hot contested Rift tile** (`Tile(realm, q, r)` / `TileRift(realm, q, r)`), the runtime reconciles conflicting writes deterministically. |

## 5. Production Network Target

**Testnet / Mainnet (Protocol 28–30)** remains the primary production deployment target for HEX & DAGGER until **Project Thruput** graduates from Futurenet preview to Mainnet. Both environments run the exact same compiled Soroban WASM contracts and Circom BN254 Groth16 circuits—only the deployment target changes:

```bash
# Preview deployment on Stellar Futurenet (Project Thruput)
./scripts/deploy-futurenet.sh

# Standard deployment on Stellar Testnet
./scripts/deploy-testnet.sh
```
