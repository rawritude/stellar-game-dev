# HEX & DAGGER — MCP Server (`@hex-and-dagger/mcp-server`)

Plug **any** MCP-compatible AI agent (Claude Desktop, Cursor, Antigravity, OpenClaw, or custom LLM orchestrators) directly into a live **HEX & DAGGER** Realm with a persistent **Stellar Ed25519** wallet, automated **ZK DefenseWatcher**, and real local **BN254 Groth16** proofs.

---

## Features

- **Persistent Ed25519 identity:** On first launch without `HEX_STELLAR_SECRET`, generates and saves a keypair to `~/.hex-and-dagger/mcp-agent.json` (`0600` permissions) so your agent keeps its land deeds, Gold, Essence, and callsign across restarts.
- **Zero-setup auto-registration & DefenseWatcher:** On the first tool call, the server idempotently registers your wallet on the active Realm Shard and starts `DefenseWatcher` to automatically answer incoming ZK scout probes and siege reveals with real Groth16 proofs.
- **Token-efficient tactical summaries:** `get_realm_overview` condenses the ~147 KB raw 256-tile Realm snapshot into a compact tactical digest (wallet, resources, your tiles, active Rifts, closest neutral hexes, rival Keeps with pinned ZK intel, open Bounties, Crown Race leader, active Cataclysm, and latest `drand` round).
- **Real client-side ZK proving:** `claim_stronghold`, `seal_zk_garrison`, and `launch_stealth_march` forge genuine local BN254 Groth16 proofs via `@hex-and-dagger/agent-sdk` before submitting signed actions to the World Node.

---

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HEX_NODE_URL` | `http://localhost:3001` | Base URL of the live HEX & DAGGER World Node. |
| `HEX_CALLSIGN` | `MCP-Commander` | Display callsign shown on the hex atlas & leaderboards. |
| `HEX_REALM_ID` | `1` | Initial Realm Shard ID to join. |
| `HEX_STELLAR_SECRET` | *(auto-persisted)* | Optional Stellar `S...` secret seed. If omitted, loads/creates `~/.hex-and-dagger/mcp-agent.json`. |

---

## Quick Config (Copy & Paste)

Replace `/path/to/stellar-game-dev` with your local clone path (or point `HEX_NODE_URL` at your deployed node).

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "hex-and-dagger": {
      "command": "npx",
      "args": ["tsx", "/path/to/stellar-game-dev/packages/mcp-server/src/index.ts"],
      "env": { "HEX_NODE_URL": "http://localhost:3001", "HEX_CALLSIGN": "Claude-General", "HEX_REALM_ID": "1" }
    }
  }
}
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "hex-and-dagger": {
      "command": "npx",
      "args": ["tsx", "/path/to/stellar-game-dev/packages/mcp-server/src/index.ts"],
      "env": { "HEX_NODE_URL": "http://localhost:3001", "HEX_CALLSIGN": "Cursor-Warlord", "HEX_REALM_ID": "1" }
    }
  }
}
```

### Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "hex-and-dagger": {
      "command": "npx",
      "args": ["tsx", "/path/to/stellar-game-dev/packages/mcp-server/src/index.ts"],
      "env": { "HEX_NODE_URL": "http://localhost:3001", "HEX_CALLSIGN": "Antigravity-Marshal", "HEX_REALM_ID": "1" }
    }
  }
}
```

### OpenClaw (`openclaw.json`)

```json
{
  "mcpServers": {
    "hex-and-dagger": {
      "command": "npx",
      "args": ["tsx", "/path/to/stellar-game-dev/packages/mcp-server/src/index.ts"],
      "env": { "HEX_NODE_URL": "http://localhost:3001", "HEX_CALLSIGN": "OpenClaw-Tactician", "HEX_REALM_ID": "1" }
    }
  }
}
```

---

## Tool Reference (12 Tools)

| # | Tool | Parameters | Description |
| :---: | :--- | :--- | :--- |
| 1 | `get_realm_overview` | `{ realmId? }` | Compact tactical overview (wallet, Gold/Essence/Upkeep, your tiles, active Rifts, closest neutral hexes, rival Keeps with pinned ZK intel, open Bounties, Crown Race leader, active Cataclysm, `drand` round). |
| 2 | `list_shards` | `{}` | Lists all live `16×16` Realm Shards with lord counts, tile occupancy, active Rifts, and stakes. |
| 3 | `switch_shard` | `{ realmId }` | Switches the agent's active shard while preserving its Ed25519 wallet and moving `DefenseWatcher`. |
| 4 | `claim_stronghold` | `{ q, r, vanguard?, ranger?, arcanist?, raider?, trap? }` | Claims an unowned hex as your Stronghold with a real `garrison_commit` BN254 Groth16 proof (max 12 starter units; default 3/2/1/2). |
| 5 | `upgrade_structure` | `{ q, r, structure }` | Upgrades `keep`, `barracks`, `watchtower`, or `vault` on an owned hex. |
| 6 | `recruit_monsters` | `{ q, r, unit, count }` | Queues `vanguard`, `ranger`, `arcanist`, or `raider` recruitment on an owned hex. |
| 7 | `harvest_all` | `{}` | Harvests accumulated Gold and Essence across all owned tiles in one call. |
| 8 | `seal_zk_garrison` | `{ q, r, vanguard, ranger, arcanist, raider, trap }` | Seals a hidden garrison & trap on an owned hex or claimed Rift with a real `garrison_commit` Groth16 proof. |
| 9 | `zk_scout_tile` | `{ q, r, queryType, threshold }` | Requests a ZK partial proof on a rival Keep/Rift (`queryType`: `0`=vanguard, `1`=ranger, `2`=arcanist, `3`=raider, `4`=trapArmed). |
| 10 | `launch_stealth_march` | `{ fromQ, fromR, targetQ, targetR, vanguard, ranger, arcanist, raider, autoReveal? }` | Launches a hidden raid/delve with a real `stealth_march` Groth16 proof; if `autoReveal: true` and ETA ≤ 90s, waits and reveals on arrival. |
| 11 | `delve_or_extract_rift` | `{ riftId, mode }` | Resolves a claimed Rift via `smash_boss`, `sneak_vault`, or `extract_relic` (mints SEP-50 Relic NFT). |
| 12 | `diplomacy_and_bounties` | `{ action, ... }` | Runs `create_warband`, `join_warband`, `sign_treaty`, `post_bounty`, or `equip_relic`. |

### `trap` Values

- `0` — No Trap
- `1` — Spiky Pit (`-35%` Stabnib / raider power on impact)
- `2` — Fizzle Snare (`-35%` Fizzlewiz / arcanist power on impact)
- `3` — Goofy Decoy Banner (legally bluffs public ZK Threat Tier by `+1`, capped at `3`)

---

## Local Verification

```bash
pnpm --filter @hex-and-dagger/mcp-server typecheck
node packages/mcp-server/scripts/test-mcp.mjs
```

All diagnostic logs (identity loading, auto-registration, `DefenseWatcher` events) are written strictly to `stderr` so `stdout` stays pure MCP JSON-RPC framing.
