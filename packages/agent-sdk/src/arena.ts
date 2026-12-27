import { fileURLToPath } from 'node:url';
import {
  UNIT_SPECS,
  hexDistance,
  hexNeighbors,
  totalSquadUnits,
  type ProofReceipt,
  type RealmSnapshot,
  type ScoutQueryType,
  type Squad,
  type StructureKind,
  type TileState,
  type TrapType,
  type UnitKey,
} from '@hex-and-dagger/game-core';
import { HexDaggerAgent } from './index.js';

interface ArenaConfig {
  agents: number;
  durationSec: number;
  nodeUrl: string;
  realmId: number;
}

interface AgentRosterEntry {
  callsign: string;
  color: string;
  trap: TrapType;
  anchorFrac: [number, number];
}

const ROSTER: AgentRosterEntry[] = [
  { callsign: 'Aegis-NW', color: '#38bdf8', trap: 1, anchorFrac: [0.18, 0.18] },
  { callsign: 'Viper-NE', color: '#f43f5e', trap: 3, anchorFrac: [0.82, 0.18] },
  { callsign: 'Bramble-SW', color: '#22c55e', trap: 2, anchorFrac: [0.18, 0.82] },
  { callsign: 'Ember-SE', color: '#fb923c', trap: 1, anchorFrac: [0.82, 0.82] },
  { callsign: 'Hexblade-Mid', color: '#a855f7', trap: 3, anchorFrac: [0.5, 0.25] },
  { callsign: 'Moss-W', color: '#14b8a6', trap: 2, anchorFrac: [0.15, 0.5] },
  { callsign: 'Spark-E', color: '#facc15', trap: 1, anchorFrac: [0.85, 0.5] },
  { callsign: 'Cobalt-S', color: '#ec4899', trap: 3, anchorFrac: [0.5, 0.82] },
];

const UNIT_KEYS: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv: string[]): ArenaConfig {
  let agents = 5;
  let durationSec = 30;
  let nodeUrl = process.env.HEX_NODE_URL ?? 'http://localhost:3001';
  let realmId = Number(process.env.HEX_REALM_ID) || 1;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--agents' && argv[i + 1]) {
      agents = Math.max(1, Math.min(8, Number(argv[++i]) || 5));
    } else if (arg.startsWith('--agents=')) {
      agents = Math.max(1, Math.min(8, Number(arg.split('=')[1]) || 5));
    } else if (arg === '--duration' && argv[i + 1]) {
      durationSec = Math.max(5, Math.min(600, Number(argv[++i]) || 30));
    } else if (arg.startsWith('--duration=')) {
      durationSec = Math.max(5, Math.min(600, Number(arg.split('=')[1]) || 30));
    } else if (arg === '--node' && argv[i + 1]) {
      nodeUrl = argv[++i];
    } else if (arg.startsWith('--node=')) {
      nodeUrl = arg.slice('--node='.length);
    } else if (arg === '--realm' && argv[i + 1]) {
      realmId = Math.max(1, Number(argv[++i]) || 1);
    } else if (arg.startsWith('--realm=')) {
      realmId = Math.max(1, Number(arg.split('=')[1]) || 1);
    }
  }

  return { agents, durationSec, nodeUrl, realmId };
}

function dominantUnit(squad: Squad): UnitKey {
  let best: UnitKey = 'vanguard';
  let max = -1;
  for (const k of UNIT_KEYS) {
    if (squad[k] > max) {
      max = squad[k];
      best = k;
    }
  }
  return best;
}

function buildCounterSquad(total: number, enemy: Squad): Squad {
  const dom = dominantUnit(enemy);
  const counter: UnitKey =
    dom === 'ranger'
      ? 'raider'
      : dom === 'vanguard'
        ? 'ranger'
        : dom === 'arcanist'
          ? 'raider'
          : 'vanguard';

  const squad: Squad = { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };
  const mainCount = Math.max(1, Math.ceil(total * 0.55));
  squad[counter] = mainCount;

  let rem = total - mainCount;
  const flexOrder: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'].filter(
    (k): k is UnitKey => k !== counter,
  );
  let idx = 0;
  while (rem > 0) {
    squad[flexOrder[idx % flexOrder.length]] += 1;
    rem -= 1;
    idx += 1;
  }
  return squad;
}

function buildBalancedSquad(total: number): Squad {
  const squad: Squad = { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };
  for (let i = 0; i < total; i++) {
    squad[UNIT_KEYS[i % UNIT_KEYS.length]] += 1;
  }
  return squad;
}

function estimateSquadPower(s: Squad): number {
  return (
    s.vanguard * UNIT_SPECS.vanguard.power +
    s.ranger * UNIT_SPECS.ranger.power +
    s.arcanist * UNIT_SPECS.arcanist.power +
    s.raider * UNIT_SPECS.raider.power
  );
}

function pickQuadrantTile(
  realm: RealmSnapshot,
  anchorFrac: [number, number],
  taken: Set<string>,
  minDist = 3,
): TileState {
  const targetQ = Math.round(anchorFrac[0] * (realm.gridSize - 1));
  const targetR = Math.round(anchorFrac[1] * (realm.gridSize - 1));
  const activeRifts = new Set(
    realm.rifts.filter((rf) => rf.status !== 'collapsed').map((rf) => `${rf.q},${rf.r}`),
  );
  const takenCoords = Array.from(taken).map((k) => {
    const [q, r] = k.split(',').map(Number);
    return { q, r };
  });

  const candidates = realm.tiles.filter(
    (t) =>
      t.owner === null &&
      !activeRifts.has(`${t.q},${t.r}`) &&
      !taken.has(`${t.q},${t.r}`),
  );

  const spaced = candidates.filter((t) =>
    takenCoords.every((c) => hexDistance(t.q, t.r, c.q, c.r) >= minDist),
  );
  const pool = spaced.length > 0 ? spaced : candidates;
  if (pool.length === 0) {
    throw new Error('No available unowned non-Rift tiles left to claim a Stronghold');
  }

  pool.sort(
    (a, b) =>
      hexDistance(a.q, a.r, targetQ, targetR) - hexDistance(b.q, b.r, targetQ, targetR),
  );
  return pool[0];
}

interface ArenaStats {
  proofsByCircuit: Record<ProofReceipt['circuit'], number>;
  totalProofs: number;
  tilesCaptured: number;
  riftsClaimed: number;
  riftsDelved: number;
  riftsExtracted: number;
  scoutsSent: number;
  scoutsAnswered: number;
  harvestCalls: number;
  reinforcementsSent: number;
  upgradesDone: number;
  recruitsQueued: number;
  totalErrors: number;
}

export async function runArena(config: ArenaConfig): Promise<void> {
  const { agents: agentCount, durationSec, nodeUrl, realmId } = config;
  console.log('====================================================================');
  console.log(`  HEX & DAGGER — ${agentCount}-Wallet Autonomous External Agent Arena`);
  console.log(`  World Node: ${nodeUrl} | Realm #${realmId} | Duration: ${durationSec}s`);
  console.log('  Mode: 100% Public HexDaggerAgent SDK (zero server privileges)');
  console.log('====================================================================\n');

  const stats: ArenaStats = {
    proofsByCircuit: { garrison_commit: 0, scout_response: 0, stealth_march: 0 },
    totalProofs: 0,
    tilesCaptured: 0,
    riftsClaimed: 0,
    riftsDelved: 0,
    riftsExtracted: 0,
    scoutsSent: 0,
    scoutsAnswered: 0,
    harvestCalls: 0,
    reinforcementsSent: 0,
    upgradesDone: 0,
    recruitsQueued: 0,
    totalErrors: 0,
  };

  const trackProof = (circuit: ProofReceipt['circuit']) => {
    stats.totalProofs += 1;
    stats.proofsByCircuit[circuit] += 1;
  };

  const agents: Array<{
    agent: HexDaggerAgent;
    entry: AgentRosterEntry;
    homeQ: number;
    homeR: number;
    scoutedTiles: Set<string>;
    targetedCoords: Set<string>;
    lastHarvestAt: number;
    lastScoutAt: number;
    busy: boolean;
  }> = [];

  for (let i = 0; i < agentCount; i++) {
    const entry = ROSTER[i] ?? {
      callsign: `Bot-${i + 1}`,
      color: '#38bdf8',
      trap: ((i % 3) + 1) as TrapType,
      anchorFrac: [(i * 0.23 + 0.15) % 0.85 + 0.08, (i * 0.37 + 0.2) % 0.8 + 0.1],
    };
    const agent = new HexDaggerAgent({
      nodeUrl,
      realmId,
      callsign: entry.callsign,
      color: entry.color,
      isAgent: true,
      signRequests: true,
    });
    agents.push({
      agent,
      entry,
      homeQ: 0,
      homeR: 0,
      scoutedTiles: new Set(),
      targetedCoords: new Set(),
      lastHarvestAt: 0,
      lastScoutAt: 0,
      busy: false,
    });
  }

  try {
    // 1. Health check & register all independent Ed25519 wallets
    const health = await agents[0].agent.getHealth();
    const initialRealm = await agents[0].agent.getRealm();
    console.log(
      `[Arena] Connected to "${initialRealm.name}" (${initialRealm.gridSize}×${initialRealm.gridSize}) | drand=${health.latestDrand.source} #${health.latestDrand.round}`,
    );

    await Promise.all(agents.map((a) => a.agent.register()));
    console.log(`[Arena] Registered ${agents.length} independent Stellar Ed25519 wallets.`);

    // 2. Claim Strongholds in distinct quadrants with REAL Groth16 proofs
    const taken = new Set<string>();

    for (const slot of agents) {
      // Every agent settles in the clearing the fog shows it
      const tile = pickQuadrantTile(await slot.agent.getRealm(), slot.entry.anchorFrac, taken);
      taken.add(`${tile.q},${tile.r}`);
      slot.homeQ = tile.q;
      slot.homeR = tile.r;

      const starterSquad = buildBalancedSquad(10);
      const claim = await slot.agent.claimStronghold(tile.q, tile.r, starterSquad, slot.entry.trap);
      trackProof('garrison_commit');
      console.log(
        `  • ${slot.entry.callsign.padEnd(13)} claimed Stronghold (${tile.q},${tile.r}) [${tile.biome}] T${claim.tile.threatTier} (${claim.proveTimeMs}ms Groth16)`,
      );

      // Start automated ZK defense watcher for every agent
      slot.agent.startDefenseWatcher({
        pollIntervalMs: 1200,
        onScoutAnswered: (scout, receipt) => {
          trackProof('scout_response');
          stats.scoutsAnswered += 1;
          console.log(
            `  [ZK Scout] ${slot.entry.callsign} answered query on (${scout.q},${scout.r}): ${scout.meetsThreshold} (${receipt.provingMs ?? 0}ms)`,
          );
        },
        onBattleResolved: (march) => {
          console.log(`  [Defense]  ${slot.entry.callsign}: ${march.outcomeSummary}`);
        },
        onError: () => {
          stats.totalErrors += 1;
        },
      });
    }

    const endAt = Date.now() + durationSec * 1000;
    console.log(`\n[Arena] Simulation running for ${durationSec}s...\n`);

    const stepAgent = async (slot: (typeof agents)[number]) => {
      if (slot.busy || Date.now() >= endAt) return;
      slot.busy = true;
      try {
        const realm = await slot.agent.getRealm();
        const me = realm.lords[slot.agent.address];
        if (!me) return;

        const now = Date.now();
        const myTiles = realm.tiles.filter((t) => t.owner === slot.agent.address);
        const myRifts = realm.rifts.filter(
          (rf) => rf.status === 'claimed' && rf.claimer === slot.agent.address,
        );

        // 1. Reveal any arrived Stealth Marches owned by this agent
        const readyMarches = realm.marches.filter(
          (m) =>
            m.attacker === slot.agent.address &&
            m.status === 'marching' &&
            now >= m.etaAt &&
            slot.agent.getMarchWitness(m.id),
        );
        for (const march of readyMarches) {
          try {
            const res = await slot.agent.revealMarch(march.id);
            if (res.march.revealedTargetQ !== undefined && res.march.revealedTargetR !== undefined) {
              slot.targetedCoords.delete(`${res.march.revealedTargetQ},${res.march.revealedTargetR}`);
            }
            if (res.rift && res.rift.claimer === slot.agent.address) {
              stats.riftsClaimed += 1;
              stats.tilesCaptured += 1;
              console.log(`  [Rift!]    ${slot.entry.callsign} claimed "${res.rift.name}" at (${res.rift.q},${res.rift.r})!`);
            } else if (res.reinforced) {
              stats.reinforcementsSent += 1;
              console.log(`  [Reinforce] ${slot.entry.callsign} reinforced (${res.tile?.q},${res.tile?.r}) +${res.addedUnits} units`);
            } else if (res.tile && res.tile.owner === slot.agent.address && !res.awaitingDefenderReveal) {
              stats.tilesCaptured += 1;
              console.log(`  [Capture]  ${slot.entry.callsign} captured ${res.tile.biome} (${res.tile.q},${res.tile.r})!`);
            } else if (res.awaitingDefenderReveal) {
              console.log(`  [Siege]    ${slot.entry.callsign} struck (${res.march.revealedTargetQ},${res.march.revealedTargetR})!`);
            }
          } catch {
            // March may have already settled or still be in transit
          }
        }

        // 2. Delve any claimed Rift not yet delved, and extract once ready
        for (const rift of myRifts) {
          if (!rift.delveChoice) {
            const riftTile = realm.tiles.find((t) => t.q === rift.q && t.r === rift.r);
            const choice: 'smash_boss' | 'sneak_vault' =
              (riftTile?.reserveUnits ?? 0) >= rift.tier * 4 ? 'smash_boss' : 'sneak_vault';
            try {
              const delve = await slot.agent.delveRift(rift.id, choice);
              stats.riftsDelved += 1;
              console.log(
                `  [Delve!]   ${slot.entry.callsign} (${choice}) @ "${rift.name}" -> ${delve.outcome}`,
              );
            } catch {
              // Already delved or race — ignore
            }
          }
          if (now >= rift.collapsesAt) {
            try {
              const ext = await slot.agent.claimRiftCollapse(rift.id);
              stats.riftsExtracted += 1;
              console.log(
                `  [Extract]  ${slot.entry.callsign} extracted "${rift.name}" -> +${ext.goldBurst}g +${ext.essenceBurst}e + Relic "${ext.relic.name}"!`,
              );
            } catch {
              // Ignore
            }
          }
        }

        // 3. Periodic empire-wide harvestAll()
        if (myTiles.length > 0 && now - slot.lastHarvestAt >= 7000) {
          slot.lastHarvestAt = now;
          try {
            const h = await slot.agent.harvestAll();
            stats.harvestCalls += 1;
            if (h.totalGold > 0 || h.totalEssence > 0) {
              console.log(
                `  [Harvest]  ${slot.entry.callsign} collected +${h.totalGold}g${h.totalEssence > 0 ? ` +${h.totalEssence}e` : ''} across ${h.tilesHarvested.length} tile(s)`,
              );
            }
          } catch {
            // Ignore
          }
        }

        const primaryTile =
          myTiles.find((t) => t.isStronghold) ??
          [...myTiles].sort((a, b) => b.reserveUnits - a.reserveUnits)[0];
        if (!primaryTile) return;

        // 4. Upgrade a structure if gold is comfortable
        if (me.gold >= 130) {
          const order: StructureKind[] = ['barracks', 'vault', 'watchtower', 'keep'];
          const pick = order.find((s) => primaryTile.structures[s] < 2 && me.gold >= 45 * (primaryTile.structures[s] + 1));
          if (pick) {
            try {
              await slot.agent.upgradeStructure(primaryTile.q, primaryTile.r, pick);
              stats.upgradesDone += 1;
              console.log(
                `  [Upgrade]  ${slot.entry.callsign} upgraded ${pick} to Lv.${primaryTile.structures[pick] + 1} @ (${primaryTile.q},${primaryTile.r})`,
              );
            } catch {
              // Ignore
            }
          }
        }

        // 5. Recruit biome-smart troops on the strongest owned tile
        if (me.gold >= 60 && primaryTile.recruitQueue.length < 2) {
          const unitPick: UnitKey =
            primaryTile.biome === 'meadow'
              ? 'raider'
              : primaryTile.biome === 'crags'
                ? 'ranger'
                : primaryTile.biome === 'marsh'
                  ? 'vanguard'
                  : UNIT_KEYS[(now + slot.homeQ) % UNIT_KEYS.length];
          const count = Math.min(4, Math.floor(me.gold / UNIT_SPECS[unitPick].cost));
          if (count >= 1) {
            try {
              await slot.agent.recruit(primaryTile.q, primaryTile.r, unitPick, count);
              stats.recruitsQueued += 1;
            } catch {
              // Cap or gold race — ignore
            }
          }
        }

        // 6. Re-seal hidden ZK garrison on any owned tile that lost its commitment (e.g. newly captured or post-battle)
        const unsealed = myTiles.find((t) => !t.garrisonCommitment && t.reserveUnits >= 2);
        if (unsealed) {
          try {
            const sealCount = Math.min(unsealed.reserveUnits, 10);
            const gSquad = buildBalancedSquad(sealCount);
            await slot.agent.commitGarrison(
              unsealed.q,
              unsealed.r,
              gSquad,
              slot.entry.trap,
              unsealed.reserveUnits,
            );
            trackProof('garrison_commit');
          } catch {
            // Ignore race
          }
        }

        // 7. Launch Stealth March: prioritize open Rift in range -> neutral expansion -> frontline reinforce
        const launchOrigin = [...myTiles]
          .filter((t) => t.reserveUnits >= 5)
          .sort((a, b) => b.reserveUnits - a.reserveUnits)[0];

        const activeOwnedMarches = realm.marches.filter(
          (m) => m.attacker === slot.agent.address && m.status === 'marching',
        ).length;

        if (launchOrigin && activeOwnedMarches < 2 && Date.now() < endAt - 3000) {
          // 7a. Open Rift within range 4 (or up to 6 if army is strong)
          const openRift = realm.rifts
            .filter((rf) => rf.status === 'open')
            .map((rf) => ({ rf, dist: hexDistance(launchOrigin.q, launchOrigin.r, rf.q, rf.r) }))
            .filter((x) => x.dist <= 6 && launchOrigin.reserveUnits >= totalSquadUnits(x.rf.guardians) + 1)
            .sort((a, b) => a.dist - b.dist)[0];

          if (openRift) {
            const sendCount = Math.min(
              launchOrigin.reserveUnits - 1,
              Math.max(totalSquadUnits(openRift.rf.guardians) + 2, 6),
            );
            const squad = buildCounterSquad(sendCount, openRift.rf.guardians);
            try {
              const march = await slot.agent.launchStealthMarch(
                launchOrigin.q,
                launchOrigin.r,
                openRift.rf.q,
                openRift.rf.r,
                squad,
              );
              slot.targetedCoords.add(`${openRift.rf.q},${openRift.rf.r}`);
              trackProof('stealth_march');
              console.log(
                `  [March]    ${slot.entry.callsign} -> Rift "${openRift.rf.name}" (${openRift.rf.q},${openRift.rf.r}) [${sendCount} units, ${march.proveTimeMs}ms Groth16]`,
              );
            } catch {
              // Ignore
            }
          } else {
            // 7b. Nearby neutral tile we can beat with counter-skewed squad
            const neutralTarget = realm.tiles
              .filter(
                (t) =>
                  t.owner === null &&
                  !slot.targetedCoords.has(`${t.q},${t.r}`) &&
                  !realm.rifts.some((rf) => rf.q === t.q && rf.r === t.r && rf.status !== 'collapsed') &&
                  hexDistance(launchOrigin.q, launchOrigin.r, t.q, t.r) <= 4,
              )
              .map((t) => ({
                tile: t,
                dist: hexDistance(launchOrigin.q, launchOrigin.r, t.q, t.r),
                guardPow: estimateSquadPower(t.neutralGuards),
              }))
              .sort((a, b) => a.dist - b.dist || a.guardPow - b.guardPow)[0];

            if (neutralTarget) {
              const needed = Math.max(4, Math.ceil(neutralTarget.guardPow / 13) + 1);
              if (launchOrigin.reserveUnits >= needed + 1) {
                const squad = buildCounterSquad(needed, neutralTarget.tile.neutralGuards);
                try {
                  const march = await slot.agent.launchStealthMarch(
                    launchOrigin.q,
                    launchOrigin.r,
                    neutralTarget.tile.q,
                    neutralTarget.tile.r,
                    squad,
                  );
                  slot.targetedCoords.add(`${neutralTarget.tile.q},${neutralTarget.tile.r}`);
                  trackProof('stealth_march');
                  console.log(
                    `  [Expand]   ${slot.entry.callsign} -> ${neutralTarget.tile.biome} (${neutralTarget.tile.q},${neutralTarget.tile.r}) [${needed} ${dominantUnit(squad)}-led, ${march.proveTimeMs}ms Groth16]`,
                  );
                } catch {
                  // Ignore
                }
              }
            } else if (myTiles.length >= 2 && launchOrigin.reserveUnits >= 8) {
              // 7c. Reinforce a frontline/smaller owned tile within range 4
              const weakAlly = myTiles
                .filter(
                  (t) =>
                    (t.q !== launchOrigin.q || t.r !== launchOrigin.r) &&
                    t.reserveUnits < 5 &&
                    hexDistance(launchOrigin.q, launchOrigin.r, t.q, t.r) <= 4,
                )[0];
              if (weakAlly) {
                try {
                  await slot.agent.launchStealthMarch(
                    launchOrigin.q,
                    launchOrigin.r,
                    weakAlly.q,
                    weakAlly.r,
                    buildBalancedSquad(3),
                  );
                  trackProof('stealth_march');
                } catch {
                  // Ignore
                }
              }
            }
          }
        }

        // Push the fog back: agents only see what they have explored
        if ((me.scanEnergy ?? 0) > 0) {
          const known = new Set(realm.tiles.map((t) => `${t.q},${t.r}`));
          const edge = realm.tiles
            .filter((t) => hexDistance(primaryTile.q, primaryTile.r, t.q, t.r) <= 4)
            .flatMap((t) => hexNeighbors(t.q, t.r, realm.gridSize))
            .find((c) => !known.has(`${c.q},${c.r}`));
          if (edge) await slot.agent.exploreTile(edge.q, edge.r).catch(() => {});
        }

        // 8. Scout a rival sealed tile periodically
        if (me.gold >= 30 && now - slot.lastScoutAt >= 9000) {
          const rivalTile = realm.tiles.find(
            (t) =>
              t.owner !== null &&
              t.owner !== slot.agent.address &&
              Boolean(t.garrisonCommitment) &&
              !slot.scoutedTiles.has(`${t.q},${t.r}`),
          );
          if (rivalTile) {
            slot.lastScoutAt = now;
            slot.scoutedTiles.add(`${rivalTile.q},${rivalTile.r}`);
            const qType = (Math.floor(now / 1000) % 5) as ScoutQueryType;
            try {
              await slot.agent.requestScout(rivalTile.q, rivalTile.r, qType, qType === 4 ? 1 : 2);
              stats.scoutsSent += 1;
            } catch {
              // Ignore
            }
          }
        }
      } catch {
        stats.totalErrors += 1;
      } finally {
        slot.busy = false;
      }
    };

    // Staggered loop so proofs interleave smoothly across the duration
    while (Date.now() < endAt) {
      for (const slot of agents) {
        if (Date.now() >= endAt) break;
        void stepAgent(slot);
        await sleep(700);
      }
    }

    // Brief grace window to let any final in-flight marches reveal/settle
    const graceEnd = Date.now() + 2500;
    while (Date.now() < graceEnd) {
      await Promise.all(
        agents.map(async (slot) => {
          try {
            const realm = await slot.agent.getRealm();
            const ready = realm.marches.filter(
              (m) =>
                m.attacker === slot.agent.address &&
                m.status === 'marching' &&
                Date.now() >= m.etaAt &&
                slot.agent.getMarchWitness(m.id),
            );
            for (const m of ready) {
              try {
                const res = await slot.agent.revealMarch(m.id);
                if (res.rift && res.rift.claimer === slot.agent.address) {
                  stats.riftsClaimed += 1;
                  stats.tilesCaptured += 1;
                } else if (res.reinforced) {
                  stats.reinforcementsSent += 1;
                } else if (res.tile && res.tile.owner === slot.agent.address && !res.awaitingDefenderReveal) {
                  stats.tilesCaptured += 1;
                }
              } catch {
                // Ignore
              }
            }
          } catch {
            // Ignore
          }
        }),
      );
      await sleep(800);
    }

    // Rivals' purses and distant hexes are hidden, so every agent reports its own
    const finalSnaps = await Promise.all(agents.map((slot) => slot.agent.getRealm()));
    const finalSnap = finalSnaps[0];

    console.log('\n====================================================================');
    console.log('  ARENA SUMMARY — MULTI-WALLET AUTONOMOUS STRESS-TEST COMPLETE');
    console.log('====================================================================');
    console.log(
      `  Real BN254 Groth16 Proofs Verified: ${stats.totalProofs} ` +
        `(garrison=${stats.proofsByCircuit.garrison_commit}, ` +
        `march=${stats.proofsByCircuit.stealth_march}, ` +
        `scout=${stats.proofsByCircuit.scout_response})`,
    );
    console.log(
      `  Tiles Captured: ${stats.tilesCaptured} | Rifts Claimed: ${stats.riftsClaimed} | Rifts Delved: ${stats.riftsDelved} | Rifts Extracted: ${stats.riftsExtracted}`,
    );
    console.log(
      `  Scouts Sent/Answered: ${stats.scoutsSent}/${stats.scoutsAnswered} | ` +
        `harvestAll(): ${stats.harvestCalls} | Upgrades: ${stats.upgradesDone} | Recruits: ${stats.recruitsQueued}`,
    );
    console.log(
      `  drand Round: #${finalSnap.latestDrand.round} (${finalSnap.latestDrand.source}) | Errors: ${stats.totalErrors}`,
    );
    console.log('--------------------------------------------------------------------');
    console.log('  Rank  Callsign       Wallet    Tiles   Gold   Ess  Wins  Rifts  Relics');
    console.log('--------------------------------------------------------------------');

    const rows = agents
      .map((slot, i) => {
        const finalSnap = finalSnaps[i];
        const lord = finalSnap.lords[slot.agent.address];
        const tilesOwned = finalSnap.tiles.filter((t) => t.owner === slot.agent.address).length;
        const relicsHeld = finalSnap.relics.filter((r) => r.owner === slot.agent.address).length;
        const score = tilesOwned * 100 + (lord?.essence ?? 0) * 2 + (lord?.riftsClaimed ?? 0) * 150 + (lord?.gold ?? 0) * 0.25;
        return {
          callsign: slot.entry.callsign,
          addr: slot.agent.address.slice(0, 8),
          tilesOwned,
          gold: lord?.gold ?? 0,
          essence: lord?.essence ?? 0,
          victories: lord?.victories ?? 0,
          riftsClaimed: lord?.riftsClaimed ?? 0,
          relicsHeld,
          score,
        };
      })
      .sort((a, b) => b.score - a.score);

    rows.forEach((row, idx) => {
      console.log(
        `   #${idx + 1}   ${row.callsign.padEnd(13)} ${row.addr}  ${String(row.tilesOwned).padStart(5)}  ${String(row.gold).padStart(5)}  ${String(row.essence).padStart(4)}  ${String(row.victories).padStart(4)}  ${String(row.riftsClaimed).padStart(5)}  ${String(row.relicsHeld).padStart(6)}`,
      );
    });
    console.log('====================================================================\n');
  } finally {
    for (const slot of agents) {
      slot.agent.stopDefenseWatcher();
    }
  }
}

const isDirectEntry =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectEntry) {
  const cfg = parseArgs(process.argv.slice(2));
  runArena(cfg)
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      console.error('\n[ARENA FAILED]', err);
      process.exit(1);
    });
}
