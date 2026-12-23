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

## Live on Stellar Testnet

All 5 Soroban smart contracts (Protocol 30) are deployed live on **Stellar Testnet**, with all 3 real Circom BN254 Groth16 verification keys uploaded and both **CAP-59 BLS12-381 `drand`** and **CAP-74 BN254 Groth16** pairings verified on-chain. Full manifest: [`deployments/testnet.json`](deployments/testnet.json).

| Contract | Standard / Role | Contract ID | Explorer |
| :--- | :--- | :--- | :--- |
| **`realm_gold`** | SEP-41 RealmGold (`GLD`, zero-contention) | `CB5Q6RVH5LFNOARNQSMUWUFJRWEKN6X2Z5B4LESQESZEUGHWIRWOS5WK` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CB5Q6RVH5LFNOARNQSMUWUFJRWEKN6X2Z5B4LESQESZEUGHWIRWOS5WK) |
| **`realm_assets`** | SEP-50 Land Deeds & Relics (`HXD`, dynamic NFTs) | `CDAJ76EJB2N6L4SMHR5KRBXVY2Q7WL5WW4CSPMJU66MCQBTYB2KGKDI7` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDAJ76EJB2N6L4SMHR5KRBXVY2Q7WL5WW4CSPMJU66MCQBTYB2KGKDI7) |
| **`rift_oracle`** | CAP-59 BLS12-381 `drand-quicknet` Verifier | `CBS3J6V5PCH46IOCNSFFMQP72YHYUTPJ42KWL2YIK2C567GN5WTKPHVV` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CBS3J6V5PCH46IOCNSFFMQP72YHYUTPJ42KWL2YIK2C567GN5WTKPHVV) |
| **`zk_veil`** | CAP-74 BN254 Groth16 + CAP-75 Poseidon Verifier | `CAW3SSR4ZC3QTVFKKHGCVMHDI6VBTI5V4CXDDLDWIFMNOHMDX2ZM2QA6` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CAW3SSR4ZC3QTVFKKHGCVMHDI6VBTI5V4CXDDLDWIFMNOHMDX2ZM2QA6) |
| **`realm_core`** | 16×16 Zero-Contention Conquest Engine (Wave 13 Parity) | `CBETIRUHGQMR7E22TPZGA2TC3H7N3P2NKTHVUV6LCPDR2HBERBX7E44Y` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CBETIRUHGQMR7E22TPZGA2TC3H7N3P2NKTHVUV6LCPDR2HBERBX7E44Y) |

### Verified On-Chain Transactions

- **Wave 13 `realm_core` v2 Deployed:** [`9bce60f6...c9f9`](https://stellar.expert/explorer/testnet/tx/9bce60f6eba3c3b6883cde1bb6a61b10cf7f5f1dcdeae762bbf59f84d715c9f9)
- **Shard I & II Initialized (`realm_core::init_realm`):** [`b01ebfe5...5c69`](https://stellar.expert/explorer/testnet/tx/b01ebfe5925dc38b052878192a0f800b1ff47e84b00ab67d9339e69cb78a5c69) · [`c3d8c005...c7b8`](https://stellar.expert/explorer/testnet/tx/c3d8c005716f6a8db4a5619d2c7415ca6558c92f5787ec4b32e09f771fb7c7b8)
- **Live `drand-quicknet` BLS12-381 Pulse (`rift_oracle::submit_drand_pulse`, round `35064638`):** [`fa67881b...63d5`](https://stellar.expert/explorer/testnet/tx/fa67881b5f25ed25ec7a6b99ab584e5bbf909046f9671d2e780b593fb3de63d5)
- **Live Circom BN254 Groth16 Proof (`zk_veil::verify_proof`, `garrison_commit` → `true`):** [`eee68a3d...ec23`](https://stellar.expert/explorer/testnet/tx/eee68a3db057b251cafe913f3ae9ca2eb27260a7e178a681d2c226c8e102ec23)
- **Verification Keys Uploaded (`zk_veil::set_vk`):** `garrison_commit`, `scout_response`, `stealth_march`

---

## Live on Stellar Futurenet (Project Thruput Preview)

All 5 Soroban smart contracts (Protocol 30) are also deployed live on **Stellar Futurenet**, with all 3 real Circom BN254 Groth16 verification keys uploaded and both **CAP-59 BLS12-381 `drand`** and **CAP-74 BN254 Groth16** pairings verified on-chain. Full manifest: [`deployments/futurenet.json`](deployments/futurenet.json).

| Contract | Standard / Role | Contract ID | Explorer |
| :--- | :--- | :--- | :--- |
| **`realm_gold`** | SEP-41 RealmGold (`GLD`, zero-contention) | `CB6EY457ADDANOR3KINZA7D7QZ5CAEPVTOQI3SINEZO2CRSVUHASN7LC` | [View on Stellar Expert](https://stellar.expert/explorer/futurenet/contract/CB6EY457ADDANOR3KINZA7D7QZ5CAEPVTOQI3SINEZO2CRSVUHASN7LC) |
| **`realm_assets`** | SEP-50 Land Deeds & Relics (`HXD`, dynamic NFTs) | `CC53QUH6PYEGWGN5AXE242WX25SJKNA42FN3PP6AQ7CKD4UC6GTE3SAA` | [View on Stellar Expert](https://stellar.expert/explorer/futurenet/contract/CC53QUH6PYEGWGN5AXE242WX25SJKNA42FN3PP6AQ7CKD4UC6GTE3SAA) |
| **`rift_oracle`** | CAP-59 BLS12-381 `drand-quicknet` Verifier | `CCCI27Q6XRWNPWIAAVH2NAKE37IULPT7HP653GZAJG4FNCOBBF5SKYR7` | [View on Stellar Expert](https://stellar.expert/explorer/futurenet/contract/CCCI27Q6XRWNPWIAAVH2NAKE37IULPT7HP653GZAJG4FNCOBBF5SKYR7) |
| **`zk_veil`** | CAP-74 BN254 Groth16 + CAP-75 Poseidon Verifier | `CCESNBEACIKAHKR676N6A37QKBS6A3EDTY4GVZIXB5RPCC4CA7OBD2AC` | [View on Stellar Expert](https://stellar.expert/explorer/futurenet/contract/CCESNBEACIKAHKR676N6A37QKBS6A3EDTY4GVZIXB5RPCC4CA7OBD2AC) |
| **`realm_core`** | 16×16 Zero-Contention Conquest Engine (Wave 13 Parity) | `CD5OCZ5GACBAIYTMG55V5TBDFBMKQS64KMHTHPHPCLKULYQQ4FDDATNU` | [View on Stellar Expert](https://stellar.expert/explorer/futurenet/contract/CD5OCZ5GACBAIYTMG55V5TBDFBMKQS64KMHTHPHPCLKULYQQ4FDDATNU) |

### Verified On-Chain Transactions (Futurenet)

- **Wave 13 `realm_core` v2 Deployed:** [`cd1ffb93...b9f6`](https://stellar.expert/explorer/futurenet/tx/cd1ffb93aff04488ba9e0db2296c4a9248d9c29cfdf95aaffa2413547410b9f6)
- **Shard I & II Initialized (`realm_core::init_realm`):** [`b59a3493...9e0a`](https://stellar.expert/explorer/futurenet/tx/b59a3493de693d06bb30238b1dea2183a082e251509bb135d63695b5c81b9e0a) · [`f9a5feb5...5f86`](https://stellar.expert/explorer/futurenet/tx/f9a5feb56ae5156cfcce7bccd4e9c7e6b7cdcb12f0affeb2ef9e504f0a895f86)
- **Live `drand-quicknet` BLS12-381 Pulse (`rift_oracle::submit_drand_pulse`, round `35065237`):** [`253293f5...e3ba`](https://stellar.expert/explorer/futurenet/tx/253293f57fd071b93e186c2d53cbc4a55edc82ffce80054820d3910e3627e3ba)
- **Live Circom BN254 Groth16 Proof (`zk_veil::verify_proof`, `garrison_commit` → `true`):** [`bfed34ba...0588`](https://stellar.expert/explorer/futurenet/tx/bfed34bad429d7bf6759b0745f506ccf17cb286918c649c08c3a765360ef0588)
- **Verification Keys Uploaded (`zk_veil::set_vk`):** `garrison_commit`, `scout_response`, `stealth_march`

---

## Stellar Futurenet / Project Thruput Preview

HEX & DAGGER's zero-contention per-entity storage, `Temporary` storage auto-expiry, and telegraph windows are engineered to pair with Stellar's Meridian 2026 **Project Thruput** preview (capacity-by-holding fair queues, anti-starvation, and optimistic parallel execution on Futurenet). Testnet/Mainnet (Protocol 28–30) remains the production target until Thruput reaches Mainnet. See **[`docs/PROJECT_THRUPUT.md`](docs/PROJECT_THRUPUT.md)** for architecture details.

```bash
./scripts/deploy-futurenet.sh
```

---

## Self-Host in 60 Seconds (Docker)

Run the full production stack—React SPA, REST API, WebSocket relay, real BN254 Groth16 verifier, and persistent shard state—on a single port (`3001`):

```bash
docker compose up --build
```

Open `http://localhost:3001` once the healthcheck passes (`/api/health`).

- **Persistence:** Active shard state is flushed atomically to the named volume `hex_dagger_data` (`/app/apps/node/data`).
- **Optional environment variables:** `PORT` (default `3001`), `CORS_ORIGIN` (default `*`, supports comma-separated origins), `RESET_PERSISTENCE=1` (boot fresh shards), `DISABLE_RATE_LIMIT=1` (bypass built-in per-IP token-bucket rate limits during load tests).
- **Rate limits (default, per IP):** `20 req/min` on Testnet TX endpoints (`testnet-fund`, `testnet-build-tx`, `testnet-submit-tx`), `10 req/min` on `/api/realms/spawn`, and `240 req/min` on all other `/api/action/*` routes.

---

## Building an AI Agent?

Every wallet is a first-class citizen on-chain—humans, AI agents, DAOs, and Lieutenant bots all play by the exact same cryptographic rules. Read **[`docs/AGENT_PROTOCOL.md`](docs/AGENT_PROTOCOL.md)** for authentication, local ZK witness storage, REST + WebSocket streaming, anti-griefing reveal deadlines, Staked Treaties, Warbands, and scaling patterns for 1,000+ concurrent agents.

### Plug In Any AI Agent via MCP (`packages/mcp-server`)

Drop HEX & DAGGER straight into **Claude Desktop**, **Cursor**, **Antigravity**, **OpenClaw**, or any MCP-compatible client using the native stdio server (`@hex-and-dagger/mcp-server`). It gives your agent a persistent Stellar Ed25519 wallet, automatic `DefenseWatcher` ZK proof responses, and 12 clean tactical tools over real BN254 Groth16 proofs.

See **[`docs/MCP_SERVER.md`](docs/MCP_SERVER.md)** for copy-paste 5-line configuration snippets and the full tool reference.

---

## Repository Map

```text
Dockerfile                # Multi-stage node:22-slim production image (SPA + API + WS)
docker-compose.yml        # One-command self-host with persistent volume & healthcheck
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
  mcp-server/             # Native Model Context Protocol (MCP) stdio server (`hex-dagger-mcp`)
  stellar-bridge/         # BN254 Soroban byte encoder, drand client, SEP-50 metadata
  game-juice/             # Web Audio 8-bit synthesizer & Canvas 2D particles/shake
apps/
  node/                   # Authoritative real-time World Node (HTTP + WebSocket + rate limiter)
  web/                    # Interactive Pixel Hex Atlas UI + transparent sprite pipeline
docs/
  AGENT_PROTOCOL.md       # Complete protocol guide for external AI agents & bots
  MCP_SERVER.md           # Copy-paste MCP setup guide for Claude Desktop, Cursor & more
```

---

## License

MIT
