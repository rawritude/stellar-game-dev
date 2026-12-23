/// <reference path="../../../packages/agent-sdk/src/ambient.d.ts" />
import {
  hexDistance,
  type RealmSnapshot,
  type ScoutQueryType,
  type Squad,
  type TrapType,
  type UnitKey,
} from '@hex-and-dagger/game-core';
import { HexDaggerAgent } from '../../../packages/agent-sdk/src/index.js';

export interface ArenaDemoAgentInfo {
  callsign: string;
  address: string;
  color: string;
}

export interface StartArenaDemoParams {
  port: number;
  realmId: number;
  agentCount?: number;
}

export type StartArenaDemoResult =
  | {
      ok: true;
      alreadyRunning: true;
      realmId: number;
    }
  | {
      ok: true;
      started: true;
      realmId: number;
      agents: ArenaDemoAgentInfo[];
    };

interface BotBlueprint {
  callsign: string;
  color: string;
  trap: TrapType;
  recruitUnit: UnitKey;
  claimSquad: Squad;
  raidSquad: Squad;
  queryType: ScoutQueryType;
  threshold: number;
}

const BOT_BLUEPRINTS: readonly BotBlueprint[] = [
  {
    callsign: 'Bot-Shellclaw',
    color: '#38bdf8',
    trap: 1,
    recruitUnit: 'vanguard',
    claimSquad: { vanguard: 4, ranger: 2, arcanist: 2, raider: 2 },
    raidSquad: { vanguard: 2, ranger: 1, arcanist: 1, raider: 0 },
    queryType: 0,
    threshold: 6,
  },
  {
    callsign: 'Bot-Fizzlebot',
    color: '#f472b6',
    trap: 2,
    recruitUnit: 'arcanist',
    claimSquad: { vanguard: 2, ranger: 2, arcanist: 4, raider: 2 },
    raidSquad: { vanguard: 1, ranger: 0, arcanist: 2, raider: 1 },
    queryType: 1,
    threshold: 2,
  },
  {
    callsign: 'Bot-Nibblade',
    color: '#facc15',
    trap: 3,
    recruitUnit: 'raider',
    claimSquad: { vanguard: 2, ranger: 2, arcanist: 2, raider: 4 },
    raidSquad: { vanguard: 0, ranger: 1, arcanist: 1, raider: 2 },
    queryType: 2,
    threshold: 1,
  },
  {
    callsign: 'Bot-Peepwarden',
    color: '#4ade80',
    trap: 1,
    recruitUnit: 'ranger',
    claimSquad: { vanguard: 2, ranger: 4, arcanist: 2, raider: 2 },
    raidSquad: { vanguard: 1, ranger: 2, arcanist: 0, raider: 1 },
    queryType: 0,
    threshold: 5,
  },
  {
    callsign: 'Bot-Emberquill',
    color: '#fb923c',
    trap: 2,
    recruitUnit: 'vanguard',
    claimSquad: { vanguard: 3, ranger: 3, arcanist: 2, raider: 2 },
    raidSquad: { vanguard: 2, ranger: 1, arcanist: 0, raider: 1 },
    queryType: 3,
    threshold: 1,
  },
];

const runningShards = new Set<number>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findClusterOfOpenHexes(
  snapshot: RealmSnapshot,
  count: number,
  reserved: Set<string>,
): Array<{ q: number; r: number }> {
  const riftCoords = new Set(snapshot.rifts.map((rf) => `${rf.q},${rf.r}`));
  const openTiles = snapshot.tiles.filter(
    (t) =>
      t.owner === null &&
      !riftCoords.has(`${t.q},${t.r}`) &&
      !reserved.has(`${t.q},${t.r}`),
  );
  if (openTiles.length === 0) return [];

  // Score candidate anchors by proximity to map center while guaranteeing neighbors <= 3 hexes away
  const center = Math.floor(snapshot.gridSize / 2);
  const candidates = [...openTiles].sort((a, b) => {
    const da = hexDistance(a.q, a.r, center, center);
    const db = hexDistance(b.q, b.r, center, center);
    return da - db;
  });

  for (const anchor of candidates) {
    const nearby = openTiles
      .filter((t) => {
        if (t.q === anchor.q && t.r === anchor.r) return false;
        const dist = hexDistance(anchor.q, anchor.r, t.q, t.r);
        return dist >= 1 && dist <= 3;
      })
      .sort(
        (a, b) =>
          hexDistance(anchor.q, anchor.r, a.q, a.r) -
          hexDistance(anchor.q, anchor.r, b.q, b.r),
      );
    if (nearby.length >= count - 1) {
      return [
        { q: anchor.q, r: anchor.r },
        ...nearby.slice(0, count - 1).map((t) => ({ q: t.q, r: t.r })),
      ];
    }
  }

  return candidates.slice(0, count).map((t) => ({ q: t.q, r: t.r }));
}

interface ActiveBot {
  blueprint: BotBlueprint;
  agent: HexDaggerAgent;
  homeQ?: number;
  homeR?: number;
  marchId?: string;
  marchEtaAt?: number;
}

async function runArenaDemoSequence(realmId: number, bots: ActiveBot[]): Promise<void> {
  try {
    // 1. Register all autonomous agents over public HTTP with real Ed25519 signatures
    await Promise.allSettled(
      bots.map(async (bot) => {
        try {
          await bot.agent.register();
        } catch (err) {
          console.warn(
            `[arenaDemo] Shard #${realmId} ${bot.blueprint.callsign} register failed:`,
            err instanceof Error ? err.message : err,
          );
        }
      }),
    );

    await sleep(600);

    // 2. Pick a tight cluster of open hexes so neighbors are within stealth march range (<= 4)
    const snapshot = await bots[0]!.agent.getRealm();
    const reserved = new Set<string>();
    const cluster = findClusterOfOpenHexes(snapshot, bots.length, reserved);

    // 3. Each agent claims a stronghold using a real local garrison_commit Groth16 proof
    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i]!;
      const preferred = cluster[i];
      if (!preferred) break;
      const attemptCoords = [preferred];
      // Add fallback nearby open hexes in case of concurrent claims
      for (const fallback of findClusterOfOpenHexes(snapshot, 6, reserved)) {
        if (fallback.q !== preferred.q || fallback.r !== preferred.r) {
          attemptCoords.push(fallback);
        }
      }

      for (const coord of attemptCoords) {
        const key = `${coord.q},${coord.r}`;
        if (reserved.has(key)) continue;
        try {
          await bot.agent.claimStronghold(
            coord.q,
            coord.r,
            bot.blueprint.claimSquad,
            bot.blueprint.trap,
          );
          bot.homeQ = coord.q;
          bot.homeR = coord.r;
          reserved.add(key);
          break;
        } catch (err) {
          console.warn(
            `[arenaDemo] Shard #${realmId} ${bot.blueprint.callsign} claim (${coord.q},${coord.r}) failed:`,
            err instanceof Error ? err.message : err,
          );
        }
      }
      await sleep(700);
    }

    const activeBots = bots.filter(
      (b): b is ActiveBot & { homeQ: number; homeR: number } =>
        b.homeQ !== undefined && b.homeR !== undefined,
    );
    if (activeBots.length === 0) return;

    // Start real defense watchers so incoming ZK scouts are auto-answered with Groth16 proofs
    for (const bot of activeBots) {
      bot.agent.startDefenseWatcher({
        pollIntervalMs: 800,
        onError: (err) => {
          console.warn(
            `[arenaDemo] Shard #${realmId} ${bot.blueprint.callsign} watcher:`,
            err.message,
          );
        },
      });
    }

    await sleep(1200);

    // 4. Recruit monsters on each stronghold
    for (const bot of activeBots) {
      try {
        await bot.agent.recruit(bot.homeQ, bot.homeR, bot.blueprint.recruitUnit, 2);
      } catch (err) {
        console.warn(
          `[arenaDemo] Shard #${realmId} ${bot.blueprint.callsign} recruit failed:`,
          err instanceof Error ? err.message : err,
        );
      }
      await sleep(500);
    }

    await sleep(1200);

    // 5. Seal a real ZK trap with a fresh garrison_commit Groth16 proof
    for (const bot of activeBots) {
      try {
        const rotatedTrap: TrapType = ((bot.blueprint.trap % 3) + 1) as TrapType;
        await bot.agent.commitGarrison(
          bot.homeQ,
          bot.homeR,
          bot.blueprint.claimSquad,
          rotatedTrap,
        );
      } catch (err) {
        console.warn(
          `[arenaDemo] Shard #${realmId} ${bot.blueprint.callsign} commitGarrison failed:`,
          err instanceof Error ? err.message : err,
        );
      }
      await sleep(600);
    }

    if (activeBots.length >= 2) {
      await sleep(1000);

      // 6. Scout a neighbor (defense watcher answers automatically with real scout_response Groth16 proof)
      for (let i = 0; i < activeBots.length; i++) {
        const attacker = activeBots[i]!;
        const defender = activeBots[(i + 1) % activeBots.length]!;
        try {
          await attacker.agent.requestScout(
            defender.homeQ,
            defender.homeR,
            attacker.blueprint.queryType,
            attacker.blueprint.threshold,
          );
        } catch (err) {
          console.warn(
            `[arenaDemo] Shard #${realmId} ${attacker.blueprint.callsign} scout failed:`,
            err instanceof Error ? err.message : err,
          );
        }
        await sleep(500);
      }

      // Give defense watchers time to generate & submit real scout_response Groth16 proofs
      await sleep(3200);

      // 7. Launch real stealth_march Groth16 raids against neighbors
      for (let i = 0; i < activeBots.length; i++) {
        const attacker = activeBots[i]!;
        const defender = activeBots[(i + 1) % activeBots.length]!;
        const dist = hexDistance(
          attacker.homeQ,
          attacker.homeR,
          defender.homeQ,
          defender.homeR,
        );
        const maxRange = Math.max(4, dist);
        try {
          const res = await attacker.agent.launchStealthMarch(
            attacker.homeQ,
            attacker.homeR,
            defender.homeQ,
            defender.homeR,
            attacker.blueprint.raidSquad,
            maxRange,
          );
          attacker.marchId = res.march.id;
          attacker.marchEtaAt = res.march.etaAt;
        } catch (err) {
          console.warn(
            `[arenaDemo] Shard #${realmId} ${attacker.blueprint.callsign} launchStealthMarch failed:`,
            err instanceof Error ? err.message : err,
          );
        }
        await sleep(600);
      }

      // Keep defense watchers alive briefly so arriving raids reveal cleanly if ETA is short
      const now = Date.now();
      const soonestEta = activeBots
        .map((b) => b.marchEtaAt)
        .filter((eta): eta is number => typeof eta === 'number')
        .sort((a, b) => a - b)[0];
      if (soonestEta && soonestEta - now < 6500) {
        await sleep(Math.max(1000, soonestEta - now + 400));
        for (const bot of activeBots) {
          if (bot.marchId && bot.marchEtaAt && Date.now() >= bot.marchEtaAt) {
            try {
              await bot.agent.revealMarch(bot.marchId);
            } catch {
              // Non-fatal if already revealed or out of window
            }
          }
        }
        await sleep(1800);
      } else {
        await sleep(3500);
      }
    }
  } finally {
    for (const bot of bots) {
      bot.agent.stopDefenseWatcher();
    }
    runningShards.delete(realmId);
  }
}

/**
 * Spawns autonomous external agents using `@hex-and-dagger/agent-sdk` (`HexDaggerAgent`)
 * that talk purely over `http://127.0.0.1:${port}` with real Ed25519 Stellar keypairs and
 * real local BN254 Groth16 proofs (`garrison_commit`, `scout_response`, `stealth_march`).
 */
export function startLiveAgentArenaDemo(params: StartArenaDemoParams): StartArenaDemoResult {
  const { port, realmId } = params;
  if (runningShards.has(realmId)) {
    return { ok: true, alreadyRunning: true, realmId };
  }
  runningShards.add(realmId);

  const count = Math.max(2, Math.min(BOT_BLUEPRINTS.length, Math.trunc(params.agentCount ?? 3)));
  const nodeUrl = `http://127.0.0.1:${port}`;
  const bots: ActiveBot[] = BOT_BLUEPRINTS.slice(0, count).map((blueprint) => ({
    blueprint,
    agent: new HexDaggerAgent({
      nodeUrl,
      realmId,
      callsign: blueprint.callsign,
      color: blueprint.color,
      isAgent: true,
      signRequests: true,
    }),
  }));

  void runArenaDemoSequence(realmId, bots).catch((err) => {
    console.warn(
      `[arenaDemo] Shard #${realmId} sequence error:`,
      err instanceof Error ? err.message : err,
    );
  });

  return {
    ok: true,
    started: true,
    realmId,
    agents: bots.map((b) => ({
      callsign: b.blueprint.callsign,
      address: b.agent.address,
      color: b.blueprint.color,
    })),
  };
}
