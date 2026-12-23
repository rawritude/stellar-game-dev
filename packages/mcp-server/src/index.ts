#!/usr/bin/env tsx
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  BIOME_META,
  HexDaggerAgent,
  hexDistance,
  totalSquadUnits,
  type Bounty,
  type RealmSnapshot,
  type ScoutQueryType,
  type Squad,
  type TrapType,
} from '@hex-and-dagger/agent-sdk';

// ============================================================================
// Configuration & Persistent Ed25519 Agent Identity
// ============================================================================

const NODE_URL = (process.env.HEX_NODE_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
const CALLSIGN = (process.env.HEX_CALLSIGN ?? 'MCP-Commander').trim().slice(0, 28) || 'MCP-Commander';
const INITIAL_REALM_ID = (() => {
  const parsed = Number.parseInt(process.env.HEX_REALM_ID ?? '1', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
})();
const ENV_SECRET = process.env.HEX_STELLAR_SECRET?.trim() || undefined;
const STATE_DIR = path.join(os.homedir(), '.hex-and-dagger');
const STATE_FILE = path.join(STATE_DIR, 'mcp-agent.json');

interface PersistedIdentity {
  secretKey: string;
  publicKey: string;
  callsign: string;
  createdAt: string;
}

function logStderr(msg: string): void {
  console.error(`[hex-dagger-mcp] ${msg}`);
}

function loadOrCreateSecretKey(): { secretKey?: string; source: 'env' | 'file' | 'generated' } {
  if (ENV_SECRET) {
    return { secretKey: ENV_SECRET, source: 'env' };
  }

  try {
    const raw = readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedIdentity>;
    if (typeof parsed.secretKey === 'string' && parsed.secretKey.startsWith('S')) {
      return { secretKey: parsed.secretKey, source: 'file' };
    }
  } catch {
    // File missing or unreadable; generate a fresh identity below.
  }

  return { secretKey: undefined, source: 'generated' };
}

function persistIdentity(agent: HexDaggerAgent): void {
  try {
    mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    const record: PersistedIdentity = {
      secretKey: agent.secretKey,
      publicKey: agent.address,
      callsign: CALLSIGN,
      createdAt: new Date().toISOString(),
    };
    writeFileSync(STATE_FILE, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  } catch (err) {
    logStderr(`Warning: failed to persist identity to ${STATE_FILE}: ${errorMessage(err)}`);
  }
}

function createAgent(realmId: number, secretKey?: string): HexDaggerAgent {
  return new HexDaggerAgent({
    nodeUrl: NODE_URL,
    realmId,
    secretKey,
    callsign: CALLSIGN,
    isAgent: true,
    signRequests: true,
  });
}

const initialKey = loadOrCreateSecretKey();
let agent = createAgent(INITIAL_REALM_ID, initialKey.secretKey);
if (initialKey.source === 'generated') {
  persistIdentity(agent);
  logStderr(`Generated & saved new Ed25519 identity ${agent.address} -> ${STATE_FILE}`);
} else if (initialKey.source === 'file') {
  logStderr(`Loaded Ed25519 identity ${agent.address} from ${STATE_FILE}`);
} else {
  logStderr(`Using Ed25519 identity ${agent.address} from HEX_STELLAR_SECRET`);
}

// ============================================================================
// Lazy Auto-Registration & Automated ZK Defense Watcher
// ============================================================================

const registeredRealms = new Set<number>();
let watcherRealmId: number | null = null;
let readyInFlight: Promise<void> | null = null;

function startWatcherForCurrentAgent(): void {
  if (watcherRealmId === agent.realmId) return;
  const activeAgent = agent;
  watcherRealmId = activeAgent.realmId;
  activeAgent.startDefenseWatcher({
    pollIntervalMs: 1500,
    onScoutAnswered: (scout, receipt) => {
      logStderr(
        `DefenseWatcher answered ZK scout ${scout.id} at (${scout.q},${scout.r}) in shard ${activeAgent.realmId} (proof ${receipt.id})`,
      );
    },
    onBattleResolved: (march) => {
      logStderr(
        `DefenseWatcher revealed garrison for incoming siege ${march.id} in shard ${activeAgent.realmId}`,
      );
    },
    onError: (err) => {
      logStderr(`DefenseWatcher warning: ${err.message}`);
    },
  });
}

async function ensureReady(): Promise<HexDaggerAgent> {
  if (registeredRealms.has(agent.realmId) && watcherRealmId === agent.realmId) {
    return agent;
  }
  if (!readyInFlight) {
    const activeAgent = agent;
    readyInFlight = (async () => {
      await activeAgent.register({ callsign: CALLSIGN, isAgent: true });
      registeredRealms.add(activeAgent.realmId);
      startWatcherForCurrentAgent();
      logStderr(`Registered ${activeAgent.address} ("${CALLSIGN}") on shard ${activeAgent.realmId} @ ${NODE_URL}`);
    })().finally(() => {
      readyInFlight = null;
    });
  }
  await readyInFlight;
  return agent;
}

// ============================================================================
// Formatting & Compact Tactical Summary Helpers
// ============================================================================

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function okResult(payload: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
}

function errResult(err: unknown) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: errorMessage(err) }) }],
  };
}

function secUntil(targetMs: number, nowMs: number): number {
  return Math.max(0, Math.round((targetMs - nowMs) / 1000));
}

function callsignOf(snap: RealmSnapshot, address: string | null | undefined): string | null {
  if (!address) return null;
  return snap.lords[address]?.callsign ?? `${address.slice(0, 6)}…`;
}

function buildCompactOverview(snap: RealmSnapshot, me: HexDaggerAgent) {
  const now = snap.serverTime || Date.now();
  const profile = snap.lords[me.address] ?? null;

  const yourTilesRaw = snap.tiles.filter((t) => t.owner === me.address);
  const yourTiles = yourTilesRaw.map((t) => ({
    q: t.q,
    r: t.r,
    biome: t.biome,
    isStronghold: t.isStronghold,
    deedTokenId: t.deedTokenId,
    structures: t.structures,
    threatTier: t.threatTier,
    reserveUnits: t.reserveUnits,
    hasZkCommit: Boolean(t.garrisonCommitment),
    hasLocalWitness: Boolean(me.getGarrisonWitness(t.q, t.r)),
    equippedRelicId: t.equippedRelicId,
    recruitQueueCount: t.recruitQueue.length,
    nextRecruitInSec:
      t.recruitQueue.length > 0 ? secUntil(Math.min(...t.recruitQueue.map((o) => o.completesAt)), now) : null,
    secondsSinceHarvest: Math.max(0, Math.round((now - t.lastHarvestAt) / 1000)),
  }));

  const anchorCoords =
    yourTilesRaw.length > 0
      ? yourTilesRaw.map((t) => ({ q: t.q, r: t.r }))
      : [{ q: Math.floor(snap.gridSize / 2), r: Math.floor(snap.gridSize / 2) }];

  const minDistToUs = (q: number, r: number): number =>
    Math.min(...anchorCoords.map((a) => hexDistance(a.q, a.r, q, r)));

  // Active Rifts (skip collapsed to save tokens)
  const activeRifts = snap.rifts
    .filter((rf) => rf.status !== 'collapsed')
    .sort((a, b) => b.tier - a.tier || minDistToUs(a.q, a.r) - minDistToUs(b.q, b.r))
    .map((rf) => ({
      id: rf.id,
      q: rf.q,
      r: rf.r,
      tier: rf.tier,
      name: rf.name,
      status: rf.status,
      distanceToYou: minDistToUs(rf.q, rf.r),
      claimer: rf.claimer === me.address ? 'YOU' : rf.claimer ? callsignOf(snap, rf.claimer) : null,
      claimerThreatTier: rf.claimerThreatTier,
      accumulatedEssence: rf.accumulatedEssence,
      guardianTotal: totalSquadUnits(rf.guardians),
      opensInSec: rf.status === 'telegraph' ? secUntil(rf.opensAt, now) : 0,
      collapsesInSec: secUntil(rf.collapsesAt, now),
      nextSurgeInSec: secUntil(rf.nextSurgeAt, now),
      delveChoice: rf.delveChoice ?? null,
      delveOutcome: rf.delveOutcome ?? null,
    }));

  // Closest neutral hexes (max 12)
  const nearbyNeutralHexes = snap.tiles
    .filter((t) => t.owner === null)
    .map((t) => ({
      q: t.q,
      r: t.r,
      biome: t.biome,
      bonus: BIOME_META[t.biome].bonus,
      distance: minDistToUs(t.q, t.r),
      neutralGuardTotal: totalSquadUnits(t.neutralGuards),
      neutralGuards: t.neutralGuards,
    }))
    .sort((a, b) => a.distance - b.distance || a.neutralGuardTotal - b.neutralGuardTotal)
    .slice(0, 12);

  // Rival Keeps with pinned ZK intel (cap at 20 closest/highest-tier)
  const pinnedIntel = snap.pinnedIntel ?? [];
  const allRivalTiles = snap.tiles.filter((t) => t.owner !== null && t.owner !== me.address);
  const rivalKeeps = allRivalTiles
    .map((t) => {
      const lord = snap.lords[t.owner!];
      const intel = pinnedIntel
        .filter((pi) => pi.q === t.q && pi.r === t.r && pi.defender === t.owner)
        .slice(-3)
        .map((pi) => ({
          queryType: pi.queryType,
          threshold: pi.threshold,
          meetsThreshold: pi.meetsThreshold,
          stale: pi.commitmentAtScout !== t.garrisonCommitment,
        }));
      return {
        q: t.q,
        r: t.r,
        owner: t.owner,
        callsign: lord?.callsign ?? `${t.owner!.slice(0, 6)}…`,
        isAgent: lord?.isAgent ?? false,
        biome: t.biome,
        isStronghold: t.isStronghold,
        keepLevel: t.structures.keep,
        watchtowerLevel: t.structures.watchtower,
        threatTier: t.threatTier,
        reserveUnits: t.reserveUnits,
        distanceToYou: minDistToUs(t.q, t.r),
        hasZkCommit: Boolean(t.garrisonCommitment),
        pinnedIntel: intel,
      };
    })
    .sort((a, b) => a.distanceToYou - b.distanceToYou || Number(b.isStronghold) - Number(a.isStronghold))
    .slice(0, 20);

  // Crown Race leaderboard
  const tileCounts = new Map<string, number>();
  for (const t of snap.tiles) {
    if (t.owner) tileCounts.set(t.owner, (tileCounts.get(t.owner) ?? 0) + 1);
  }
  const leaderboard = Object.values(snap.lords)
    .map((l) => ({
      address: l.address,
      callsign: l.callsign,
      isYou: l.address === me.address,
      isAgent: l.isAgent,
      essence: l.essence,
      gold: l.gold,
      tiles: tileCounts.get(l.address) ?? 0,
      victories: l.victories,
      riftsClaimed: l.riftsClaimed,
      warbandId: l.warbandId,
    }))
    .sort((a, b) => b.essence - a.essence || b.tiles - a.tiles || b.victories - a.victories)
    .slice(0, 5);

  const openBounties = snap.bounties
    .filter((b) => b.status === 'open')
    .slice(-10)
    .map((b) => ({
      id: b.id,
      kind: b.kind,
      targetQ: b.targetQ,
      targetR: b.targetR,
      rewardGold: b.rewardGold,
      poster: callsignOf(snap, b.poster),
    }));

  const warbands = snap.warbands.slice(0, 10).map((w) => ({
    id: w.id,
    name: w.name,
    leader: callsignOf(snap, w.leader),
    memberCount: w.members.length,
    warChestGold: w.warChestGold,
  }));

  const activeTreaties = snap.treaties
    .filter((tr) => tr.status === 'active' && (tr.lordA === me.address || tr.lordB === me.address))
    .map((tr) => ({
      id: tr.id,
      partner: callsignOf(snap, tr.lordA === me.address ? tr.lordB : tr.lordA),
      bondEach: tr.bondEach,
      expiresInSec: secUntil(tr.expiresAt, now),
    }));

  const pendingScouts = snap.scouts
    .filter((s) => s.status === 'pending' && (s.attacker === me.address || s.defender === me.address))
    .map((s) => ({
      id: s.id,
      role: s.defender === me.address ? 'defender' : 'attacker',
      q: s.q,
      r: s.r,
      queryType: s.queryType,
      threshold: s.threshold,
      deadlineInSec: secUntil(s.deadlineAt, now),
    }));

  const inFlightMarches = snap.marches
    .filter((m) => m.status === 'marching' || m.status === 'awaiting_defender_reveal')
    .map((m) => {
      const isOurs = m.attacker === me.address;
      const localWitness = isOurs ? me.getMarchWitness(m.id) : undefined;
      return {
        id: m.id,
        isOurs,
        attacker: callsignOf(snap, m.attacker),
        fromQ: m.fromQ,
        fromR: m.fromR,
        squadSize: m.squadSize,
        status: m.status,
        etaInSec: secUntil(m.etaAt, now),
        revealDeadlineInSec: m.revealDeadlineAt ? secUntil(m.revealDeadlineAt, now) : null,
        targetQ: m.revealedTargetQ ?? localWitness?.targetQ ?? null,
        targetR: m.revealedTargetR ?? localWitness?.targetR ?? null,
      };
    });

  const yourRelics = snap.relics
    .filter((rl) => rl.owner === me.address)
    .map((rl) => ({
      tokenId: rl.tokenId,
      kind: rl.kind,
      name: rl.name,
      bonusText: rl.bonusText,
      powerBonusBps: rl.powerBonusBps,
    }));

  return {
    ok: true,
    realm: {
      realmId: snap.realmId,
      name: snap.name,
      gridSize: snap.gridSize,
      speedMultiplier: snap.speedMultiplier,
      stakesLabel: snap.stakesLabel ?? 'Standard',
      bondCost: snap.bondCost ?? 0,
      seasonNumber: snap.seasonNumber ?? 1,
      serverTime: now,
    },
    drand: {
      round: snap.latestDrand.round,
      source: snap.latestDrand.source,
      timestamp: snap.latestDrand.timestamp,
      randomnessPrefix: snap.latestDrand.randomness.slice(0, 16),
    },
    activeCataclysm: snap.activeCataclysm
      ? {
          kind: snap.activeCataclysm.kind,
          name: snap.activeCataclysm.name,
          desc: snap.activeCataclysm.desc,
          endsInSec: secUntil(snap.activeCataclysm.endsAt, now),
        }
      : null,
    crownRace: {
      targetEssence: snap.crownTargetEssence ?? null,
      leader: leaderboard[0] ?? null,
      top5: leaderboard,
      winner: snap.crownWinner
        ? {
            callsign: snap.crownWinner.callsign,
            essence: snap.crownWinner.essence,
            reason: snap.crownWinner.reason,
          }
        : null,
    },
    you: {
      address: me.address,
      callsign: profile?.callsign ?? CALLSIGN,
      registered: Boolean(profile),
      gold: profile?.gold ?? 0,
      essence: profile?.essence ?? 0,
      bondedGold: profile?.bondedGold ?? 0,
      oathbreaker: profile?.oathbreaker ?? false,
      warbandId: profile?.warbandId ?? null,
      victories: profile?.victories ?? 0,
      riftsClaimed: profile?.riftsClaimed ?? 0,
      upkeepPerMin: profile?.upkeepPerMin ?? 0,
      grossYieldPerMin: profile?.grossYieldPerMin ?? 0,
      netIncomePerMin: profile?.netIncomePerMin ?? 0,
      ownedTileCount: yourTilesRaw.length,
      totalReserveUnits: yourTilesRaw.reduce((acc, t) => acc + t.reserveUnits, 0),
      relics: yourRelics,
    },
    yourTiles,
    activeRifts,
    nearbyNeutralHexes,
    rivalKeeps,
    totalRivalTiles: allRivalTiles.length,
    openBounties,
    warbands,
    activeTreaties,
    pendingScouts,
    inFlightMarches,
    recentHighlights: snap.recentEvents.slice(-5).map((e) => ({
      id: e.id,
      type: e.type,
      summary: e.summary,
    })),
  };
}

function buildSquad(input: { vanguard?: number; ranger?: number; arcanist?: number; raider?: number }): Squad {
  return {
    vanguard: input.vanguard ?? 0,
    ranger: input.ranger ?? 0,
    arcanist: input.arcanist ?? 0,
    raider: input.raider ?? 0,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================================
// MCP Server & 12 Tactical Tools
// ============================================================================

const server = new McpServer({
  name: 'hex-and-dagger-mcp',
  version: '0.1.0',
});

// 1. get_realm_overview
server.tool(
  'get_realm_overview',
  'Return a compact tactical summary of the active HEX & DAGGER Realm (your wallet, Gold/Essence/Upkeep, owned tiles, active Rifts, closest neutral hexes, rival Keeps with pinned ZK intel, open Bounties, Crown Race leader, active Cataclysm, and latest drand round).',
  {
    realmId: z.number().int().positive().optional().describe('Optional shard ID to inspect (defaults to active shard).'),
  },
  async ({ realmId }) => {
    try {
      const me = await ensureReady();
      const targetRealm = realmId ?? me.realmId;
      const snap = await me.getRealm(targetRealm);
      return okResult(buildCompactOverview(snap, me));
    } catch (err) {
      return errResult(err);
    }
  },
);

// 2. list_shards
server.tool(
  'list_shards',
  'List all live 16×16 HEX & DAGGER Realm Shards with lord counts, tile occupancy, active Rifts, and speed/stakes settings.',
  {},
  async () => {
    try {
      const me = await ensureReady();
      const realms = await me.listRealms();
      return okResult({
        ok: true,
        activeRealmId: me.realmId,
        shardCount: realms.length,
        shards: realms.map((r) => ({
          ...r,
          availableTiles: Math.max(0, r.totalTiles - r.ownedTileCount),
        })),
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 3. switch_shard
server.tool(
  'switch_shard',
  'Switch the MCP agent to a different live Realm Shard (keeps your Ed25519 Stellar wallet, auto-registers on the target shard, and moves the ZK DefenseWatcher there).',
  {
    realmId: z.number().int().positive().describe('Target Realm Shard ID (see list_shards).'),
  },
  async ({ realmId }) => {
    try {
      const realms = await agent.listRealms();
      const target = realms.find((r) => r.realmId === realmId);
      if (!target) {
        return errResult(
          new Error(
            `Shard ${realmId} not found. Available shards: ${realms.map((r) => r.realmId).join(', ')}`,
          ),
        );
      }

      if (agent.realmId !== realmId) {
        const previousSecret = agent.secretKey;
        agent.stopDefenseWatcher();
        watcherRealmId = null;
        agent = createAgent(realmId, previousSecret);
      }

      const me = await ensureReady();
      const snap = await me.getRealm(realmId);
      return okResult({
        ok: true,
        switchedTo: target,
        overview: buildCompactOverview(snap, me),
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 4. claim_stronghold
server.tool(
  'claim_stronghold',
  'Claim an unowned hex as your Stronghold and mint a SEP-50 Land Deed by forging a real local BN254 Groth16 garrison_commit ZK proof (max 12 starter units).',
  {
    q: z.number().int().min(0).max(63).describe('Hex axial q coordinate.'),
    r: z.number().int().min(0).max(63).describe('Hex axial r coordinate.'),
    vanguard: z.number().int().min(0).max(12).optional().describe('Shellbasher tanks (default 3).'),
    ranger: z.number().int().min(0).max(12).optional().describe('Peepbow archers (default 2).'),
    arcanist: z.number().int().min(0).max(12).optional().describe('Fizzlewiz siege mages (default 1).'),
    raider: z.number().int().min(0).max(12).optional().describe('Stabnib assassins (default 2).'),
    trap: z
      .number()
      .int()
      .min(0)
      .max(3)
      .optional()
      .describe('Hidden trap: 0=None, 1=Spiky Pit, 2=Fizzle Snare, 3=Decoy Banner (+1 Threat bluff).'),
  },
  async ({ q, r, vanguard, ranger, arcanist, raider, trap }) => {
    try {
      const me = await ensureReady();
      const squad: Squad =
        vanguard === undefined && ranger === undefined && arcanist === undefined && raider === undefined
          ? { vanguard: 3, ranger: 2, arcanist: 1, raider: 2 }
          : buildSquad({ vanguard, ranger, arcanist, raider });

      const total = totalSquadUnits(squad);
      if (total < 1 || total > 12) {
        return errResult(new Error(`Starter stronghold squad must total between 1 and 12 units (got ${total}).`));
      }

      const res = await me.claimStronghold(q, r, squad, (trap ?? 0) as TrapType);
      const profile = res.snapshot.lords[me.address];
      return okResult({
        ok: true,
        q,
        r,
        biome: res.tile.biome,
        deedTokenId: res.tile.deedTokenId,
        threatTier: res.witness.threatTier,
        reserveUnits: res.tile.reserveUnits,
        squad,
        trap: res.witness.trap,
        commitment: res.witness.commitment,
        proofVerified: res.proofReceipt.verified,
        proveTimeMs: res.proveTimeMs,
        gold: profile?.gold ?? null,
        essence: profile?.essence ?? null,
        bondedGold: profile?.bondedGold ?? null,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 5. upgrade_structure
server.tool(
  'upgrade_structure',
  'Upgrade a structure (keep, barracks, watchtower, or vault) on one of your owned hexes.',
  {
    q: z.number().int().min(0).max(63).describe('Owned hex q coordinate.'),
    r: z.number().int().min(0).max(63).describe('Owned hex r coordinate.'),
    structure: z.enum(['keep', 'barracks', 'watchtower', 'vault']).describe('Structure to upgrade.'),
  },
  async ({ q, r, structure }) => {
    try {
      const me = await ensureReady();
      const res = await me.upgradeStructure(q, r, structure);
      const profile = res.snapshot.lords[me.address];
      return okResult({
        ok: true,
        q,
        r,
        structure,
        newLevel: res.tile.structures[structure],
        cost: res.cost,
        structures: res.tile.structures,
        gold: profile?.gold ?? null,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 6. recruit_monsters
server.tool(
  'recruit_monsters',
  'Queue monster recruitment on one of your owned hexes (vanguard=Shellbasher, ranger=Peepbow, arcanist=Fizzlewiz, raider=Stabnib).',
  {
    q: z.number().int().min(0).max(63).describe('Owned hex q coordinate.'),
    r: z.number().int().min(0).max(63).describe('Owned hex r coordinate.'),
    unit: z.enum(['vanguard', 'ranger', 'arcanist', 'raider']).describe('Monster unit type.'),
    count: z.number().int().min(1).max(100).describe('Number of units to recruit.'),
  },
  async ({ q, r, unit, count }) => {
    try {
      const me = await ensureReady();
      const res = await me.recruit(q, r, unit, count);
      const profile = res.snapshot.lords[me.address];
      const now = res.snapshot.serverTime || Date.now();
      return okResult({
        ok: true,
        q,
        r,
        order: {
          id: res.order.id,
          unit: res.order.unit,
          count: res.order.count,
          completesInSec: secUntil(res.order.completesAt, now),
        },
        reserveUnits: res.tile.reserveUnits,
        recruitQueueCount: res.tile.recruitQueue.length,
        gold: profile?.gold ?? null,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 7. harvest_all
server.tool(
  'harvest_all',
  'Harvest accumulated Gold and Rift Essence across all of your owned hexes in a single call.',
  {},
  async () => {
    try {
      const me = await ensureReady();
      const res = await me.harvestAll();
      return okResult({
        ok: true,
        totalGold: res.totalGold,
        totalEssence: res.totalEssence,
        upkeepDeducted: res.upkeepDeducted ?? 0,
        tilesHarvestedCount: res.tilesHarvested.length,
        tilesHarvested: res.tilesHarvested,
        gold: res.lord.gold,
        essence: res.lord.essence,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 8. seal_zk_garrison
server.tool(
  'seal_zk_garrison',
  'Seal a hidden squad composition and trap on your owned hex or claimed Rift using a real local BN254 Groth16 garrison_commit ZK proof.',
  {
    q: z.number().int().min(0).max(63).describe('Hex or Rift q coordinate.'),
    r: z.number().int().min(0).max(63).describe('Hex or Rift r coordinate.'),
    vanguard: z.number().int().min(0).max(511).describe('Shellbasher count.'),
    ranger: z.number().int().min(0).max(511).describe('Peepbow count.'),
    arcanist: z.number().int().min(0).max(511).describe('Fizzlewiz count.'),
    raider: z.number().int().min(0).max(511).describe('Stabnib count.'),
    trap: z
      .number()
      .int()
      .min(0)
      .max(3)
      .describe('Hidden trap: 0=None, 1=Spiky Pit, 2=Fizzle Snare, 3=Decoy Banner (+1 Threat bluff).'),
  },
  async ({ q, r, vanguard, ranger, arcanist, raider, trap }) => {
    try {
      const me = await ensureReady();
      const squad = buildSquad({ vanguard, ranger, arcanist, raider });
      const res = await me.commitGarrison(q, r, squad, trap as TrapType);
      return okResult({
        ok: true,
        q,
        r,
        isRift: Boolean(res.rift),
        riftId: res.rift?.id ?? null,
        squad,
        trap,
        totalUnits: totalSquadUnits(squad),
        threatTier: res.witness.threatTier,
        commitment: res.witness.commitment,
        proofVerified: res.proofReceipt.verified,
        proveTimeMs: res.proveTimeMs,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 9. zk_scout_tile
server.tool(
  'zk_scout_tile',
  'Request a zero-knowledge partial proof on a rival Keep or claimed Rift without revealing their full roster. queryType: 0=vanguard, 1=ranger, 2=arcanist, 3=raider, 4=trapArmed (threshold 1).',
  {
    q: z.number().int().min(0).max(63).describe('Target rival hex q coordinate.'),
    r: z.number().int().min(0).max(63).describe('Target rival hex r coordinate.'),
    queryType: z
      .number()
      .int()
      .min(0)
      .max(4)
      .describe('0=vanguard (Shellbasher), 1=ranger (Peepbow), 2=arcanist (Fizzlewiz), 3=raider (Stabnib), 4=trapArmed.'),
    threshold: z.number().int().min(0).max(511).describe('Threshold value to test (>= threshold).'),
  },
  async ({ q, r, queryType, threshold }) => {
    try {
      const me = await ensureReady();
      const res = await me.requestScout(q, r, queryType as ScoutQueryType, threshold);
      const now = res.snapshot.serverTime || Date.now();
      return okResult({
        ok: true,
        scoutRequest: {
          id: res.scoutRequest.id,
          q: res.scoutRequest.q,
          r: res.scoutRequest.r,
          defender: callsignOf(res.snapshot, res.scoutRequest.defender),
          queryType: res.scoutRequest.queryType,
          threshold: res.scoutRequest.threshold,
          fee: res.scoutRequest.fee,
          status: res.scoutRequest.status,
          deadlineInSec: secUntil(res.scoutRequest.deadlineAt, now),
        },
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 10. launch_stealth_march
server.tool(
  'launch_stealth_march',
  'Launch a hidden raid or Rift assault from your owned hex by forging a real local BN254 Groth16 stealth_march ZK proof. Optionally waits until arrival (up to 90s) and auto-reveals the march.',
  {
    fromQ: z.number().int().min(0).max(63).describe('Origin owned hex q coordinate.'),
    fromR: z.number().int().min(0).max(63).describe('Origin owned hex r coordinate.'),
    targetQ: z.number().int().min(0).max(63).describe('Hidden destination hex q coordinate.'),
    targetR: z.number().int().min(0).max(63).describe('Hidden destination hex r coordinate.'),
    vanguard: z.number().int().min(0).max(511).describe('Shellbasher count.'),
    ranger: z.number().int().min(0).max(511).describe('Peepbow count.'),
    arcanist: z.number().int().min(0).max(511).describe('Fizzlewiz count.'),
    raider: z.number().int().min(0).max(511).describe('Stabnib count.'),
    autoReveal: z
      .boolean()
      .optional()
      .describe('If true, waits until ETA (when <= 90s) and automatically calls revealMarch.'),
  },
  async ({ fromQ, fromR, targetQ, targetR, vanguard, ranger, arcanist, raider, autoReveal }) => {
    try {
      const me = await ensureReady();
      const squad = buildSquad({ vanguard, ranger, arcanist, raider });
      const res = await me.launchStealthMarch(fromQ, fromR, targetQ, targetR, squad);
      const now = res.snapshot.serverTime || Date.now();
      const etaInSec = secUntil(res.march.etaAt, now);

      let autoRevealed = false;
      let revealResult: Record<string, unknown> | null = null;
      let autoRevealSkippedReason: string | null = null;

      if (autoReveal) {
        const waitMs = Math.max(0, res.march.etaAt - Date.now() + 250);
        if (waitMs > 90_000) {
          autoRevealSkippedReason = `ETA is ${etaInSec}s (> 90s cap); wait and reveal later.`;
        } else {
          if (waitMs > 0) await sleep(waitMs);
          const rev = await me.revealMarch(res.march.id);
          autoRevealed = true;
          revealResult = {
            status: rev.march.status,
            outcomeSummary: rev.march.outcomeSummary ?? null,
            awaitingDefenderReveal: rev.awaitingDefenderReveal ?? false,
            reinforced: rev.reinforced ?? false,
            addedUnits: rev.addedUnits ?? null,
            newReserve: rev.newReserve ?? null,
            combat: rev.combat ?? null,
            riftStatus: rev.rift?.status ?? null,
          };
        }
      }

      return okResult({
        ok: true,
        marchId: res.march.id,
        from: { q: fromQ, r: fromR },
        target: { q: targetQ, r: targetR },
        squad,
        squadSize: res.march.squadSize,
        marchCommitment: res.witness.marchCommitment,
        proofVerified: res.proofReceipt.verified,
        proveTimeMs: res.proveTimeMs,
        etaAt: res.march.etaAt,
        etaInSec,
        autoRevealed,
        ...(autoRevealSkippedReason ? { autoRevealSkippedReason } : {}),
        ...(revealResult ? { revealResult } : {}),
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 11. delve_or_extract_rift
server.tool(
  'delve_or_extract_rift',
  'Resolve a claimed Rift Dungeon: smash_boss (risky boss fight), sneak_vault (stealth loot attempt), or extract_relic (claim Rift collapse burst & mint SEP-50 Relic NFT).',
  {
    riftId: z.string().min(1).describe('ID of the claimed Rift Dungeon.'),
    mode: z
      .enum(['smash_boss', 'sneak_vault', 'extract_relic'])
      .describe('Action mode for the claimed Rift.'),
  },
  async ({ riftId, mode }) => {
    try {
      const me = await ensureReady();
      if (mode === 'extract_relic') {
        const res = await me.claimRiftCollapse(riftId);
        return okResult({
          ok: true,
          mode,
          riftId,
          riftStatus: res.rift.status,
          earlyExtract: res.earlyExtract,
          goldBurst: res.goldBurst,
          essenceBurst: res.essenceBurst,
          relic: {
            tokenId: res.relic.tokenId,
            kind: res.relic.kind,
            name: res.relic.name,
            bonusText: res.relic.bonusText,
          },
        });
      }

      const res = await me.delveRift(riftId, mode);
      return okResult({
        ok: true,
        mode,
        riftId,
        success: res.success,
        outcome: res.outcome,
        rewardGold: res.rewardGold,
        rewardEssence: res.rewardEssence,
        lostUnits: res.lostUnits,
        drandRound: res.drandRound,
        riftStatus: res.rift.status,
      });
    } catch (err) {
      return errResult(err);
    }
  },
);

// 12. diplomacy_and_bounties
server.tool(
  'diplomacy_and_bounties',
  'Execute diplomacy, bounties, and relic actions: create_warband, join_warband, sign_treaty, post_bounty, or equip_relic.',
  {
    action: z
      .enum(['create_warband', 'join_warband', 'sign_treaty', 'post_bounty', 'equip_relic'])
      .describe('Diplomacy/bounty/relic action to execute.'),
    name: z.string().min(1).max(32).optional().describe('For create_warband: warband name.'),
    warbandId: z.string().min(1).optional().describe('For join_warband: target warband ID.'),
    partnerAddress: z.string().min(1).optional().describe('For sign_treaty: rival Stellar G... address.'),
    bondEach: z.number().int().positive().optional().describe('For sign_treaty: Gold bonded by each lord.'),
    kind: z
      .enum(['break_rift', 'conquer_tile', 'scout_tile'])
      .optional()
      .describe('For post_bounty: bounty objective kind.'),
    targetQ: z.number().int().min(0).max(63).optional().describe('For post_bounty: target hex q.'),
    targetR: z.number().int().min(0).max(63).optional().describe('For post_bounty: target hex r.'),
    rewardGold: z.number().int().positive().optional().describe('For post_bounty: escrowed Gold reward.'),
    q: z.number().int().min(0).max(63).optional().describe('For equip_relic: owned hex q.'),
    r: z.number().int().min(0).max(63).optional().describe('For equip_relic: owned hex r.'),
    tokenId: z.number().int().nonnegative().optional().describe('For equip_relic: SEP-50 Relic tokenId.'),
  },
  async (params) => {
    try {
      const me = await ensureReady();
      switch (params.action) {
        case 'create_warband': {
          if (!params.name) throw new Error('name is required for create_warband');
          const res = await me.createWarband(params.name);
          return okResult({ ok: true, action: params.action, warband: res.warband });
        }
        case 'join_warband': {
          if (!params.warbandId) throw new Error('warbandId is required for join_warband');
          const res = await me.joinWarband(params.warbandId);
          return okResult({ ok: true, action: params.action, warband: res.warband });
        }
        case 'sign_treaty': {
          if (!params.partnerAddress || params.bondEach === undefined) {
            throw new Error('partnerAddress and bondEach are required for sign_treaty');
          }
          const res = await me.signTreaty(params.partnerAddress, params.bondEach);
          return okResult({ ok: true, action: params.action, treaty: res.treaty });
        }
        case 'post_bounty': {
          if (
            !params.kind ||
            params.targetQ === undefined ||
            params.targetR === undefined ||
            params.rewardGold === undefined
          ) {
            throw new Error('kind, targetQ, targetR, and rewardGold are required for post_bounty');
          }
          const res = await me.postBounty(
            params.kind as Bounty['kind'],
            params.targetQ,
            params.targetR,
            params.rewardGold,
          );
          return okResult({ ok: true, action: params.action, bounty: res.bounty });
        }
        case 'equip_relic': {
          if (params.q === undefined || params.r === undefined || params.tokenId === undefined) {
            throw new Error('q, r, and tokenId are required for equip_relic');
          }
          const res = await me.equipRelic(params.q, params.r, params.tokenId);
          return okResult({
            ok: true,
            action: params.action,
            q: params.q,
            r: params.r,
            relic: res.relic,
          });
        }
      }
    } catch (err) {
      return errResult(err);
    }
  },
);

// ============================================================================
// Stdio Transport Bootstrap & Graceful Shutdown
// ============================================================================

async function main(): Promise<void> {
  const transport = new StdioServerTransport();

  const shutdown = () => {
    agent.stopDefenseWatcher();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('close', () => {
    agent.stopDefenseWatcher();
  });

  await server.connect(transport);
  logStderr(
    `Started stdio MCP server (12 tools) | callsign="${CALLSIGN}" | wallet=${agent.address} | shard=${agent.realmId} | node=${NODE_URL}`,
  );
}

main().catch((err) => {
  logStderr(`Fatal startup error: ${errorMessage(err)}`);
  process.exit(1);
});
