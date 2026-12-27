/**
 * Balance simulator: plays full seasons between scripted archetypes and solves the
 * hidden-composition combat game. Run with `pnpm sim:balance [seasons]`.
 */
import {
  UNIT_SPECS, hexDistance, resolveCombat, totalSquadUnits,
  formatDuration, type SeasonPace, type RiftDungeon, type Squad, type TileState, type TrapType, type UnitKey,
} from '@hex-and-dagger/game-core';
import {
  addLord, advance, claim, launch, makeEngine, now, reveal, seal, squad, type OpenEngine,
} from './harness.js';

const KEYS: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];

// Small seeded RNG so runs are repeatable.
let rngState = 1;
function rand(): number {
  rngState = (rngState * 1664525 + 1013904223) >>> 0;
  return rngState / 2 ** 32;
}
const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!;

function comps(n: number): Squad[] {
  const out: Squad[] = [];
  const step = n / 4;
  for (let v = 0; v <= 4; v++)
    for (let r = 0; r <= 4 - v; r++)
      for (let a = 0; a <= 4 - v - r; a++) out.push(squad(v * step, r * step, a * step, (4 - v - r - a) * step));
  return out;
}

const hexByte = (b: number) => b.toString(16).padStart(2, '0');
const rollHex = (b: number) => '00'.repeat(3) + hexByte(b) + '00'.repeat(28);

function winChance(attacker: Squad, defender: Squad, trap: TrapType, keep: number): number {
  let wins = 0;
  const N = 9;
  for (let i = 0; i < N; i++) {
    const res = resolveCombat({
      attacker, defender, defenderTrap: trap, defenderKeepLevel: keep, defenderBiome: 'meadow',
      defenderRouted: false, drandHex: rollHex(Math.round((i * 255) / (N - 1))), activeCataclysm: null,
    });
    if (res.attackerWins) wins += 1;
  }
  return wins / N;
}

/** Fictitious play on the attacker-composition vs (defender-composition × trap) game. */
export function solveCombat(keep: number, atkUnits: number, defUnits: number, rounds = 40_000) {
  const atk = comps(atkUnits);
  const def = comps(defUnits).flatMap((s) => ([0, 1, 2, 3] as TrapType[]).map((trap) => ({ s, trap })));
  const m = atk.map((a) => def.map((x) => winChance(a, x.s, x.trap, keep)));
  const aCount = new Array(atk.length).fill(0);
  const dCount = new Array(def.length).fill(0);
  const aPay = new Array(atk.length).fill(0);
  const dPay = new Array(def.length).fill(0);
  let ai = 0;
  let di = 0;
  const T = rounds;
  for (let t = 0; t < T; t++) {
    aCount[ai] += 1;
    dCount[di] += 1;
    for (let i = 0; i < atk.length; i++) aPay[i] += m[i]![di]!;
    for (let j = 0; j < def.length; j++) dPay[j] += m[ai]![j]!;
    ai = aPay.indexOf(Math.max(...aPay));
    di = dPay.indexOf(Math.min(...dPay));
  }
  const share = (rows: Array<{ s: Squad; w: number }>) =>
    Object.fromEntries(KEYS.map((k) => {
      const tot = rows.reduce((n, x) => n + x.w * totalSquadUnits(x.s), 0);
      return [UNIT_SPECS[k].name, Math.round((100 * rows.reduce((n, x) => n + x.w * x.s[k], 0)) / tot)];
    }));
  const traps = [0, 0, 0, 0];
  def.forEach((x, j) => { traps[x.trap] += (100 * dCount[j]) / T; });
  return {
    attackerWinPct: Math.round((100 * (Math.max(...aPay) + Math.min(...dPay))) / (2 * T)),
    attackMix: share(atk.map((s, i) => ({ s, w: aCount[i] }))),
    defenseMix: share(def.map((x, j) => ({ s: x.s, w: dCount[j] }))),
    trapMix: { none: Math.round(traps[0]!), spikes: Math.round(traps[1]!), snare: Math.round(traps[2]!), decoy: Math.round(traps[3]!) },
  };
}

type Style = 'turtle' | 'rifter' | 'warlord' | 'balanced';
const STYLES: Style[] = ['turtle', 'rifter', 'warlord', 'balanced'];

interface Bot { address: string; style: Style; pending: Array<{ id: string; etaAt: number; q: number; r: number; s: Squad }> }

function bestSquad(n: number, guard: Squad, biome: TileState['biome']): { s: Squad; margin: number } {
  let best = { s: squad(n), margin: 0 };
  for (let k = 0; k < 4; k++) {
    for (let j = 0; j < 4; j++) {
      const s = squad();
      s[KEYS[k]!] += Math.ceil(n / 2);
      s[KEYS[j]!] += Math.floor(n / 2);
      const res = resolveCombat({
        attacker: s, defender: guard, defenderTrap: 0, defenderKeepLevel: 0, defenderBiome: biome,
        defenderRouted: false, drandHex: rollHex(127), activeCataclysm: null,
      });
      const margin = res.attackerPower / Math.max(1, res.defenderPower);
      if (margin > best.margin) best = { s, margin };
    }
  }
  return best;
}

function randomSquad(n: number): Squad {
  const s = squad();
  const a = pick(KEYS);
  const b = pick(KEYS);
  s[a] += Math.ceil(n / 2);
  s[b] += Math.floor(n / 2);
  return s;
}

const attempt = async (fn: () => unknown) => {
  try { return await fn(); } catch { return null; }
};

async function act(e: OpenEngine, bot: Bot): Promise<void> {
  const { address, style } = bot;
  const lord = e.lords[address];
  const owned: TileState[] = e.tiles.filter((t: TileState) => t.owner === address);

  for (const m of [...bot.pending]) {
    if (now() < m.etaAt) continue;
    const res = (await attempt(() => reveal(e, address, m.id, m.q, m.r, m.s))) as { ok?: boolean } | null;
    if (res || now() > m.etaAt + e.rules.recallMs - 10_000) bot.pending = bot.pending.filter((x) => x.id !== m.id);
  }
  // Everyone is online: sieges are answered straight away with the best public guess.
  for (const march of e.marches) {
    if (march.status !== 'awaiting_defender_reveal') continue;
    const tile = e.getTile(march.revealedTargetQ, march.revealedTargetR);
    const rift = e.getActiveRiftAt(tile.q, tile.r);
    const defender = rift?.status === 'claimed' ? rift.claimer : tile.owner;
    if (defender !== address) continue;
    await attempt(() => e.resolveBattle({
      address, marchId: march.id, defenderSquad: randomSquad(tile.reserveUnits), defenderTrap: 0, defenderSalt: '1',
    }));
  }

  if (owned.length === 0) {
    const spots = e.tiles.filter((t: TileState) => t.owner === null && !e.getActiveRiftAt(t.q, t.r));
    await attempt(() => { const t = pick<TileState>(spots); return claim(e, address, t.q, t.r); });
    return;
  }
  await attempt(() => e.harvestAll({ address }));
  for (const t of owned) if (!t.garrisonCommitment) await attempt(() => seal(e, address, t.q, t.r));

  const rifts: RiftDungeon[] = e.rifts;
  for (const rf of rifts) {
    if (rf.status !== 'claimed' || rf.claimer !== address) continue;
    const held = e.getTile(rf.q, rf.r).reserveUnits;
    const choice = held >= rf.tier * 4 ? 'smash_boss' : 'sneak_vault';
    if (!rf.delveChoice) await attempt(() => e.delveRift({ address, riftId: rf.id, choice }));
    if (now() >= rf.collapsesAt) await attempt(() => e.claimRiftCollapse({ address, riftId: rf.id }));
  }

  const upgradeTargets: Record<Style, Array<[string, number]>> = {
    turtle: [['vault', 2], ['keep', 2], ['vault', 3], ['keep', 3]],
    rifter: [['barracks', 2], ['vault', 2], ['keep', 2]],
    warlord: [['barracks', 3], ['keep', 2], ['vault', 2]],
    balanced: [['vault', 2], ['barracks', 2], ['keep', 2]],
  };
  const reserveGold = style === 'turtle' ? 0 : 60;
  for (const t of owned) {
    for (const [s, lvl] of upgradeTargets[style]) {
      if (t.structures[s as 'keep'] < lvl && lord.gold >= 105 + reserveGold) {
        await attempt(() => e.upgradeStructure({ address, q: t.q, r: t.r, structure: s }));
      }
    }
  }

  const home = owned.reduce((x, y) => (y.reserveUnits > x.reserveUnits ? y : x));
  const wantUnits = style === 'turtle' ? 16 : 36;
  if (home.reserveUnits < wantUnits && home.recruitQueue.length < 2) {
    const cheapest = KEYS.reduce((x, y) => (UNIT_SPECS[y].cost < UNIT_SPECS[x].cost ? y : x));
    const n = Math.min(8, Math.floor(lord.gold / UNIT_SPECS[cheapest].cost));
    if (n >= 3) await attempt(() => e.recruit({ address, q: home.q, r: home.r, unit: cheapest, count: n }));
  }

  if (bot.pending.length >= 2) return;
  const maxTiles = { turtle: 8, rifter: 8, warlord: 12, balanced: 10 }[style];
  for (const from of [...owned].sort((x, y) => y.reserveUnits - x.reserveUnits).slice(0, 3)) {
    const avail = from.reserveUnits - (style === 'warlord' ? 1 : 4);
    if (avail < 5) continue;
    type Goal = { q: number; r: number; s: Squad; value: number };
    const goals: Goal[] = [];
    const inRange = (q: number, r: number) => hexDistance(from.q, from.r, q, r) <= 4 && !(q === from.q && r === from.r);
    for (const rf of rifts) {
      if (rf.status !== 'open' || !inRange(rf.q, rf.r) || style === 'turtle') continue;
      const { s, margin } = bestSquad(avail, rf.guardians, e.getTile(rf.q, rf.r).biome);
      if (margin > 1.15) goals.push({ q: rf.q, r: rf.r, s, value: (style === 'rifter' ? 10 : 6) * rf.tier });
    }
    for (const t of e.tiles as TileState[]) {
      if (!inRange(t.q, t.r) || t.owner === address) continue;
      const rf = e.getActiveRiftAt(t.q, t.r);
      if (rf && rf.status !== 'claimed') continue;
      if (t.owner === null) {
        if (owned.length >= maxTiles) continue;
        const n = Math.min(avail, 14);
        const { s, margin } = bestSquad(n, t.neutralGuards, t.biome);
        if (margin > 1.15) goals.push({ q: t.q, r: t.r, s, value: 3 + rand() });
      } else if (style === 'warlord' || (style === 'balanced' && rf?.status === 'claimed')) {
        if (avail > t.reserveUnits * 1.3) {
          goals.push({ q: t.q, r: t.r, s: randomSquad(avail), value: 5 + (t.isStronghold ? 3 : 0) + (rf ? 4 * rf.tier : 0) });
        }
      }
    }
    if (goals.length === 0) continue;
    const g = goals.reduce((x, y) => (y.value > x.value ? y : x));
    const m = (await attempt(() => launch(e, address, from.q, from.r, g.s))) as { id: string; etaAt: number } | null;
    if (m) bot.pending.push({ ...m, q: g.q, r: g.r, s: g.s });
    return;
  }
}

/**
 * Plays one season. In a campaign nobody is always online: each lord sleeps 8 hours and otherwise
 * checks in every 2-4 hours, spending a few actions each time.
 */
export async function playSeason(seedN: number, pace: SeasonPace = 'blitz') {
  const campaign = pace === 'campaign';
  const step = campaign ? 10 * 60_000 : 2_000;
  const limit = (campaign ? 15 * 24 * 60 : 60) * 60_000;
  rngState = seedN * 7919 + 17;
  advance(1_000_003 * 3);
  const e = await makeEngine({ pace });
  const bots: Bot[] = [];
  const nextVisit = new Map<string, number>();
  const asleep = (b: Bot) => ((now() - start) / 3_600_000 + bots.indexOf(b) * 6) % 24 < 8;
  for (const style of STYLES) bots.push({ address: await addLord(e, style), style, pending: [] });
  const start = now();
  const sources: Record<string, Record<string, number>> = {};
  const emit = e.emit.bind(e);
  e.emit = (type: string, summary: string, p: Record<string, unknown> = {}) => {
    const who = bots.find((b) => b.address === (p.lord ?? p.claimer ?? p.attacker ?? p.address))?.style;
    const kind = {
      domain_harvested: 'passive', rift_surge: 'surge', rift_collapsed: 'collapse',
      rift_battle_resolved: 'riftClaim', rift_delved: 'delve', pvp_battle_resolved: 'pvp',
    }[type];
    const amount = Number(p.totalEssence ?? p.rewardEssence ?? p.essenceBurst ?? p.claimBonusEssence ?? p.essenceAwarded ?? 0);
    if (who && kind && amount) (sources[who] ??= {})[kind] = (sources[who]![kind] ?? 0) + amount;
    return emit(type, summary, p);
  };
  while (!e.crownWinner && now() - start < limit) {
    advance(step);
    await e.tick();
    const order = [...bots].sort(() => rand() - 0.5);
    for (const b of order) {
      if (!campaign) {
        await act(e, b);
      } else if (!asleep(b) && now() >= (nextVisit.get(b.address) ?? 0)) {
        for (let i = 0; i < 4; i++) await act(e, b);
        nextVisit.set(b.address, now() + (2 + 2 * rand()) * 3_600_000);
      }
    }
  }
  return {
    minutes: (now() - start) / 60_000,
    winner: bots.find((b) => b.address === e.crownWinner?.address)?.style ?? 'none',
    essence: Object.fromEntries(bots.map((b) => [b.style, e.lords[b.address].essence])),
    reason: (e.crownWinner?.reason ?? 'timeout') as string,
    sources,
  };
}

if (process.argv[1] && /testkit[\\/]sim\.ts$/.test(process.argv[1])) {
  const pace: SeasonPace = process.argv.includes('campaign') ? 'campaign' : 'blitz';
  const n = Number(process.argv.find((a) => /^\d+$/.test(a))) || 60;
  console.log('--- Hidden-composition combat equilibrium ---');
  for (const [keep, atk, def] of [[0, 20, 20], [1, 24, 20], [2, 28, 20], [3, 32, 20]] as const) {
    console.log(`${atk} v ${def}, Keep ${keep}:`, JSON.stringify(solveCombat(keep, atk, def)));
  }
  if (process.argv[2] === 'combat') process.exit(0);
  console.log(`--- ${n} four-lord ${pace} seasons ---`);
  const wins: Record<string, number> = {};
  const mins: number[] = [];
  const ess: Record<string, number> = {};
  const src: Record<string, Record<string, number>> = {};
  const routes: Record<string, number> = {};
  for (let i = 1; i <= n; i++) {
    const r = await playSeason(i, pace);
    wins[r.winner] = (wins[r.winner] ?? 0) + 1;
    mins.push(r.minutes);
    const route = r.reason.startsWith('Reached') ? 'essence' : r.reason.startsWith('Controlled') ? 'deeds' : r.reason.startsWith('Led') ? 'points' : 'timeout';
    routes[route] = (routes[route] ?? 0) + 1;
    for (const [style, kinds] of Object.entries(r.sources)) {
      for (const [k, v] of Object.entries(kinds)) ((src[style] ??= {})[k] ??= 0), (src[style]![k]! += v / n);
    }
    for (const [k, v] of Object.entries(r.essence)) ess[k] = (ess[k] ?? 0) + (v as number) / n;
  }
  mins.sort((a, b) => a - b);
  console.log('wins:', JSON.stringify(wins), 'routes:', JSON.stringify(routes));
  for (const [style, kinds] of Object.entries(src)) {
    console.log(`  essence sources, ${style}:`, JSON.stringify(Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, Math.round(v)]))));
  }
  const at = (p: number) => formatDuration(mins[Math.floor(n * p)]! * 60_000);
  console.log(`season length: p10=${at(0.1)} median=${at(0.5)} p90=${at(0.9)}`);
  console.log('avg final essence:', JSON.stringify(Object.fromEntries(Object.entries(ess).map(([k, v]) => [k, Math.round(v)]))));
  process.exit(0);
}
