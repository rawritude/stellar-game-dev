import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

// Allow running natively on Node 22+ strip-types even though TS sources use ESM `.js` specifiers.
if (typeof registerHooks === 'function') {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        specifier.endsWith('.js') &&
        context.parentURL?.startsWith('file://')
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const jsPath = path.resolve(parentDir, specifier);
        const tsPath = jsPath.slice(0, -3) + '.ts';
        if (!existsSync(jsPath) && existsSync(tsPath)) {
          return { url: pathToFileURL(tsPath).href, shortCircuit: true };
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

const {
  pickNewcomerShard,
  BASE_VISION_RADIUS,
  UNIT_SPECS,
  scaleSquadToSize,
  totalSquadUnits,
  BROADCAST_LOCATION_COOLDOWN_MS,
  BROADCAST_LOCATION_COST,
  BROADCAST_LOCATION_TTL_MS,
  CROWN_DEEDS_ESSENCE_TARGET,
  CROWN_DEEDS_TARGET,
  CROWN_ESSENCE_TARGET,
  SCOUT_COST,
  computeActiveVisionSet,
  computeMarchLogistics,
  computeRiftEchoHint,
  computeThreatTier,
  coordKey,
  generateBiome,
  getFrontierFogCoords,
  getMaxMarchRange,
  getSpaceZone,
  getTileVisionRadius,
  SPACE_ZONE_META,
  hexDistance,
  hexNeighbors,
  oddRToAxial,
  pickBestSpawnHex,
  resolveCombat,
} = await import('./index.ts');

const startMs = performance.now();

function makeSquad(overrides = {}) {
  return {
    vanguard: 0,
    ranger: 0,
    arcanist: 0,
    raider: 0,
    ...overrides,
  };
}

function makeGrid(gridSize = 24, seed = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90') {
  const tiles = [];
  for (let r = 0; r < gridSize; r += 1) {
    for (let q = 0; q < gridSize; q += 1) {
      tiles.push({
        q,
        r,
        biome: generateBiome(seed, q, r, gridSize),
        owner: null,
        deedTokenId: null,
        isStronghold: false,
        structures: { keep: 0, barracks: 0, watchtower: 0, vault: 0 },
        neutralGuards: makeSquad({ vanguard: 1 }),
        garrisonCommitment: null,
        threatTier: 1,
        reserveUnits: 1,
        lastHarvestAt: 0,
        recruitQueue: [],
        equippedRelicId: null,
      });
    }
  }
  return tiles;
}

// ============================================================================
// 1. Canonical Odd-R Hex Geometry Invariants (0..23 x 0..23)
// ============================================================================
{
  const N = 24;

  // Explicit odd-r regression test: (2, 10) <-> (1, 9)
  assert.deepEqual(oddRToAxial(2, 10), { q: -3, r: 10 });
  assert.deepEqual(oddRToAxial(1, 9), { q: -3, r: 9 });
  assert.equal(hexDistance(2, 10, 1, 9), 1, 'odd-r (2,10) <-> (1,9) must have distance 1');
  assert.equal(hexDistance(1, 9, 2, 10), 1, 'odd-r (1,9) <-> (2,10) must be symmetric');
  assert.ok(
    hexNeighbors(2, 10, 16).some((n) => n.q === 1 && n.r === 9),
    'hexNeighbors(2, 10) must include (1, 9)',
  );
  assert.ok(
    hexNeighbors(1, 9, 16).some((n) => n.q === 2 && n.r === 10),
    'hexNeighbors(1, 9) must include (2, 10)',
  );

  // Full 24x24 neighbor & ring-1 bijection check
  for (let r = 0; r < N; r += 1) {
    for (let q = 0; q < N; q += 1) {
      const neighbors = hexNeighbors(q, r, N);
      const unique = new Set(neighbors.map((n) => coordKey(n.q, n.r)));
      assert.equal(unique.size, neighbors.length, `duplicate neighbor at (${q},${r})`);

      if (q > 0 && q < N - 1 && r > 0 && r < N - 1) {
        assert.equal(neighbors.length, 6, `interior (${q},${r}) must have 6 neighbors`);
      } else {
        assert.ok(neighbors.length >= 2 && neighbors.length <= 5, `border (${q},${r}) neighbor count out of range`);
      }

      for (const n of neighbors) {
        assert.ok(n.q >= 0 && n.q < N && n.r >= 0 && n.r < N, `neighbor out of bounds at (${q},${r})`);
        assert.notDeepEqual(n, { q, r }, `self-neighbor at (${q},${r})`);
        assert.equal(
          hexDistance(q, r, n.q, n.r),
          1,
          `neighbor (${n.q},${n.r}) of (${q},${r}) must have hexDistance === 1`,
        );
        assert.ok(
          hexNeighbors(n.q, n.r, N).some((back) => back.q === q && back.r === r),
          `neighbor relation must be symmetric: (${q},${r}) <-> (${n.q},${n.r})`,
        );
      }

      assert.equal(hexDistance(q, r, q, r), 0, 'self-distance must be 0');
    }
  }

  // Exact bijection between hexDistance === 1 and hexNeighbors + full symmetry on 24x24
  for (let r1 = 0; r1 < N; r1 += 1) {
    for (let q1 = 0; q1 < N; q1 += 1) {
      const nSet = new Set(hexNeighbors(q1, r1, N).map((n) => coordKey(n.q, n.r)));
      for (let r2 = 0; r2 < N; r2 += 1) {
        for (let q2 = 0; q2 < N; q2 += 1) {
          const d12 = hexDistance(q1, r1, q2, r2);
          const d21 = hexDistance(q2, r2, q1, r1);
          assert.equal(d12, d21, `symmetry violated: (${q1},${r1}) <-> (${q2},${r2})`);
          if (d12 === 1) {
            assert.ok(
              nSet.has(coordKey(q2, r2)),
              `dist===1 pair (${q1},${r1}) -> (${q2},${r2}) missing from hexNeighbors`,
            );
          }
        }
      }
    }
  }

  // Triangle inequality across deterministic triples spanning even & odd rows
  let seed = 0x12345678;
  const nextInt = (max) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  for (let i = 0; i < 2000; i += 1) {
    const aq = nextInt(N);
    const ar = nextInt(N);
    const bq = nextInt(N);
    const br = nextInt(N);
    const cq = nextInt(N);
    const cr = nextInt(N);
    const dab = hexDistance(aq, ar, bq, br);
    const dbc = hexDistance(bq, br, cq, cr);
    const dac = hexDistance(aq, ar, cq, cr);
    assert.ok(
      dac <= dab + dbc,
      `triangle inequality violated: d(${aq},${ar},${cq},${cr})=${dac} > ${dab}+${dbc}`,
    );
  }
  console.log('[PASS] odd-r hex geometry invariants (24x24 full check + (2,10)<->(1,9))');
}

// ============================================================================
// 2. Combat Matrix (4-Class RPS), Traps, Cataclysm & Relic Bonuses
// ============================================================================
{
  const neutralDrand = '00000080'; // byte 3 = 128 -> ~1.0006x crit
  const baseCombat = {
    defenderTrap: 0,
    defenderKeepLevel: 0,
    defenderBiome: 'meadow',
    defenderRouted: false,
    drandHex: neutralDrand,
    activeCataclysm: null,
  };

  // Counters run in one cycle: Shellbasher > Stabnib > Peepbow > Fizzlewiz > Shellbasher
  const CYCLE = ['vanguard', 'raider', 'ranger', 'arcanist'];
  CYCLE.forEach((unit, i) => {
    const prey = CYCLE[(i + 1) % 4];
    const hunter = CYCLE[(i + 3) % 4];
    assert.equal(UNIT_SPECS[unit].counters, prey);
    assert.equal(UNIT_SPECS[unit].weakTo, hunter);
    const strong = resolveCombat({ ...baseCombat, attacker: makeSquad({ [unit]: 10 }), defender: makeSquad({ [prey]: 10 }) });
    const weak = resolveCombat({ ...baseCombat, attacker: makeSquad({ [unit]: 10 }), defender: makeSquad({ [hunter]: 10 }) });
    assert.equal(strong.attackerWins, true, `${unit} must beat ${prey}`);
    assert.equal(weak.attackerWins, false, `${unit} must lose to ${hunter}`);
  });

  // Every recruit costs the same because its class stays secret until battle
  assert.equal(new Set(Object.values(UNIT_SPECS).map((u) => u.cost)).size, 1);

  // Losses follow how close the fight was, and mixed squads are not punished by rounding
  const rout = resolveCombat({ ...baseCombat, attacker: makeSquad({ vanguard: 1 }), defender: makeSquad({ vanguard: 30 }) });
  assert.equal(totalSquadUnits(rout.defenderSurvivors), 30, 'a token raid must not cost the defender anything');
  const mixed = resolveCombat({ ...baseCombat, attacker: makeSquad({ vanguard: 3, ranger: 3, arcanist: 3, raider: 3 }), defender: makeSquad({ vanguard: 1 }) });
  assert.ok(totalSquadUnits(mixed.attackerSurvivors) >= 11, 'an easy win must not lose a unit per class');
  assert.deepEqual(scaleSquadToSize(makeSquad({ vanguard: 1, ranger: 1, arcanist: 1, raider: 1 }), 2), makeSquad({ vanguard: 1, ranger: 1 }));

  // Eclipse Veil: deeper traps, no march fatigue
  const eclipse = { id: 'e', kind: 'eclipse_veil', name: '', desc: '', drandRound: 1, startedAt: 0, endsAt: 1 };
  const trapped = { ...baseCombat, attacker: makeSquad({ raider: 10 }), defender: makeSquad({ vanguard: 5 }), defenderTrap: 1 };
  assert.ok(resolveCombat({ ...trapped, activeCataclysm: eclipse }).attackerPower < resolveCombat(trapped).attackerPower);
  const tired = { ...baseCombat, attacker: makeSquad({ vanguard: 10 }), defender: makeSquad({ vanguard: 5 }), attackerLogisticsMultiplier: 0.85 };
  assert.ok(resolveCombat({ ...tired, activeCataclysm: eclipse }).attackerPower > resolveCombat(tired).attackerPower);

  // Arcanist siege reduction vs fortified Lv3 Keep
  const arcVsKeep = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ arcanist: 10 }),
    defender: makeSquad({ vanguard: 10 }),
    defenderKeepLevel: 3,
  });
  const vanVsKeep = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ vanguard: 10 }),
    defender: makeSquad({ vanguard: 10 }),
    defenderKeepLevel: 3,
  });
  assert.ok(
    arcVsKeep.defenderPower < vanVsKeep.defenderPower,
    'Fizzlewizzes must strip Keep fortification bonus',
  );

  // Traps: SpikePits (1) vs Raiders & Scout Intel mitigation
  const noTrap = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ raider: 10 }),
    defender: makeSquad({ vanguard: 5 }),
    defenderTrap: 0,
  });
  const spikeTrap = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ raider: 10 }),
    defender: makeSquad({ vanguard: 5 }),
    defenderTrap: 1,
  });
  assert.match(spikeTrap.trapTriggered ?? '', /Spiky Pit/);
  assert.ok(spikeTrap.attackerPower < noTrap.attackerPower, 'SpikePits must reduce Raider attack power');

  const spikeTrapIntel = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ raider: 10 }),
    defender: makeSquad({ vanguard: 5 }),
    defenderTrap: 1,
    scoutedIntelAdvantage: true,
  });
  assert.equal(spikeTrapIntel.scoutedIntelAdvantage, true);
  assert.match(spikeTrapIntel.trapTriggered ?? '', /Scout Intel/);
  assert.ok(
    spikeTrapIntel.attackerPower > spikeTrap.attackerPower,
    'Scout Intel must mitigate trap damage and boost attack',
  );

  // Traps: ArcaneSnare (2) vs Arcanists
  const snareTrap = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ arcanist: 10 }),
    defender: makeSquad({ vanguard: 5 }),
    defenderTrap: 2,
  });
  assert.match(snareTrap.trapTriggered ?? '', /Fizzle Snare/);
  assert.ok(
    snareTrap.attackerPower <
      resolveCombat({
        ...baseCombat,
        attacker: makeSquad({ arcanist: 10 }),
        defender: makeSquad({ vanguard: 5 }),
        defenderTrap: 0,
      }).attackerPower,
    'ArcaneSnare must reduce Arcanist attack power',
  );

  // Traps: DecoyBanner (3) threat tier bluff (+1 capped at 3)
  assert.equal(computeThreatTier(makeSquad({ vanguard: 0 }), 0), 0);
  assert.equal(computeThreatTier(makeSquad({ vanguard: 0 }), 3), 1);
  assert.equal(computeThreatTier(makeSquad({ vanguard: 5 }), 0), 1);
  assert.equal(computeThreatTier(makeSquad({ vanguard: 5 }), 3), 2);
  assert.equal(computeThreatTier(makeSquad({ vanguard: 15 }), 3), 3);
  assert.equal(computeThreatTier(makeSquad({ vanguard: 30 }), 3), 3);

  const decoyNoDamage = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ raider: 10 }),
    defender: makeSquad({ vanguard: 5 }),
    defenderTrap: 3,
  });
  assert.equal(decoyNoDamage.trapTriggered, null, 'DecoyBanner must not deal trap damage');
  assert.equal(decoyNoDamage.attackerPower, noTrap.attackerPower);

  // Cataclysm: blood_moon boosts Raiders by 1.2x
  const bloodMoon = {
    id: 'cat-1',
    kind: 'blood_moon',
    name: 'Blood Moon',
    desc: 'Raiders rage',
    drandRound: 1,
    startedAt: 0,
    endsAt: 999999,
  };
  const bmResult = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ raider: 10 }),
    defender: makeSquad({ vanguard: 5 }),
    activeCataclysm: bloodMoon,
  });
  assert.ok(bmResult.attackerPower > noTrap.attackerPower, 'Blood Moon must boost Raider power');

  // Relic bonuses, biome defense, domain links, warband rally & routed penalty
  const atkRelic = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ vanguard: 10 }),
    defender: makeSquad({ vanguard: 10 }),
    attackerRelicBonusBps: 1500,
  });
  const plainMirror = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ vanguard: 10 }),
    defender: makeSquad({ vanguard: 10 }),
  });
  const defRelic = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ vanguard: 10 }),
    defender: makeSquad({ vanguard: 10 }),
    defenderRelicBonusBps: 1200,
  });
  assert.ok(atkRelic.attackerPower > plainMirror.attackerPower, 'attacker relic must raise attack power');
  assert.ok(defRelic.defenderPower > plainMirror.defenderPower, 'defender relic must raise defense power');

  const peaksDef = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ vanguard: 10 }),
    defender: makeSquad({ vanguard: 10 }),
    defenderBiome: 'peaks',
  });
  assert.ok(peaksDef.defenderPower > plainMirror.defenderPower, 'Cobalt Peaks must grant defense bonus');

  const domainDef = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ vanguard: 10 }),
    defender: makeSquad({ vanguard: 10 }),
    defenderDomainLinks: 3,
  });
  assert.ok(domainDef.defenderPower > plainMirror.defenderPower, 'domain links must grant defense bonus');

  const rallyAtk = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ vanguard: 10 }),
    defender: makeSquad({ vanguard: 10 }),
    attackerWarbandRally: true,
  });
  assert.equal(rallyAtk.warbandRallyApplied, true);
  assert.ok(rallyAtk.attackerPower > plainMirror.attackerPower, 'warband rally must boost attack power');

  const routed = resolveCombat({
    ...baseCombat,
    attacker: makeSquad({ raider: 10 }),
    defender: makeSquad({ vanguard: 10 }),
    defenderTrap: 1,
    defenderRouted: true,
  });
  assert.equal(routed.trapTriggered, null, 'routed defender traps must not fire');
  assert.ok(routed.defenderPower < plainMirror.defenderPower, 'a routed defender must fight at a disadvantage');

  // drand variance bounds
  const lowRoll = resolveCombat({ ...baseCombat, attacker: makeSquad({ vanguard: 10 }), defender: makeSquad({ vanguard: 10 }), drandHex: '00000000' });
  const highRoll = resolveCombat({ ...baseCombat, attacker: makeSquad({ vanguard: 10 }), defender: makeSquad({ vanguard: 10 }), drandHex: '000000ff' });
  assert.equal(lowRoll.critMultiplierBps, 8800);
  assert.equal(highRoll.critMultiplierBps, 11200);
  console.log('[PASS] combat RPS matrix, traps, decoy bluff, cataclysm & relic bonuses');
}

// ============================================================================
// 3. Fog Vision, Frontier Coords, Spawn Diversity & Rift Seismic Echo
// ============================================================================
{
  const tiles = makeGrid(24);
  const byKey = new Map(tiles.map((t) => [coordKey(t.q, t.r), t]));

  // Vision radius scaling with Watchtower levels
  assert.equal(getTileVisionRadius({ structures: { keep: 1, barracks: 0, watchtower: -1, vault: 0 } }), BASE_VISION_RADIUS);
  assert.equal(getTileVisionRadius({ structures: { keep: 1, barracks: 0, watchtower: 0, vault: 0 } }), BASE_VISION_RADIUS);
  assert.equal(getTileVisionRadius({ structures: { keep: 1, barracks: 0, watchtower: 1, vault: 0 } }), BASE_VISION_RADIUS + 1);
  assert.equal(getTileVisionRadius({ structures: { keep: 1, barracks: 0, watchtower: 2, vault: 0 } }), BASE_VISION_RADIUS + 2);
  assert.equal(getTileVisionRadius({ structures: { keep: 1, barracks: 0, watchtower: 3, vault: 0 } }), BASE_VISION_RADIUS + 3);
  assert.equal(getTileVisionRadius({ structures: { keep: 1, barracks: 0, watchtower: 9, vault: 0 } }), BASE_VISION_RADIUS + 3);

  // Active vision set with odd-r distance & Warband sharing
  const aliceKeep = byKey.get(coordKey(2, 10));
  aliceKeep.owner = 'GALICE';
  aliceKeep.isStronghold = true;
  aliceKeep.structures.keep = 1;
  aliceKeep.structures.watchtower = 0;

  const bobKeep = byKey.get(coordKey(20, 10));
  bobKeep.owner = 'GBOB';
  bobKeep.isStronghold = true;
  bobKeep.structures.keep = 1;
  bobKeep.structures.watchtower = 1;

  const visionSolo = computeActiveVisionSet(tiles, 'GALICE');
  assert.ok(visionSolo.has(coordKey(1, 9)), 'vision must include odd-r neighbor (1,9) of (2,10)');
  assert.ok(!visionSolo.has(coordKey(20, 10)), 'solo vision must not include non-ally tile');
  for (const key of visionSolo) {
    const [q, r] = key.split(',').map(Number);
    assert.ok(hexDistance(2, 10, q, r) <= BASE_VISION_RADIUS);
  }

  const visionWarband = computeActiveVisionSet(tiles, 'GALICE', new Set(['GBOB']));
  assert.ok(visionWarband.has(coordKey(20, 10)), 'warband vision must include ally Stronghold');
  assert.ok(
    visionWarband.size > visionSolo.size,
    'warband vision must strictly expand when ally holds distant Keep',
  );

  // Frontier fog coords
  const emptyFrontier = getFrontierFogCoords(makeGrid(24), 24, new Set(), new Set());
  assert.ok(emptyFrontier.length > 0, 'empty knowledge must return landing candidates');
  for (const entry of emptyFrontier) {
    assert.ok(entry.dist <= BASE_VISION_RADIUS);
  }

  const aliceFrontier = getFrontierFogCoords(tiles, 24, visionSolo, new Set(visionSolo));
  assert.ok(aliceFrontier.length > 0, 'explored Alice must have frontier fog hexes');
  for (const entry of aliceFrontier) {
    const key = coordKey(entry.q, entry.r);
    assert.ok(!visionSolo.has(key), `frontier hex (${entry.q},${entry.r}) must be unexplored`);
    assert.ok(
      hexNeighbors(entry.q, entry.r, 24).some((n) => visionSolo.has(coordKey(n.q, n.r))),
      `frontier hex (${entry.q},${entry.r}) must touch a known odd-r neighbor`,
    );
  }

  // pickBestSpawnHex outer-rim jittered diversity (40+ distinct hexes across 100 seeds)
  const spawnGrid = makeGrid(24);
  const sampleRifts = [
    { q: 12, r: 12, status: 'open' },
    { q: 6, r: 12, status: 'open' },
  ];
  const distinctSpawns = new Set();
  for (let i = 0; i < 100; i += 1) {
    const pick = pickBestSpawnHex(spawnGrid, sampleRifts, 24, `GDEMO_SEED_PLAYER_${i}`);
    assert.ok(pick !== null, `pickBestSpawnHex returned null for seed ${i}`);
    assert.ok(pick.q > 0 && pick.q < 23 && pick.r > 0 && pick.r < 23, 'spawn should avoid hard outer border');
    for (const rf of sampleRifts) {
      assert.ok(hexDistance(pick.q, pick.r, rf.q, rf.r) > 1, 'spawn must stay outside d<=1 Rift danger ring');
    }
    distinctSpawns.add(coordKey(pick.q, pick.r));
  }
  assert.ok(
    distinctSpawns.size >= 40,
    `expected 40+ distinct spawn hexes across 100 seeds on 24x24, got ${distinctSpawns.size}`,
  );

  // Also check spacing away from an existing Stronghold
  const busyGrid = makeGrid(24);
  const existing = busyGrid.find((t) => t.q === 4 && t.r === 10);
  existing.owner = 'GEXISTING';
  existing.isStronghold = true;
  const spacedPick = pickBestSpawnHex(busyGrid, [], 24, 'GSECOND_PLAYER');
  assert.ok(spacedPick !== null);
  assert.ok(hexDistance(spacedPick.q, spacedPick.r, 4, 10) >= 4, 'second spawn should space >= 4 from existing Keep');

  // computeRiftEchoHint compass & intensity accuracy (all 8 directions + edge cases)
  const origin = { q: 10, r: 10 }; // even row: visual x=10, y=8.660
  const dirCases = [
    { q: 12, r: 10, dir: 'E', dist: 2, intensity: 'strong' },
    { q: 8, r: 10, dir: 'W', dist: 2, intensity: 'strong' },
    { q: 10, r: 8, dir: 'N', dist: 2, intensity: 'strong' },
    { q: 10, r: 12, dir: 'S', dist: 2, intensity: 'strong' },
    { q: 11, r: 9, dir: 'NE', dist: 2, intensity: 'strong' },
    { q: 9, r: 9, dir: 'NW', dist: 1, intensity: 'strong' },
    { q: 11, r: 11, dir: 'SE', dist: 2, intensity: 'strong' },
    { q: 9, r: 11, dir: 'SW', dist: 1, intensity: 'strong' },
    { q: 13, r: 10, dir: 'E', dist: 3, intensity: 'faint' },
  ];
  for (const tc of dirCases) {
    const hint = computeRiftEchoHint(origin.q, origin.r, [{ q: tc.q, r: tc.r, status: 'open' }]);
    assert.deepEqual(hint, {
      distance: tc.dist,
      direction: tc.dir,
      intensity: tc.intensity,
    });
  }
  assert.equal(computeRiftEchoHint(10, 10, [{ q: 10, r: 10, status: 'open' }]), null, 'same hex must return null echo');
  assert.equal(computeRiftEchoHint(10, 10, [{ q: 15, r: 10, status: 'open' }]), null, 'out-of-range rift must return null');
  assert.equal(computeRiftEchoHint(10, 10, [{ q: 11, r: 10, status: 'collapsed' }]), null, 'collapsed rift must return null');

  console.log(
    `[PASS] fog vision, frontier coords, spawn diversity (${distinctSpawns.size}/100 unique), and rift echo`,
  );
}

// ============================================================================
// 4. Wave 20 Canonical Balance Targets
// ============================================================================
{
  assert.equal(CROWN_ESSENCE_TARGET, 600);
  assert.equal(CROWN_DEEDS_TARGET, 12);
  assert.equal(CROWN_DEEDS_ESSENCE_TARGET, 500);
  assert.equal(SCOUT_COST, 5);
  console.log('[PASS] wave 20 balance constants (crown=600E / 12D+500E, scout=5g)');
}

// ============================================================================
// 5. Wave 21 Dynamic March Range & Dark Forest Space Zones
// ============================================================================
{
  assert.equal(getMaxMarchRange(16), 4, '16x16 shards must have march range 4');
  assert.equal(getMaxMarchRange(12), 4, 'smaller shards must have march range 4');
  assert.equal(getMaxMarchRange(24), 5, '24x24 shards must have march range 5');
  assert.equal(getMaxMarchRange(32), 5, 'larger shards must have march range 5');

  // 16x16: center=(8,8), midThresh=max(2, round(2.88))=3, outerThresh=max(3, round(5.76))=6
  assert.equal(getSpaceZone(8, 8, 16), 'core');
  assert.equal(getSpaceZone(9, 8, 16), 'core'); // dist=1
  assert.equal(getSpaceZone(10, 8, 16), 'core'); // dist=2
  assert.equal(getSpaceZone(11, 8, 16), 'mid'); // dist=3
  assert.equal(getSpaceZone(13, 8, 16), 'mid'); // dist=5
  assert.equal(getSpaceZone(14, 8, 16), 'rim'); // dist=6
  assert.equal(getSpaceZone(0, 0, 16), 'rim');

  // 24x24: center=(12,12), midThresh=max(2, round(4.32))=4, outerThresh=max(3, round(8.64))=9
  assert.equal(getSpaceZone(12, 12, 24), 'core');
  assert.equal(getSpaceZone(15, 12, 24), 'core'); // dist=3
  assert.equal(getSpaceZone(16, 12, 24), 'mid'); // dist=4
  assert.equal(getSpaceZone(20, 12, 24), 'mid'); // dist=8
  assert.equal(getSpaceZone(21, 12, 24), 'rim'); // dist=9
  assert.equal(getSpaceZone(0, 0, 24), 'rim');

  assert.equal(SPACE_ZONE_META.rim.goldBonusPct, 0);
  assert.equal(SPACE_ZONE_META.rim.essencePerMin, 0);
  assert.equal(SPACE_ZONE_META.mid.goldBonusPct, 15);
  assert.equal(SPACE_ZONE_META.mid.essencePerMin, 0);
  assert.equal(SPACE_ZONE_META.core.goldBonusPct, 30);
  assert.equal(SPACE_ZONE_META.core.essencePerMin, 2);
  console.log('[PASS] wave 21 getMaxMarchRange & Space Zones (16x16 & 24x24)');
}

// ============================================================================
// 6. Wave 22 Broadcast Constants & Distance-Scaled March Logistics
// ============================================================================
{
  assert.equal(BROADCAST_LOCATION_COST, 15);
  assert.equal(BROADCAST_LOCATION_TTL_MS, 180_000);
  assert.equal(BROADCAST_LOCATION_COOLDOWN_MS, 60_000);

  // Distances 1..2 have zero penalty regardless of Barracks level
  for (const dist of [0, 1, 2]) {
    for (const lvl of [0, 1, 2, 3]) {
      assert.deepEqual(computeMarchLogistics(dist, lvl), {
        multiplier: 1,
        pct: 100,
        penaltyPct: 0,
        mitigatedPct: 0,
      });
    }
  }

  // Distance 3: 5% raw penalty; Barracks Lv 1+ fully negates it
  assert.deepEqual(computeMarchLogistics(3, 0), { multiplier: 0.95, pct: 95, penaltyPct: 5, mitigatedPct: 0 });
  assert.deepEqual(computeMarchLogistics(3, 1), { multiplier: 1, pct: 100, penaltyPct: 0, mitigatedPct: 5 });
  assert.deepEqual(computeMarchLogistics(3, 3), { multiplier: 1, pct: 100, penaltyPct: 0, mitigatedPct: 5 });

  // Distance 4: 10% raw penalty; Barracks offsets 5% per level
  assert.deepEqual(computeMarchLogistics(4, 0), { multiplier: 0.9, pct: 90, penaltyPct: 10, mitigatedPct: 0 });
  assert.deepEqual(computeMarchLogistics(4, 1), { multiplier: 0.95, pct: 95, penaltyPct: 5, mitigatedPct: 5 });
  assert.deepEqual(computeMarchLogistics(4, 2), { multiplier: 1, pct: 100, penaltyPct: 0, mitigatedPct: 10 });

  // Distance 5: 15% raw penalty (capped); Barracks Lv 3 fully negates it
  assert.deepEqual(computeMarchLogistics(5, 0), { multiplier: 0.85, pct: 85, penaltyPct: 15, mitigatedPct: 0 });
  assert.deepEqual(computeMarchLogistics(5, 1), { multiplier: 0.9, pct: 90, penaltyPct: 10, mitigatedPct: 5 });
  assert.deepEqual(computeMarchLogistics(5, 2), { multiplier: 0.95, pct: 95, penaltyPct: 5, mitigatedPct: 10 });
  assert.deepEqual(computeMarchLogistics(5, 3), { multiplier: 1, pct: 100, penaltyPct: 0, mitigatedPct: 15 });

  // Distance > 5 stays capped at 15% raw penalty
  assert.deepEqual(computeMarchLogistics(8, 0), { multiplier: 0.85, pct: 85, penaltyPct: 15, mitigatedPct: 0 });

  // Verify resolveCombat applies attackerLogisticsMultiplier and sets marchLogisticsPct
  const base = {
    attacker: makeSquad({ vanguard: 10 }),
    defender: makeSquad({ vanguard: 10 }),
    defenderTrap: 0,
    defenderKeepLevel: 0,
    defenderBiome: 'meadow',
    defenderRouted: false,
    drandHex: '00000080',
    activeCataclysm: null,
  };
  const fullPow = resolveCombat(base);
  assert.equal(fullPow.marchLogisticsPct, undefined, '100% logistics should omit marchLogisticsPct');

  const fatigued = resolveCombat({ ...base, attackerLogisticsMultiplier: 0.85 });
  assert.equal(fatigued.marchLogisticsPct, 85);
  assert.ok(fatigued.attackerPower < fullPow.attackerPower, 'Long march fatigue must lower attacker power');
  assert.equal(fatigued.attackerWins, false);

  const clamped = resolveCombat({ ...base, attackerLogisticsMultiplier: 0.1 });
  assert.equal(clamped.marchLogisticsPct, 50, 'Logistics multiplier must clamp at 0.5 floor');
  console.log('[PASS] wave 22 broadcast constants & distance-scaled march logistics');
}

{
  const shard = (realmId, extra) => ({ realmId, pace: 'blitz', bondCost: 60, lordCount: 0, online: 0, ...extra });
  const list = [
    shard(1, { isCrowned: true, online: 9 }),
    shard(2, { bondCost: 90, online: 5 }),
    shard(3, { lordCount: 24, isCrowded: true, online: 8 }),
    shard(4),
    shard(5, { lordCount: 6, online: 2 }),
    shard(6, { pace: 'campaign' }),
  ];
  assert.equal(pickNewcomerShard(list, 'blitz').realmId, 5, 'standard stakes, not full or finished, with people online');
  assert.equal(pickNewcomerShard(list, 'campaign').realmId, 6);
  assert.equal(pickNewcomerShard(list.slice(2, 3), 'blitz').realmId, 3, 'a full shard beats none');
  assert.equal(pickNewcomerShard(list.slice(0, 1), 'blitz'), null);
  console.log('[PASS] newcomers start where people are playing');
}

const elapsedMs = (performance.now() - startMs).toFixed(1);
console.log(`ALL GAME-CORE TESTS PASSED (${elapsedMs}ms)`);
