/**
 * Game-mechanics regression suite. Every case here was a reproducible exploit, dead rule or
 * unfair outcome before it was fixed; see docs/AUDIT.md.
 */
import assert from 'node:assert/strict';
import {
  addLord, advance, claim, clearRifts, grant, launch, makeEngine, now, reveal, run, seal, size, squad,
  type OpenEngine,
} from './testkit/harness.js';

let failed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`[PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`[FAIL] ${name}\n       ${(err instanceof Error ? err.message : String(err)).split('\n').join('\n       ')}`);
  }
}

async function duel(): Promise<{ e: OpenEngine; a: string; b: string }> {
  const e = await makeEngine();
  clearRifts(e);
  const a = await addLord(e, 'Attacker');
  const b = await addLord(e, 'Defender');
  e.activeCataclysm = null;
  return { e, a, b };
}

await test('harvest spam cannot mint gold faster than the advertised yield', async () => {
  const { e, a } = await duel();
  for (let q = 1; q <= 4; q++) grant(e, a, q, 1);
  const income = e.computeLordEconomy(a).netIncomePerMin;
  const before = e.lords[a].gold;
  for (let i = 0; i < 240; i++) {
    advance(250);
    try { e.harvestAll({ address: a }); } catch { /* nothing accrued yet */ }
  }
  const gained = e.lords[a].gold - before;
  assert.ok(gained <= income * 1.1 + 4, `240 clicks in 1 min minted ${gained}g; advertised net income is ${income}g/min`);
  assert.ok(gained >= income * 0.8, `frequent harvesting must not lose income either (${gained}g vs ${income}g)`);
});

await test('single-tile harvest spam is bounded too', async () => {
  const { e, a } = await duel();
  grant(e, a, 1, 1);
  const income = e.computeLordEconomy(a).netIncomePerMin;
  const before = e.lords[a].gold;
  for (let i = 0; i < 240; i++) {
    advance(250);
    try { e.harvest({ address: a, q: 1, r: 1 }); } catch { /* nothing accrued yet */ }
  }
  const gained = e.lords[a].gold - before;
  assert.ok(gained <= income * 1.1 + 2, `minted ${gained}g vs ${income}g/min`);
});

await test('a lord who is away for a day cannot win the Crown with one harvest', async () => {
  const { e, a } = await duel();
  const t = grant(e, a, 1, 1);
  t.structures = { keep: 3, barracks: 0, watchtower: 0, vault: 3 };
  advance(24 * 60 * 60_000);
  e.harvestAll({ address: a });
  assert.equal(e.crownWinner, null, `won with ${e.lords[a].essence} Essence from a single AFK harvest`);
});

await test('double-submitting a reveal cannot duplicate troops', async () => {
  const { e, a } = await duel();
  grant(e, a, 1, 1, 20);
  grant(e, a, 2, 1, 5);
  const s = squad(10);
  const m = await launch(e, a, 1, 1, s);
  advance(20_000);
  await Promise.allSettled([1, 2, 3].map(() => reveal(e, a, m.id, 2, 1, s)));
  assert.equal(e.getTile(2, 1).reserveUnits, 15);
});

await test('two lords claiming the same hex at once: one wins, the other keeps their bond', async () => {
  const { e, a, b } = await duel();
  const res = await Promise.allSettled([claim(e, a, 3, 3), claim(e, b, 3, 3)]);
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
  const loser = e.getTile(3, 3).owner === a ? b : a;
  assert.equal(e.lords[loser].gold, 250);
  assert.equal(e.lords[loser].bondedGold, 0);
});

await test('double-submitting a scout answer pays the defender once', async () => {
  const { e, a, b } = await duel();
  grant(e, b, 2, 2);
  grant(e, a, 2, 3);
  await seal(e, b, 2, 2);
  const { scoutRequest } = e.requestScout({ address: a, q: 2, r: 2, queryType: 0, threshold: 3 });
  const c = e.getTile(2, 2).garrisonCommitment;
  const before = e.lords[b].gold;
  await Promise.allSettled([1, 2, 3].map(() => e.respondScout({
    address: b, requestId: scoutRequest.id, meetsThreshold: true, proof: {}, publicSignals: ['1', c, '0', '3'],
  })));
  assert.equal(e.lords[b].gold - before, 5);
});

await test('scout spam cannot drain an offline lord', async () => {
  const { e, a, b } = await duel();
  grant(e, b, 2, 2);
  grant(e, a, 2, 3);
  await seal(e, b, 2, 2);
  const before = e.lords[b].gold;
  for (let i = 0; i < 25; i++) {
    try { e.requestScout({ address: a, q: 2, r: 2, queryType: i % 5, threshold: 1 }); } catch { /* throttled */ }
  }
  await run(e, 30_000);
  const lost = before - e.lords[b].gold;
  assert.ok(lost <= 10, `offline defender lost ${lost}g to 25 unanswered scouts`);
});

await test('conquering a hex does not hand over the loser\'s recruits in training', async () => {
  const { e, a, b } = await duel();
  grant(e, a, 1, 1, 40);
  grant(e, b, 2, 1, 1);
  const s = squad(10, 10, 10, 10);
  const m = await launch(e, a, 1, 1, s);
  advance(10_000);
  e.recruit({ address: b, q: 2, r: 1, unit: 'vanguard', count: 15 });
  await reveal(e, a, m.id, 2, 1, s);
  await e.resolveBattle({ address: b, marchId: m.id });
  const t = e.getTile(2, 1);
  assert.equal(t.owner, a);
  const held = t.reserveUnits;
  await run(e, 30_000);
  assert.equal(t.reserveUnits, held);
});

await test('losing a Stronghold never strands bonded gold', async () => {
  const { e, a, b } = await duel();
  await claim(e, b, 2, 1);
  const home = e.getTile(2, 1);
  home.spawnShieldUntil = 0;
  home.reserveUnits = 1;
  grant(e, a, 1, 1, 40);
  const s = squad(10, 10, 10, 10);
  const m = await launch(e, a, 1, 1, s);
  advance(20_000);
  await reveal(e, a, m.id, 2, 1, s);
  advance(20_000);
  await e.resolveBattle({ address: a, marchId: m.id });
  assert.equal(home.owner, a);
  assert.equal(e.lords[b].bondedGold, 0, `${e.lords[b].bondedGold}g locked forever`);
});

await test('a defender cannot pick the perfect counter after seeing the attackers', async () => {
  const setup = async (sealed: boolean) => {
    const ctx = await duel();
    grant(ctx.e, ctx.a, 1, 1, 20);
    grant(ctx.e, ctx.b, 2, 1, 20);
    if (sealed) await seal(ctx.e, ctx.b, 2, 1);
    const s = squad(0, 0, 0, 20);
    const m = await launch(ctx.e, ctx.a, 1, 1, s);
    advance(20_000);
    await reveal(ctx.e, ctx.a, m.id, 2, 1, s);
    return { ...ctx, m };
  };

  const open = await setup(false);
  const res = await open.e.resolveBattle({
    address: open.b, marchId: open.m.id, defenderSquad: squad(20), defenderTrap: 1, defenderSalt: '1',
  });
  assert.notDeepEqual(res.battleReport.defenderSquad, squad(20), 'unsealed defender fielded a squad chosen after the reveal');
  assert.equal(res.battleReport.trapTriggered, null);

  const shut = await setup(true);
  await assert.rejects(seal(shut.e, shut.b, 2, 1), /siege/i, 'defender re-sealed mid-siege');
});

await test('sealing is never worse than leaving a hex unsealed, unless the reveal is ignored', async () => {
  const power = async (mode: 'sealed' | 'unsealed' | 'ignored') => {
    const { e, a, b } = await duel();
    grant(e, a, 1, 1, 20);
    grant(e, b, 2, 1, 20);
    if (mode !== 'unsealed') await seal(e, b, 2, 1);
    const s = squad(5, 5, 5, 5);
    const m = await launch(e, a, 1, 1, s);
    advance(20_000);
    await reveal(e, a, m.id, 2, 1, s);
    if (mode === 'sealed') {
      return (await e.resolveBattle({
        address: b, marchId: m.id, defenderSquad: squad(10, 10), defenderTrap: 0, defenderSalt: '1',
      })).battleReport.defenderPower;
    }
    advance(20_000);
    return (await e.resolveBattle({ address: a, marchId: m.id })).battleReport.defenderPower;
  };
  const [sealed, unsealed, ignored] = [await power('sealed'), await power('unsealed'), await power('ignored')];
  assert.ok(sealed > unsealed && unsealed > ignored, `sealed ${sealed}, unsealed ${unsealed}, ignored ${ignored}`);
  assert.ok(ignored > sealed * 0.6, 'being offline should hurt, not forfeit the hex');
});

await test('traps cost their listed price when they spring, and fizzle if unaffordable', async () => {
  const siege = async (gold: number) => {
    const { e, a, b } = await duel();
    grant(e, a, 1, 1, 20);
    grant(e, b, 2, 1, 10);
    await seal(e, b, 2, 1);
    e.lords[b].gold = gold;
    const s = squad(0, 0, 0, 20);
    const m = await launch(e, a, 1, 1, s);
    advance(20_000);
    await reveal(e, a, m.id, 2, 1, s);
    const r = await e.resolveBattle({
      address: b, marchId: m.id, defenderSquad: squad(10), defenderTrap: 1, defenderSalt: '1',
    });
    return { gold: e.lords[b].gold, trap: r.battleReport.trapTriggered };
  };
  const rich = await siege(100);
  assert.equal(rich.gold, 75);
  assert.ok(rich.trap);
  const poor = await siege(10);
  assert.equal(poor.gold, 10);
  assert.equal(poor.trap, null);
});

await test('the battle roll can be verified against the hash published at launch', async () => {
  const { createHash } = await import('node:crypto');
  const { e, a } = await duel();
  grant(e, a, 1, 1, 20);
  const s = squad(10, 5);
  const m = await launch(e, a, 1, 1, s);
  const commit = e.marches[0].rollCommit;
  assert.match(commit, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(e.getSnapshot()).includes(e.rollSecrets.get(m.id)), 'secret leaked before the battle');
  advance(20_000);
  const { battleReport } = await reveal(e, a, m.id, 2, 1, s);
  assert.equal(createHash('sha256').update(battleReport.rollSecret).digest('hex'), commit);
  const roll = createHash('sha256')
    .update(`${battleReport.rollSecret}:${e.latestDrand.randomness}:${m.id}`).digest('hex');
  assert.equal(battleReport.critMultiplierBps, 8800 + Math.floor((parseInt(roll.slice(6, 8), 16) / 255) * 2400));
});

await test('one-critter raids do not chip away a big garrison', async () => {
  const { e, a, b } = await duel();
  grant(e, a, 1, 1, 5);
  grant(e, b, 2, 1, 30);
  const s = squad(1);
  const m = await launch(e, a, 1, 1, s);
  advance(20_000);
  await reveal(e, a, m.id, 2, 1, s);
  advance(20_000);
  await e.resolveBattle({ address: a, marchId: m.id });
  assert.equal(e.getTile(2, 1).reserveUnits, 30);
});

await test('trading a hex between two accounts mints no Essence', async () => {
  const { e, a, b } = await duel();
  grant(e, a, 1, 1, 40);
  grant(e, b, 2, 1, 1);
  const s = squad(10, 10, 10, 10);
  const m = await launch(e, a, 1, 1, s);
  advance(10_000);
  await reveal(e, a, m.id, 2, 1, s);
  await e.resolveBattle({ address: b, marchId: m.id });
  assert.equal(e.lords[a].essence + e.lords[b].essence, 0);
});

await test('a march that reaches a sealed Rift waits instead of being consumed', async () => {
  const { e, a } = await duel();
  grant(e, a, 1, 1, 40);
  e.rifts = [{
    id: 'rift_t', q: 2, r: 1, tier: 1, name: 'T', drandRound: 1, drandRandomness: 'aa', spawnedAt: now(),
    opensAt: now() + 14_000, collapsesAt: now() + 180_000, nextSurgeAt: now() + 60_000, surgeCount: 0,
    guardians: squad(1), claimer: null, claimerCommitment: null, claimerThreatTier: 0, accumulatedEssence: 0,
    status: 'telegraph', relicBonusBps: 0,
  }];
  const s = squad(10, 10);
  const m = await launch(e, a, 1, 1, s);
  advance(11_000);
  await assert.rejects(reveal(e, a, m.id, 2, 1, s), /still sealed/);
  await run(e, 6_000);
  const res = await reveal(e, a, m.id, 2, 1, s);
  assert.equal(res.rift.claimer, a);
});

await test('leaving a Warband hands over leadership and disbands empty bands', async () => {
  const { e, a, b } = await duel();
  const { warband } = e.createWarband({ address: a, name: 'One' });
  e.joinWarband({ address: b, warbandId: warband.id });
  e.createWarband({ address: a, name: 'Two' });
  assert.equal(e.warbands.find((w: { name: string }) => w.name === 'One').leader, b);
  e.createWarband({ address: b, name: 'Three' });
  assert.deepEqual(e.warbands.map((w: { name: string }) => w.name), ['Two', 'Three']);
});

const HOUR = 3_600_000;

/** Two neighbouring lords in a two-week season, past their new-player shield. */
async function campaignDuel() {
  const e = await makeEngine({ pace: 'campaign' });
  clearRifts(e);
  const a = await addLord(e, 'A');
  const b = await addLord(e, 'B');
  grant(e, a, 1, 1, 20);
  grant(e, b, 2, 1, 20);
  return { e, a, b };
}

await test('campaign: a lord can sleep through the night without losing a siege or a day of income', async () => {
  const { e, a, b } = await campaignDuel();
  await seal(e, b, 2, 1);
  const s = squad(5, 5, 5, 5);
  const m = await launch(e, a, 1, 1, s);
  assert.ok(m.etaAt - now() >= 0.75 * HOUR && m.etaAt - now() <= 2 * HOUR, 'a march should take about an hour');
  advance(2 * HOUR);
  await reveal(e, a, m.id, 2, 1, s);
  advance(8 * HOUR);
  await e.tick();
  const { battleReport } = await e.resolveBattle({
    address: b, marchId: m.id, defenderSquad: squad(10, 10), defenderTrap: 0, defenderSalt: '1',
  });
  assert.equal(battleReport.defenderRouted, false);

  const c = await campaignDuel();
  const daily = async (hours: number) => {
    c.e.getTile(1, 1).lastHarvestAt = now();
    advance(hours * HOUR);
    return (await c.e.harvest({ address: c.a, q: 1, r: 1 })).harvestedGold;
  };
  const day = await daily(20);
  assert.ok(day > 40, `20h away earned only ${day}g`);
  assert.ok((await daily(100)) <= day * 1.25, 'income must stop once storage is full');
});

await test('campaign: a season saved under an older Crown target keeps both paths consistent', async () => {
  const fresh = (await makeEngine({ pace: 'campaign' })).getSnapshot();
  assert.deepEqual([fresh.crownTargetEssence, fresh.crownDeedsEssenceTarget], [5500, 5000]);
  const old = (await makeEngine({ pace: 'campaign', crownTargetEssence: 4500 })).getSnapshot();
  assert.equal(old.crownTargetEssence, 4500);
  assert.equal(old.crownDeedsEssenceTarget, 4100, 'the Deeds path must cost less Essence than the pure Essence path');
  const blitz = (await makeEngine()).getSnapshot();
  assert.deepEqual([blitz.crownTargetEssence, blitz.crownDeedsEssenceTarget], [600, 500]);
});

await test('campaign: the season ends on points after two weeks and the champion is remembered', async () => {
  const { e, a, b } = await campaignDuel();
  e.lords[a].essence = 50;
  e.lords[b].essence = 40;
  advance(13 * 24 * HOUR);
  await e.tick();
  assert.equal(e.crownWinner, null);
  advance(25 * HOUR);
  await e.tick();
  assert.equal(e.crownWinner?.address, a);
  await e.resetSeason();
  assert.equal(e.getSnapshot().pastWinners[0].address, a);
  assert.equal(e.getSnapshot().seasonEndsAt, now() + 14 * 24 * HOUR);
});

await test('campaign: clocks, cooldowns and the inbox survive a restart', async () => {
  const { e, a, b } = await campaignDuel();
  const s = squad(10);
  const m = await launch(e, a, 1, 1, s);
  advance(2 * HOUR);
  await reveal(e, a, m.id, 2, 1, s);
  const saved = JSON.parse(JSON.stringify(e.exportState()));
  const { e: restored } = await campaignDuel();
  restored.importState(saved);
  assert.equal(restored.seasonEndsAt, e.seasonEndsAt);
  assert.equal(restored.getSnapshotForViewer(b).inbox[0].type, 'siege_arrived');
  assert.equal(restored.getSnapshotForViewer(b).pace, 'campaign');
});

await test('campaign: Rift Essence follows the clock, not the number of ticks', async () => {
  const accrue = async (ticks: number) => {
    const { e, a } = await campaignDuel();
    e.activeCataclysm = { id: 'x', kind: 'blood_moon', name: '', desc: '', drandRound: 1, startedAt: 0, endsAt: now() * 2 };
    e.rifts = [{
      id: 'r', q: 1, r: 1, tier: 1, name: 'T', drandRound: 1, drandRandomness: 'aa', spawnedAt: now(), opensAt: now(),
      claimedAt: now(), collapsesAt: now() + 24 * HOUR, nextSurgeAt: now() * 2, surgeCount: 0, guardians: squad(),
      claimer: a, claimerCommitment: null, claimerThreatTier: 0, accumulatedEssence: 0, status: 'claimed', relicBonusBps: 0,
    }];
    for (let i = 0; i < ticks; i++) {
      advance((12 * HOUR) / ticks);
      await e.tick();
    }
    return e.rifts[0].accumulatedEssence;
  };
  const [few, many] = [await accrue(2), await accrue(200)];
  assert.ok(few > 15 && Math.abs(few - many) <= 1, `${few} vs ${many}`);
});

await test('an abandoned march eventually returns home', async () => {
  const { e, a } = await duel();
  grant(e, a, 1, 1, 20);
  await launch(e, a, 1, 1, squad(10));
  await run(e, 5 * 60_000);
  assert.equal(e.marches.filter((m: { status: string }) => m.status === 'marching').length, 0);
  assert.equal(e.getTile(1, 1).reserveUnits, 20);
});

await test('beating a Rift never makes the winning squad vanish', async () => {
  const { e, a, b } = await duel();
  grant(e, a, 1, 1, 40);
  grant(e, b, 2, 1, 5);
  e.rifts = [{
    id: 'rift_x', q: 2, r: 1, tier: 1, name: 'X', drandRound: 1, drandRandomness: 'aa', spawnedAt: now(),
    opensAt: now(), collapsesAt: now() + 180_000, nextSurgeAt: now() + 30_000, surgeCount: 0,
    guardians: squad(1), claimer: null, claimerCommitment: null, claimerThreatTier: 0, accumulatedEssence: 0,
    status: 'open', relicBonusBps: 0,
  }];
  const s = squad(10, 10, 10, 10);
  const m = await launch(e, a, 1, 1, s);
  advance(20_000);
  await reveal(e, a, m.id, 2, 1, s);
  const mine = e.tiles.filter((t: { owner: string }) => t.owner === a)
    .reduce((n: number, t: { reserveUnits: number }) => n + t.reserveUnits, 0);
  assert.ok(mine >= 20, `only ${mine} of 40 critters left after an easy win`);
});

await test('delve outcome is not readable from the public drand pulse', async () => {
  let agree = 0;
  const N = 60;
  for (let i = 0; i < N; i++) {
    const { e, a } = await duel();
    advance(7_000 * (i + 1));
    e.latestDrand = await e.latestDrand;
    grant(e, a, 1, 1, 20);
    e.latestDrand = { ...e.latestDrand, randomness: (i % 2 ? '00' : 'ff').repeat(32) };
    e.rifts = [{
      id: `rift_${i}`, q: 1, r: 1, tier: 1, name: 'X', drandRound: 1, drandRandomness: 'aa', spawnedAt: now(),
      opensAt: now(), claimedAt: now() - 20_000, collapsesAt: now() + 180_000, nextSurgeAt: now() + 30_000,
      surgeCount: 0, guardians: squad(), claimer: a, claimerCommitment: null, claimerThreatTier: 0,
      accumulatedEssence: 0, status: 'claimed', relicBonusBps: 0,
    }];
    const res = e.delveRift({ address: a, riftId: `rift_${i}`, choice: 'smash_boss' });
    if (res.success === (i % 2 === 1)) agree += 1;
  }
  assert.ok(agree < N * 0.85, `public pulse predicted ${agree}/${N} delves`);
});

if (failed > 0) {
  console.error(`\n${failed} MECHANICS TEST(S) FAILED`);
  process.exit(1);
}
console.log('\nALL MECHANICS TESTS PASSED');
process.exit(0);
