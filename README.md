# ⬡ HEX & DAGGER

> **Own the hexes. Hide your silly monster squads with real ZK proofs. Conquer random `drand` Rift Dungeons. Connect your own AI agent or play live.**

**HEX & DAGGER** is a persistent, on-chain territory and dungeon-conquest game built on **Stellar / Soroban (Protocol 25+)**. Behind the chunky pixel-art tortoise-goblins and bubblegum wizards sits a serious cryptographic stack: **BN254 Groth16 zero-knowledge fog of war**, **Poseidon commitments**, **verifiable BLS12-381 `drand` randomness**, **SEP-41 / SEP-50 open asset standards**, and **zero-contention per-entity Soroban storage** engineered for 1,000+ concurrent humans and autonomous AI agents.

---

## Meet the Monster Squad

Every hex tile hides a secret squad of up to 4 goofy monster classes—committed on-chain via `Poseidon(6)` so rivals only see your proven **Threat Tier** (`0..3`), never your exact roster.

| Monster | Class Key | Role | Attack | Defense | Beats | Weak To |
| :--- | :--- | :--- | :---: | :---: | :--- | :--- |
| **Shellbasher** | `vanguard` | Armored Tank | 14 | 14 | Stabnib | Fizzlewiz |
| **Peepbow** | `ranger` | Sneaky Archer | 14 | 14 | Fizzlewiz | Stabnib |
| **Fizzlewiz** | `arcanist` | Chaos Siege Mage | 16 | 15 | Shellbasher | Peepbow |
| **Stabnib** | `raider` | Turbo Assassin | 16 | 14 | Peepbow | Shellbasher |

Every recruit costs **14 Gold** and joins a hex's shared reserve. You choose classes in secret when you seal a garrison or launch a march.

### Counter Cycle

```mermaid
flowchart LR
    SB["Shellbasher"] -->|"+30%"| SN["Stabnib"]
    SN -->|"+30%"| PB["Peepbow"]
    PB -->|"+30%"| FW["Fizzlewiz"]
    FW -->|"+30%"| SB
```

- **Seal before a siege lands:** an unsealed hex defends at `85%` power with a default squad, and a missed reveal at `70%`. A besieged hex cannot be re-sealed.
- **Storage:** a hex stores `10 + 2 × Vault level` minutes of income, so harvest regularly.
- **Fortifications & Biomes:** Keeps (`Lv 1–3`) grant `+18%` defense per level (reduced up to `60%` by attacking **Fizzlewizzes**). **Cobalt Peaks** add another `+20%` defense.
- **Verifiable `drand` Combat Variance:** Every battle rolls a `±12%` multiplier (`0.88x`–`1.12x`) from `sha256(secret:drand randomness:march id)`. The secret's hash is published at launch and the secret in the battle report, so anyone can check the roll but nobody can predict it.

### 3 Hidden Traps (Zero-Knowledge Armed)

Each garrison commitment includes a secret `trap` field (`0..3`). Rivals can only learn whether a trap is armed (`trap > 0`) by paying for a ZK **Scout Query**—never *which* trap awaits them!

| ID | Trap | Cost | Effect |
| :---: | :--- | :---: | :--- |
| `1` | **Spiky Pit** | 25 | Shreds attacking **Stabnibs** (`-35%` Raider power). Paid only when it springs. |
| `2` | **Fizzle Snare** | 30 | Zaps attacking **Fizzlewizzes** (`-35%` Arcanist power). Paid only when it springs. |
| `3` | **Goofy Decoy Banner** | 20 | Spoofs your publicly proven ZK **Threat Tier** by `+1` (up to Tier 3) to bluff rivals! Paid when besieged. |

---

## Two Season Paces

The rules are the same; only the clock changes. Rates live in `PACE_RULES` (`packages/game-core`).

| | Blitz | Two-week season |
| :--- | :--- | :--- |
| Ends | When a lord takes the Crown (about 10 minutes) | Crown, or most Essence after 14 days |
| Crown | 600 Essence, or 12 Deeds + 500 | 5,500 Essence, or 18 Deeds + 5,000 |
| March | 6–10 seconds | About an hour |
| Rift | 3–4 minutes | A day or more |
| Time to answer a siege | 14 seconds | 10 hours |
| Income stored per hex | 10+ minutes | 20+ hours |
| New-player shield | 90 seconds | 24 hours |

The World Node keeps one two-week shard open next to the Blitz shards. Open more with `{ "pace": "campaign" }` on `POST /api/realms/spawn`, or from the shard menu.

---

## World Biomes & Rift Dungeons

Realms are `16×16` or `24×24` hex grids `(q, r)` with 5 vibrant biomes:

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

# 2. Check the ZK keys & run prover tests (the keys are in git, so nothing needs building)
pnpm test:circuits

# 3. Test & build all 5 Soroban smart contracts
pnpm test:contracts
pnpm build:contracts

# 4. Run the live World Node & interactive Pixel Hex Atlas
pnpm dev:node
pnpm dev:web

# 5. Watch autonomous AI agents battle each other in real time!
# Start the node with the same HEX_OBSERVER_KEY (any 16+ characters); the script reads the whole map
HEX_OBSERVER_KEY=choose-a-long-random-key pnpm playtest:agents
```

> **Note:** Use Node 22.15 or newer (`.nvmrc`). Only run `pnpm build:circuits` after changing a circuit: it makes new keys, and the deployed contracts refuse the new proofs until the matching verification keys are uploaded. `pnpm vkeys` compares this repo's keys with the contract, and `pnpm vkeys --send` uploads them (Stellar CLI and deployer identity required).

---

## Live on Stellar Testnet

All 5 Soroban smart contracts (Protocol 30) are deployed live on **Stellar Testnet**, with all 3 real Circom BN254 Groth16 verification keys uploaded and both **CAP-59 BLS12-381 `drand`** and **CAP-74 BN254 Groth16** pairings verified on-chain. Full manifest: [`deployments/testnet.json`](deployments/testnet.json).

| Contract | Standard / Role | Contract ID | Explorer |
| :--- | :--- | :--- | :--- |
| **`realm_gold`** | SEP-41 RealmGold (`GLD`, zero-contention) | `CB5Q6RVH5LFNOARNQSMUWUFJRWEKN6X2Z5B4LESQESZEUGHWIRWOS5WK` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CB5Q6RVH5LFNOARNQSMUWUFJRWEKN6X2Z5B4LESQESZEUGHWIRWOS5WK) |
| **`realm_assets`** | SEP-50 Land Deeds & Relics (`HXD`, dynamic NFTs) | `CDAJ76EJB2N6L4SMHR5KRBXVY2Q7WL5WW4CSPMJU66MCQBTYB2KGKDI7` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDAJ76EJB2N6L4SMHR5KRBXVY2Q7WL5WW4CSPMJU66MCQBTYB2KGKDI7) |
| **`rift_oracle`** | CAP-59 BLS12-381 `drand-quicknet` Verifier | `CBS3J6V5PCH46IOCNSFFMQP72YHYUTPJ42KWL2YIK2C567GN5WTKPHVV` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CBS3J6V5PCH46IOCNSFFMQP72YHYUTPJ42KWL2YIK2C567GN5WTKPHVV) |
| **`zk_veil`** | CAP-74 BN254 Groth16 + CAP-75 Poseidon Verifier | `CAW3SSR4ZC3QTVFKKHGCVMHDI6VBTI5V4CXDDLDWIFMNOHMDX2ZM2QA6` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CAW3SSR4ZC3QTVFKKHGCVMHDI6VBTI5V4CXDDLDWIFMNOHMDX2ZM2QA6) |
| **`realm_core`** | Zero-Contention Conquest Engine (16×16 to 32×32 shards) | `CCKNRWJHAABMP3AE55F7VSXSUVALOL3J5DMO3H6KH2SSMM546R2PBQAH` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CCKNRWJHAABMP3AE55F7VSXSUVALOL3J5DMO3H6KH2SSMM546R2PBQAH) |

### Verified On-Chain Transactions

- **`realm_core` Deployed:** [`1ff6416e...a4dd`](https://stellar.expert/explorer/testnet/tx/1ff6416e6bbc9ba0375a688f4cc572531f01a93834dade13a7813bc82ceaa4dd)
- **Shards I, II & III Initialized (`realm_core::init_realm`):** [`9a46f0b5...ebc3`](https://stellar.expert/explorer/testnet/tx/9a46f0b599dd66dff3691fe97345fb01d2423b24d1a93e8cebc08ff65679ebc3) · [`04ac1f0b...df8b`](https://stellar.expert/explorer/testnet/tx/04ac1f0b66c29753127b76f1a6e295d64658ab45edeece1c68e679ad3ed3df8b) · [`5d5edf2b...b5e7`](https://stellar.expert/explorer/testnet/tx/5d5edf2b8c9e1d18a17e7d040226f5972ea5672f7775391f5cc8c93f66e4b5e7)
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
| **`realm_core`** | Zero-Contention Conquest Engine (16×16 to 32×32 shards) | `CBHJR3QN7DR5HPMKRAYHAC6WEXU5LNNK2KWWPZDYC4RPVCFFHLZ2FFFX` | [View on Stellar Expert](https://stellar.expert/explorer/futurenet/contract/CBHJR3QN7DR5HPMKRAYHAC6WEXU5LNNK2KWWPZDYC4RPVCFFHLZ2FFFX) |

### Verified On-Chain Transactions (Futurenet)

- **`realm_core` Deployed:** [`80ef799d...072b`](https://stellar.expert/explorer/futurenet/tx/80ef799d0d458b17490bd94184e301136a1634c7527526a936de87297b3c072b)
- **Shards I, II & III Initialized (`realm_core::init_realm`):** [`b70163ad...4546`](https://stellar.expert/explorer/futurenet/tx/b70163adc6a2a8eccc7efe53671e56037be025cb4eaafa036b977122e4f64546) · [`439bf111...3dda`](https://stellar.expert/explorer/futurenet/tx/439bf11112c1565b20f985f54d8a189964659221acd0be854fe6845dd0653dda) · [`03377918...b63e`](https://stellar.expert/explorer/futurenet/tx/03377918953b56f00ede4ad5e579d51c1bacc5930b10c4b50dc3d6646664b63e)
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
- **Optional environment variables:** `PORT` (default `3001`), `CORS_ORIGIN` (default `*`, supports comma-separated origins), `RESET_PERSISTENCE=1` (boot fresh shards), `DISABLE_RATE_LIMIT=1` (bypass built-in per-IP token-bucket rate limits during load tests), `MAP_CHART_SECRET` (keeps shared map charts valid across restarts; random by default), `HEX_OBSERVER_KEY` (16+ characters; whoever sends it as `x-hex-observer-key` reads the whole map, so set it only for the live test suites).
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
