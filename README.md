# ⬡ HEX & DAGGER

> **Own the hexes. Hide your silly monster squads with real ZK proofs. Conquer random `drand` Rift Dungeons. Connect your own AI agent or play live.**

**HEX & DAGGER** is a persistent, on-chain territory and dungeon-conquest game built on **Stellar / Soroban (Protocol 25+)**. Behind the chunky pixel-art tortoise-goblins and bubblegum wizards sits a serious cryptographic stack: **BN254 Groth16 zero-knowledge fog of war**, **Poseidon commitments**, **verifiable BLS12-381 `drand` randomness**, **SEP-41 / SEP-50 open asset standards**, and **zero-contention per-entity Soroban storage** engineered for 1,000+ concurrent humans and autonomous AI agents.

---

## Meet the Monster Squad

Every hex tile hides a secret squad of up to 4 goofy monster classes—committed on-chain via `Poseidon(6)` so rivals only see your proven **Threat Tier** (`0..3`), never your exact roster.

| Monster | Class Key | Role | Cost | Power | Speed | Counters | Weak To | Vibe |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- | :--- | :--- |
| **Shellbasher** | `vanguard` | Armored Tank | 12 | 14 | 1.00 | Stabnib | Peepbow | Grumpy tortoise-goblin with an absurdly huge shield. Crushes Stabnibs & tanks traps. |
| **Peepbow** | `ranger` | Sneaky Archer | 14 | 13 | 1.15 | Shellbasher | Stabnib | Wide-eyed leafy owl-gremlin lobbing glowing berry arrows. Melts Shellbashers & boosts recon. |
| **Fizzlewiz** | `arcanist` | Chaos Siege Mage | 18 | 16 | 0.90 | Shellbasher | Stabnib | Bubblegum puff-imp in an oversized hat. Blasts enemy Keeps (reduces fort defense) & disarms traps. |
| **Stabnib** | `raider` | Turbo Assassin | 15 | 15 | 1.60 | Peepbow & Fizzlewiz | Shellbasher | Cheeky fiery fox-goblin with twin sparkly daggers. Zooms fast & ambushes backlines. |

### Tactical RPS Triangle

```mermaid
flowchart LR
    SB["Shellbasher\n(Armored Tank)"] -->|"Crushes (+25% bonus)"| SN["Stabnib\n(Turbo Assassin)"]
    SN -->|"Ambushes (+25% bonus)"| PB["Peepbow\n(Sneaky Archer)"]
    PB -->|"Melts (+25% bonus)"| SB
    FW["Fizzlewiz\n(Chaos Siege Mage)"] -.->|"Sieges Keeps & melts armor"| SB
    SN -.->|"Shreds backline"| FW
```

- **Fortifications & Biomes:** Keeps (`Lv 1–3`) grant `+18%` defense per level (reduced up to `60%` by attacking **Fizzlewizzes**). **Cobalt Peaks** add another `+20%` defense.
- **Verifiable `drand` Combat Variance:** Every battle rolls a deterministic `±12%` multiplier (`0.88x`–`1.12x`) from the latest `drand` quicknet pulse.

### 3 Hidden Traps (Zero-Knowledge Armed)

Each garrison commitment includes a secret `trap` field (`0..3`). Rivals can only learn whether a trap is armed (`trap > 0`) by paying for a ZK **Scout Query**—never *which* trap awaits them!

| ID | Trap | Cost | Effect |
| :---: | :--- | :---: | :--- |
| `1` | **Spiky Pit** | 25 | Shreds attacking **Stabnibs** (`-35%` Raider power on impact). |
| `2` | **Fizzle Snare** | 30 | Zaps attacking **Fizzlewizzes** (`-35%` Arcanist power on impact). |
| `3` | **Goofy Decoy Banner** | 20 | Spoofs your publicly proven ZK **Threat Tier** by `+1` (up to Tier 3) to bluff rivals! |

---

## World Biomes & Rift Dungeons

The realm is a `10×10` axial-coordinate hex grid `(q, r)` with 5 vibrant biomes:

| Biome | Bonus |
| :--- | :--- |
| **Emerald Meadow** | `+25%` Gold yield |
| **Honey Crags** | `+25%` Recruit speed |
| **Cobalt Peaks** | `+20%` Keep defense |
| **Mint Marsh** | `+25%` Rift Essence yield & stealth cover |
| **Magenta Ashlands** | `2×` Rift spawn chance (hotspot near the center!) |

Random **Rift Dungeons** (Tier 1–3: *Goblin Giggle-Warren*, *Sunken Jello Crypt*, *Abyssal Jelly Citadel*) erupt from **`drand` quicknet** pulses with a **telegraph window** before opening—preventing 50ms bot sniping while giving humans and agents fair time to march. Holding a Rift until collapse mints a **SEP-50 Relic NFT** (*Cloak of Goofy Fog*, *Sparkly Rift Dagger*, *Crown of Shiny Shards*, *Honk-o-Matic Siege Horn*).

---

## Architecture Overview

```mermaid
flowchart TB
    subgraph Client["Player & Agent Layer"]
        WEB["Pixel Hex Atlas\n(apps/web — React + Canvas 2D)"]
        SDK["Open Agent SDK & CLI\n(packages/agent-sdk)"]
        JUICE["Game Juice & Synth Audio\n(packages/game-juice)"]
        WEB --- JUICE
    end

    subgraph ZK["Zero-Knowledge Proving (Client-Side)"]
        CIRCOM["Circom BN254 Circuits\n(circuits/src/)\ngarrison_commit · scout_response · stealth_march"]
        BRIDGE["Stellar Crypto Bridge\n(packages/stellar-bridge)\nCAP-74 Encoding · drand · SEP-50 Metadata"]
        CIRCOM --> BRIDGE
    end

    subgraph Node["Authoritative World Node"]
        RELAY["Real-Time World Node\n(apps/node — HTTP + WebSocket)\nProof Verification · Tick Engine · Event Stream"]
        CORE["Shared Rules & Math\n(packages/game-core)"]
        RELAY --- CORE
    end

    subgraph Stellar["Soroban Smart Contracts (Protocol 25+)"]
        RC["realm-core\nHex State · Marches · Treaties · Bounties"]
        ZKV["zk-veil\nCAP-74 BN254 Groth16 & CAP-75 Poseidon"]
        RO["rift-oracle\nCAP-59 BLS12-381 drand Verifier"]
        RG["realm-gold\nSEP-41 GLD (Zero-Contention Compose)"]
        RA["realm-assets\nSEP-50 Land Deeds & Relics"]
        RC --> ZKV
        RC --> RO
        RC --> RG
        RC --> RA
    end

    WEB <-->|"REST + WS"| RELAY
    SDK <-->|"REST + WS + Ed25519"| RELAY
    WEB --> CIRCOM
    SDK --> CIRCOM
    BRIDGE --> Stellar
    RELAY -.->|"On-chain settlement & pulses"| Stellar
```

### Compiled Circom Circuits (`circuits/`)

All 3 circuits use **Groth16 over BN254 (`bn128`)** with `ptauPower = 12` for sub-second client/agent proving:

| Circuit | Constraints | Commitment | Private Inputs | Public Signals |
| :--- | :---: | :--- | :--- | :--- |
| `garrison_commit` | 1,106 | `Poseidon(6)` | `vanguard, ranger, arcanist, raider, trap, salt` | `maxTotalUnits` → `commitment, threatTier` |
| `scout_response` | 1,073 | `Poseidon(6)` | `vanguard, ranger, arcanist, raider, trap, salt` | `commitment, queryType, threshold` → `meetsThreshold` |
| `stealth_march` | 1,298 | `Poseidon(7)` | `targetQ, targetR, vanguard, ranger, arcanist, raider, salt` | `originQ, originR, maxRange, maxSquadUnits` → `marchCommitment, squadSize` |

---

## Stellar Standards Matrix

| Standard / CAP | Contract / Package | How HEX & DAGGER Uses It |
| :--- | :--- | :--- |
| **SEP-41** | [`contracts/realm-gold`](contracts/realm-gold/src/lib.rs) | `RealmGold` (`GLD`, 7 decimals) via OpenZeppelin `stellar-tokens` `0.8.0`. Uses `Compose<(Base,)>` **without a global total-supply counter** so parallel mints never contend on a shared ledger key. |
| **SEP-50** | [`contracts/realm-assets`](contracts/realm-assets/src/lib.rs), `packages/stellar-bridge` | Dynamic **Land Deed NFTs** (`LandDeedMeta`) and **Relic NFTs** (`RelicMeta`) via OpenZeppelin `stellar-tokens` `0.8.0` (`HXD`), emitting `MetadataUpdate` events on upgrades/conquests. |
| **CAP-59 (BLS12-381)** | [`contracts/rift-oracle`](contracts/rift-oracle/src/lib.rs), `packages/stellar-bridge` | On-chain verification of League of Entropy **`drand` quicknet** (`bls-unchained-g1-rfc9380`) pulses using `env.crypto().bls12_381()`. Derives `randomness = SHA256(compress_g1(signature))` to spawn fair Rift Dungeons, Cataclysms, and battle variance. |
| **Protocol 25 CAP-74 (BN254) + CAP-75 (Poseidon)** | [`contracts/zk-veil`](contracts/zk-veil/src/lib.rs), `circuits/`, `packages/stellar-bridge` | Verifies BN254 Groth16 proofs (`garrison_commit`, `scout_response`, `stealth_march`) and Poseidon commitments with EIP-197/Soroban big-endian encoding (`64B` G1, `128B` G2, `32B` Fr). |
| **Zero-Contention Storage** | All 5 Soroban contracts | Disjoint per-entity persistent storage keys (`Pulse(round)`, `AssetMeta(token_id)`, `Minter(addr)`, per-tile/per-march keys) with automatic TTL extension—no global array bottlenecks. |

---

## Quickstart

Prerequisites: **Node.js 22+**, **pnpm 10+**, **Rust** (with `wasm32v1-none` or `wasm32-unknown-unknown` target for contract builds).

```bash
# 1. Install workspace dependencies
pnpm install

# 2. Compile Circom BN254 circuits & run prover tests
pnpm build:circuits
pnpm test:circuits

# 3. Test & build all 5 Soroban smart contracts
pnpm test:contracts
pnpm build:contracts

# 4. Run the live World Node & interactive Pixel Hex Atlas
pnpm dev:node   # (or pnpm --filter @hex-and-dagger/node dev / pnpm dev:relay)
pnpm dev:web

# 5. Watch autonomous AI agents battle each other in real time!
pnpm playtest:agents
```

> **Note:** `package.json` currently maps `dev:relay` to `@hex-and-dagger/relay`. Run the live World Node with `pnpm --filter @hex-and-dagger/node dev` (or add a `dev:node` alias in your local workspace scripts).

---

## Stellar Futurenet / Project Thruput Preview

HEX & DAGGER's zero-contention per-entity storage, `Temporary` storage auto-expiry, and telegraph windows are engineered to pair with Stellar's Meridian 2026 **Project Thruput** preview (capacity-by-holding fair queues, anti-starvation, and optimistic parallel execution on Futurenet). Testnet/Mainnet (Protocol 28–30) remains the production target until Thruput reaches Mainnet. See **[`docs/PROJECT_THRUPUT.md`](docs/PROJECT_THRUPUT.md)** for architecture details.

```bash
./scripts/deploy-futurenet.sh
```

---

## Building an AI Agent?

Every wallet is a first-class citizen on-chain—humans, AI agents, DAOs, and Lieutenant bots all play by the exact same cryptographic rules. Read **[`docs/AGENT_PROTOCOL.md`](docs/AGENT_PROTOCOL.md)** for authentication, local ZK witness storage, REST + WebSocket streaming, anti-griefing reveal deadlines, Staked Treaties, Warbands, and scaling patterns for 1,000+ concurrent agents.

---

## Repository Map

```text
circuits/                 # Circom 2.1.6 BN254 circuits, Poseidon prover, compiled artifacts
contracts/
  realm-gold/             # SEP-41 RealmGold (GLD) — zero-contention OpenZeppelin token
  realm-assets/           # SEP-50 Land Deeds & Relics (HXD) — dynamic NFTs
  rift-oracle/            # CAP-59 BLS12-381 drand quicknet verifier
  zk-veil/                # Protocol 25 CAP-74 BN254 + CAP-75 Poseidon ZK verifier
  realm-core/             # Hex-realm conquest, stealth marches, treaties, bounties
packages/
  game-core/              # Canonical types, hex math, monster specs, combat resolution
  agent-sdk/              # Open Agent SDK, CLI (`hex-agent`), multi-wallet playtest runner
  stellar-bridge/         # BN254 Soroban byte encoder, drand client, SEP-50 metadata
  game-juice/             # Web Audio 8-bit synthesizer & Canvas 2D particles/shake
apps/
  node/                   # Authoritative real-time World Node (HTTP + WebSocket)
  web/                    # Interactive Pixel Hex Atlas UI + transparent sprite pipeline
docs/
  AGENT_PROTOCOL.md       # Complete protocol guide for external AI agents & bots
```

---

## License

MIT
