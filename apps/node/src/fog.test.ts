import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  coordKey,
  hexDistance,
  type Bounty,
  type ExposedHex,
  type GameEvent,
  type LordProfile,
  type PinnedZkIntel,
  type RealmSnapshot,
  type RiftDungeon,
  type ScoutRequest,
  type StakedTreaty,
  type TacticalBeacon,
  type TileState,
} from '@hex-and-dagger/game-core';
import { WorldEngine } from './engine.js';
import { isObserverKey, issueViewToken, verifyViewToken } from './auth.js';
import { filterEventsForViewer, projectSnapshotForViewer } from './fog.js';
import {
  getRealmsIndexPath,
  getShardStatePath,
  loadShardedRealmsState,
  saveRealmsIndexAsync,
  saveRealmsStateAtomic,
  saveShardStateAsync,
  type PersistedRealmState,
} from './persistence.js';

const ALICE = 'GALICE0000000000000000000000000000000000000000000000000A';
const BOB = 'GBOB000000000000000000000000000000000000000000000000000B';
const EVE = 'GEVE000000000000000000000000000000000000000000000000000E';
const RIVAL = 'GRIVAL0000000000000000000000000000000000000000000000000R';

function makeTile(q: number, r: number, overrides: Partial<TileState> = {}): TileState {
  return {
    q,
    r,
    biome: 'meadow',
    owner: null,
    deedTokenId: null,
    isStronghold: false,
    structures: { keep: 0, barracks: 0, watchtower: 0, vault: 0 },
    neutralGuards: { vanguard: 1, ranger: 0, arcanist: 0, raider: 0 },
    garrisonCommitment: null,
    threatTier: 0,
    reserveUnits: 0,
    lastHarvestAt: 0,
    recruitQueue: [],
    equippedRelicId: null,
    ...overrides,
  };
}

function makeLord(address: string, overrides: Partial<LordProfile> = {}): LordProfile {
  return {
    address,
    callsign: address.slice(0, 8),
    isAgent: false,
    color: '#38bdf8',
    gold: 250,
    essence: 10,
    bondedGold: 60,
    oathbreaker: false,
    warbandId: null,
    victories: 0,
    riftsClaimed: 0,
    joinedAt: 1_700_000_000_000,
    grossYieldPerMin: 12,
    upkeepPerMin: 2,
    netIncomePerMin: 10,
    ...overrides,
  };
}

function makeBaseSnapshot(gridSize = 16): RealmSnapshot {
  const tiles: TileState[] = [];
  for (let r = 0; r < gridSize; r += 1) {
    for (let q = 0; q < gridSize; q += 1) {
      tiles.push(makeTile(q, r));
    }
  }
  return {
    realmId: 1,
    name: 'Test Shard I',
    gridSize,
    speedMultiplier: 2,
    serverTime: 1_700_000_010_000,
    latestDrand: {
      round: 42,
      randomness: 'aa'.repeat(32),
      signature: 'bb'.repeat(48),
      source: 'local-bls-beacon',
      timestamp: 1_700_000_010_000,
    },
    activeCataclysm: null,
    tiles,
    rifts: [],
    marches: [],
    scouts: [],
    lords: {},
    relics: [],
    warbands: [],
    treaties: [],
    bounties: [],
    recentEvents: [],
    recentProofs: [],
    pinnedIntel: [],
    standards: {
      network: 'Soroban Testnet',
      tokenStandard: 'SEP-41',
      nftStandard: 'SEP-50 (OpenZeppelin stellar-tokens)',
      zkStack: 'Protocol 25 BN254 Groth16 + Poseidon (CAP-74/75)',
      randomnessStack: 'CAP-59 BLS12-381 drand quicknet',
    },
  };
}

function makePersistedRealm(realmId: number, name: string): PersistedRealmState {
  const base = makeBaseSnapshot(16);
  return {
    version: 1,
    realmId,
    name,
    gridSize: 16,
    speedMultiplier: 2,
    bondCost: 60,
    riftTierBias: 'balanced',
    stakesLabel: 'Blitz (60g Bond)',
    maxActiveRifts: 6,
    crownTargetEssence: 100,
    crownWinner: null,
    seasonNumber: 1,
    latestDrand: base.latestDrand,
    activeCataclysm: null,
    tiles: base.tiles.slice(0, 4),
    rifts: [],
    marches: [],
    scouts: [],
    lords: { [ALICE]: makeLord(ALICE, { callsign: 'Alice', essence: 55 }) },
    relics: [],
    warbands: [],
    treaties: [],
    bounties: [],
    pinnedIntel: [],
    recentEvents: [],
    recentProofs: [],
    recentOnChainTxs: [],
    nextEventId: 10,
    nextDeedTokenId: 1010,
    nextRelicTokenId: 2010,
    nextRiftSeedCounter: 5,
    lastRiftSpawnAt: 1_700_000_000_000,
    lastDrandRefreshAt: 1_700_000_000_000,
    collapseNotified: [],
    exploredByLord: { [ALICE]: ['1,1', '2,2'] },
  };
}

function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`[PASS] ${name}`);
    });
}

async function main(): Promise<void> {
  const startedAt = Date.now();

  await runTest('Warband shared fog memory & leave revocation', () => {
    const snap = makeBaseSnapshot(16);
    const aliceTileIdx = snap.tiles.findIndex((t) => t.q === 2 && t.r === 2);
    const bobTileIdx = snap.tiles.findIndex((t) => t.q === 13 && t.r === 13);
    snap.tiles[aliceTileIdx] = makeTile(2, 2, {
      owner: ALICE,
      isStronghold: true,
      structures: { keep: 1, barracks: 0, watchtower: 0, vault: 0 },
    });
    snap.tiles[bobTileIdx] = makeTile(13, 13, {
      owner: BOB,
      isStronghold: true,
      structures: { keep: 1, barracks: 0, watchtower: 0, vault: 0 },
    });
    snap.lords[ALICE] = makeLord(ALICE, { callsign: 'Alice', warbandId: 'wb_1' });
    snap.lords[BOB] = makeLord(BOB, { callsign: 'Bob', warbandId: 'wb_1' });
    snap.lords[EVE] = makeLord(EVE, { callsign: 'Eve', warbandId: null });
    snap.warbands = [
      {
        id: 'wb_1',
        name: 'Fog Cartographers',
        leader: ALICE,
        members: [ALICE, BOB],
        warChestGold: 50,
        createdAt: 1_700_000_000_000,
      },
    ];

    const exploredByLord = new Map<string, Set<string>>([
      [ALICE, new Set([coordKey(5, 5), coordKey(6, 5)])],
      [BOB, new Set([coordKey(10, 10)])],
    ]);

    const bobJoined = projectSnapshotForViewer(snap, BOB, exploredByLord, { sparse: true });
    assert.ok(
      bobJoined.tiles.some((t) => t.q === 5 && t.r === 5 && t.visibility === 'explored'),
      'Warband ally Bob must see Alice explored hex (5,5)',
    );
    assert.ok(
      bobJoined.tiles.some((t) => t.q === 2 && t.r === 2 && t.visibility === 'visible'),
      'Warband ally Bob must share live vision of Alice Keep (2,2)',
    );

    const eveView = projectSnapshotForViewer(snap, EVE, exploredByLord, { sparse: true });
    assert.equal(
      eveView.tiles.some((t) => t.q === 5 && t.r === 5),
      false,
      'Outsider Eve must not see Alice explored hex (5,5)',
    );

    // Revoke Bob from Warband -> shared fog memory & vision must immediately vanish.
    snap.lords[BOB].warbandId = null;
    snap.warbands[0].members = [ALICE];
    const bobLeft = projectSnapshotForViewer(snap, BOB, exploredByLord, { sparse: true });
    assert.equal(
      bobLeft.tiles.some((t) => t.q === 5 && t.r === 5),
      false,
      'Former teammate Bob must lose access to Alice explored hex (5,5) after leaving',
    );
    assert.equal(
      bobLeft.tiles.some((t) => t.q === 2 && t.r === 2),
      false,
      'Former teammate Bob must lose live vision of Alice Keep (2,2) after leaving',
    );
    assert.ok(
      bobLeft.tiles.some((t) => t.q === 10 && t.r === 10 && t.visibility === 'explored'),
      'Former teammate Bob must retain his own explored hex (10,10)',
    );
  });

  await runTest('Explored-tile lastSeen preservation & secret redaction', () => {
    const snap = makeBaseSnapshot(16);
    const aliceIdx = snap.tiles.findIndex((t) => t.q === 1 && t.r === 1);
    const targetIdx = snap.tiles.findIndex((t) => t.q === 12 && t.r === 12);
    snap.tiles[aliceIdx] = makeTile(1, 1, {
      owner: ALICE,
      isStronghold: true,
      structures: { keep: 1, barracks: 0, watchtower: 0, vault: 0 },
    });
    snap.tiles[targetIdx] = makeTile(12, 12, {
      biome: 'crags',
      owner: RIVAL,
      isStronghold: true,
      structures: { keep: 2, barracks: 3, watchtower: 2, vault: 1 },
      neutralGuards: { vanguard: 2, ranger: 1, arcanist: 0, raider: 1 },
      garrisonCommitment: '1234567890',
      threatTier: 3,
      reserveUnits: 19,
      lastHarvestAt: 1_700_000_005_000,
      recruitQueue: [
        {
          id: 'rec_secret',
          unit: 'arcanist',
          count: 4,
          startedAt: 1_700_000_001_000,
          completesAt: 1_700_000_020_000,
        },
      ],
      equippedRelicId: 77,
    });
    snap.lords[ALICE] = makeLord(ALICE, { callsign: 'Alice' });
    snap.lords[RIVAL] = makeLord(RIVAL, { callsign: 'Rival' });

    const explored = new Map<string, Set<string>>([[ALICE, new Set([coordKey(12, 12)])]]);
    assert.ok(hexDistance(1, 1, 12, 12) > 2, 'Test tile must be outside live vision');

    const view = projectSnapshotForViewer(snap, ALICE, explored);
    const remembered = view.tiles.find((t) => t.q === 12 && t.r === 12);
    assert.ok(remembered, 'Explored tile must remain present');
    assert.equal(remembered.visibility, 'explored');
    assert.deepEqual(
      remembered.neutralGuards,
      { vanguard: 2, ranger: 1, arcanist: 0, raider: 1 },
      'neutralGuards must be retained on explored tiles',
    );
    assert.equal(remembered.structures.keep, 2, 'keep level retained on explored tiles');
    assert.equal(remembered.structures.barracks, 0, 'barracks redacted');
    assert.equal(remembered.structures.watchtower, 0, 'watchtower redacted');
    assert.equal(remembered.structures.vault, 0, 'vault redacted');
    assert.equal(remembered.reserveUnits, 0, 'reserveUnits must be redacted');
    assert.deepEqual(remembered.recruitQueue, [], 'recruitQueue must be redacted');
    assert.equal(remembered.garrisonCommitment, null, 'garrisonCommitment must be redacted');
    assert.equal(remembered.threatTier, 0, 'threatTier must be redacted');
    assert.equal(remembered.equippedRelicId, null, 'equippedRelicId must be redacted');
  });

  await runTest(
    'Zero-leak filtering across events, pinnedIntel, scouts, bounties, treaties & rifts',
    () => {
      const snap = makeBaseSnapshot(16);
      const aliceIdx = snap.tiles.findIndex((t) => t.q === 2 && t.r === 2);
      snap.tiles[aliceIdx] = makeTile(2, 2, {
        owner: ALICE,
        isStronghold: true,
        structures: { keep: 1, barracks: 0, watchtower: 0, vault: 0 },
      });
      snap.lords[ALICE] = makeLord(ALICE, { callsign: 'Alice', warbandId: 'wb_a' });
      snap.lords[BOB] = makeLord(BOB, { callsign: 'Bob', warbandId: 'wb_a' });
      snap.lords[RIVAL] = makeLord(RIVAL, { callsign: 'Rival', warbandId: null });
      snap.lords[EVE] = makeLord(EVE, { callsign: 'Eve', warbandId: null });
      snap.warbands = [
        {
          id: 'wb_a',
          name: 'Alpha',
          leader: ALICE,
          members: [ALICE, BOB],
          warChestGold: 0,
          createdAt: 1,
        },
      ];

      const hiddenRift: RiftDungeon = {
        id: 'rift_hidden',
        q: 14,
        r: 14,
        tier: 2,
        name: 'Hidden Abyss',
        drandRound: 99,
        drandRandomness: 'cc'.repeat(32),
        spawnedAt: 1,
        opensAt: 2,
        collapsesAt: 999999,
        nextSurgeAt: 5000,
        surgeCount: 0,
        guardians: { vanguard: 1, ranger: 1, arcanist: 0, raider: 0 },
        claimer: null,
        claimerCommitment: null,
        claimerThreatTier: 0,
        accumulatedEssence: 0,
        status: 'open',
      };
      const visibleRift: RiftDungeon = {
        ...hiddenRift,
        id: 'rift_vis',
        q: 3,
        r: 2,
        name: 'Near Abyss',
      };
      snap.rifts = [hiddenRift, visibleRift];

      const secretScout: ScoutRequest = {
        id: 'scout_secret',
        attacker: RIVAL,
        defender: EVE,
        q: 14,
        r: 14,
        queryType: 0,
        threshold: 1,
        fee: 15,
        createdAt: 1,
        deadlineAt: 5000,
        status: 'pending',
      };
      const ownScout: ScoutRequest = {
        ...secretScout,
        id: 'scout_own',
        attacker: ALICE,
        defender: RIVAL,
      };
      snap.scouts = [secretScout, ownScout];

      const secretBounty: Bounty = {
        id: 'bounty_secret',
        poster: RIVAL,
        kind: 'scout_tile',
        targetQ: 14,
        targetR: 14,
        rewardGold: 20,
        createdAt: 1,
        status: 'open',
      };
      const exploredBounty: Bounty = {
        ...secretBounty,
        id: 'bounty_explored',
        targetQ: 9,
        targetR: 9,
      };
      snap.bounties = [secretBounty, exploredBounty];

      const secretTreaty: StakedTreaty = {
        id: 'treaty_secret',
        lordA: RIVAL,
        lordB: EVE,
        bondEach: 60,
        signedAt: 1,
        expiresAt: 9999,
        status: 'active',
      };
      const allyTreaty: StakedTreaty = {
        ...secretTreaty,
        id: 'treaty_ally',
        lordA: BOB,
        lordB: RIVAL,
      };
      snap.treaties = [secretTreaty, allyTreaty];

      const secretIntel: PinnedZkIntel = {
        id: 'intel_secret',
        q: 14,
        r: 14,
        defender: EVE,
        scoutedBy: RIVAL,
        warbandId: 'wb_other',
        queryType: 1,
        threshold: 2,
        meetsThreshold: true,
        commitmentAtScout: '999',
        verifiedAt: 10,
      };
      const allyIntel: PinnedZkIntel = {
        ...secretIntel,
        id: 'intel_ally',
        scoutedBy: BOB,
        warbandId: 'wb_a',
      };
      snap.pinnedIntel = [secretIntel, allyIntel];

      const events: GameEvent[] = [
        {
          id: 1,
          type: 'stronghold_claimed',
          timestamp: 1,
          summary: 'Rival claimed (14,14)',
          payload: { address: RIVAL, q: 14, r: 14 },
        },
        {
          id: 2,
          type: 'rift_spawned',
          timestamp: 2,
          summary: 'Rift spawned at (14,14)',
          payload: { q: 14, r: 14, tier: 2, status: 'telegraph', drandRound: 99 },
        },
        {
          id: 3,
          type: 'cataclysm_started',
          timestamp: 3,
          summary: 'Blood Moon rises',
          payload: { kind: 'blood_moon' },
        },
        {
          id: 4,
          type: 'battle_resolved',
          timestamp: 4,
          summary: 'Battle at explored (9,9)',
          payload: { attacker: RIVAL, defender: EVE, targetQ: 9, targetR: 9 },
        },
      ];
      snap.recentEvents = events;

      const explored = new Map<string, Set<string>>([[ALICE, new Set([coordKey(9, 9)])]]);
      const view = projectSnapshotForViewer(snap, ALICE, explored);

      assert.equal(view.hiddenRiftCount, 1);
      assert.deepEqual(
        view.rifts.map((r) => r.id),
        ['rift_vis'],
      );
      assert.deepEqual(
        view.scouts.map((s) => s.id),
        ['scout_own'],
      );
      assert.deepEqual(
        view.bounties.map((b) => b.id),
        ['bounty_explored'],
      );
      assert.deepEqual(
        view.treaties.map((t) => t.id),
        ['treaty_ally'],
      );
      assert.deepEqual(
        view.pinnedIntel?.map((i) => i.id),
        ['intel_ally'],
      );

      assert.equal(
        view.recentEvents.some((e) => e.id === 1),
        false,
        'Unexplored rival stronghold_claimed event must be filtered',
      );
      const rumor = view.recentEvents.find((e) => e.id === 2);
      assert.ok(rumor, 'Distant rift_spawned should appear as a redacted rumor');
      assert.equal(rumor.payload.redacted, true);
      assert.equal(rumor.payload.q, undefined, 'Redacted rumor must not leak q');
      assert.equal(rumor.payload.r, undefined, 'Redacted rumor must not leak r');
      assert.ok(view.recentEvents.some((e) => e.id === 3), 'Global event must remain');
      assert.ok(view.recentEvents.some((e) => e.id === 4), 'Explored-tile event must remain');

      // Also verify direct filterEventsForViewer helper
      const directFiltered = filterEventsForViewer(
        events,
        ALICE,
        new Set([coordKey(2, 2)]),
        new Set([coordKey(9, 9)]),
        new Set([ALICE, BOB]),
      );
      assert.deepEqual(
        directFiltered.map((e) => e.id),
        [2, 3, 4],
      );
    },
  );

  await runTest('1,000-lord Top-N obfuscated projection + sparse:true trimming', () => {
    const snap = makeBaseSnapshot(24);
    const aliceIdx = snap.tiles.findIndex((t) => t.q === 5 && t.r === 5);
    snap.tiles[aliceIdx] = makeTile(5, 5, {
      owner: ALICE,
      isStronghold: true,
      structures: { keep: 1, barracks: 0, watchtower: 0, vault: 0 },
    });
    snap.lords[ALICE] = makeLord(ALICE, {
      callsign: 'Alice',
      essence: 1,
      gold: 777,
    });
    for (let i = 0; i < 999; i += 1) {
      const addr = `GLORD${String(i).padStart(51, '0')}`;
      snap.lords[addr] = makeLord(addr, {
        callsign: `Lord-${i}`,
        essence: i + 10,
        gold: 5000 + i,
        grossYieldPerMin: 99,
        upkeepPerMin: 11,
        netIncomePerMin: 88,
      });
    }

    const t0 = Date.now();
    const sparseView = projectSnapshotForViewer(
      snap,
      ALICE,
      new Map([[ALICE, new Set<string>()]]),
      { sparse: true, maxPublicLords: 20 },
    );
    const elapsedMs = Date.now() - t0;

    assert.equal(sparseView.fogMode, true);
    assert.equal(sparseView.sparseMode, true);
    assert.equal(sparseView.totalLordCount, 1000);
    assert.equal(Object.keys(sparseView.lords).length, 21, 'Expected Top-20 + viewer Alice = 21 lords');
    assert.ok(sparseView.tiles.length < 576, 'Sparse mode must omit unexplored tiles');
    assert.equal(
      sparseView.tiles.filter((t) => t.visibility === 'unexplored').length,
      0,
      'Sparse mode must contain zero unexplored tiles',
    );
    assert.equal(sparseView.lords[ALICE]?.gold, 777, 'Viewer retains own gold');

    const topLordAddr = `GLORD${String(998).padStart(51, '0')}`;
    const topLord = sparseView.lords[topLordAddr];
    assert.ok(topLord, 'Highest-essence lord must be included in Top-20');
    assert.equal(topLord.gold, 0, 'Rival gold must be obfuscated');
    assert.equal(topLord.bondedGold, 0, 'Rival bondedGold must be obfuscated');
    assert.equal(topLord.grossYieldPerMin, 0, 'Rival grossYieldPerMin must be obfuscated');
    assert.equal(topLord.upkeepPerMin, 0, 'Rival upkeepPerMin must be obfuscated');
    assert.equal(topLord.netIncomePerMin, 0, 'Rival netIncomePerMin must be obfuscated');
    assert.ok(elapsedMs < 500, `Expected 1,000-lord projection < 500ms, got ${elapsedMs}ms`);
  });

  await runTest('Per-shard async persistence save/load & legacy migration roundtrip', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-dagger-persist-'));
    try {
      // 1. Direct async shard save + index save + load
      const shardedDir = path.join(tmpDir, 'sharded');
      const r1 = makePersistedRealm(1, 'Shard I: Test');
      const r2 = makePersistedRealm(2, 'Shard II: Frontier');
      r2.gridSize = 24;

      await Promise.all([
        saveShardStateAsync(shardedDir, 1, r1),
        saveShardStateAsync(shardedDir, 2, r2),
        saveRealmsIndexAsync(shardedDir, {
          version: 1,
          savedAt: 1_700_000_020_000,
          nextRealmId: 3,
          realmIds: [1, 2],
        }),
      ]);

      assert.equal(fs.existsSync(getRealmsIndexPath(shardedDir)), true);
      assert.equal(fs.existsSync(getShardStatePath(shardedDir, 1)), true);
      assert.equal(fs.existsSync(getShardStatePath(shardedDir, 2)), true);

      const loaded = loadShardedRealmsState(shardedDir, path.join(shardedDir, 'realms-state.json'));
      assert.ok(loaded, 'Expected sharded load to succeed');
      assert.equal(loaded.nextRealmId, 3);
      assert.deepEqual(
        loaded.realms.map((r) => r.realmId),
        [1, 2],
      );
      assert.equal(loaded.realms[1]?.gridSize, 24);
      assert.deepEqual(loaded.realms[0]?.exploredByLord?.[ALICE], ['1,1', '2,2']);

      // 2. Legacy single-file auto-migration roundtrip (zero data loss)
      const legacyDir = path.join(tmpDir, 'legacy');
      const legacyPath = path.join(legacyDir, 'realms-state.json');
      const r3 = makePersistedRealm(3, 'Shard III: Legacy');
      saveRealmsStateAtomic(
        {
          version: 1,
          savedAt: 1_700_000_030_000,
          nextRealmId: 4,
          realms: [r1, r3],
        },
        legacyPath,
      );

      assert.equal(fs.existsSync(getRealmsIndexPath(legacyDir)), false);
      const migrated = loadShardedRealmsState(legacyDir, legacyPath);
      assert.ok(migrated, 'Expected legacy auto-migration to return persisted state');
      assert.equal(migrated.nextRealmId, 4);
      assert.deepEqual(
        migrated.realms.map((r) => r.realmId),
        [1, 3],
      );
      assert.equal(fs.existsSync(legacyPath), true, 'Legacy backup file must be preserved');
      assert.equal(fs.existsSync(getRealmsIndexPath(legacyDir)), true, 'Sharded index must be created');
      assert.equal(fs.existsSync(getShardStatePath(legacyDir, 1)), true);
      assert.equal(fs.existsSync(getShardStatePath(legacyDir, 3)), true);

      // Subsequent load reads cleanly from sharded index/files
      const reloaded = loadShardedRealmsState(legacyDir, legacyPath);
      assert.ok(reloaded);
      assert.deepEqual(
        reloaded.realms.map((r) => r.name),
        ['Shard I: Test', 'Shard III: Legacy'],
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await runTest('Warband tactical beacons zero-leak filtering (ally vs rival vs spectator)', () => {
    const snap = makeBaseSnapshot(16);
    snap.lords[ALICE] = makeLord(ALICE, { callsign: 'Alice', warbandId: 'wb_alpha' });
    snap.lords[BOB] = makeLord(BOB, { callsign: 'Bob', warbandId: 'wb_alpha' });
    snap.lords[EVE] = makeLord(EVE, { callsign: 'Eve', warbandId: 'wb_rival' });
    snap.warbands = [
      {
        id: 'wb_alpha',
        name: 'Alpha Squad',
        leader: ALICE,
        members: [ALICE, BOB],
        warChestGold: 0,
        createdAt: 1_700_000_000_000,
      },
      {
        id: 'wb_rival',
        name: 'Rival Squad',
        leader: EVE,
        members: [EVE],
        warChestGold: 0,
        createdAt: 1_700_000_000_000,
      },
    ];
    const aliceBeacon: TacticalBeacon = {
      id: 'bcn_alice_1',
      q: 8,
      r: 8,
      kind: 'rally',
      author: ALICE,
      authorCallsign: 'Alice',
      warbandId: 'wb_alpha',
      note: 'Hit core rift together',
      createdAt: 1_700_000_005_000,
      expiresAt: 1_700_000_095_000,
    };
    const eveBeacon: TacticalBeacon = {
      id: 'bcn_eve_1',
      q: 12,
      r: 12,
      kind: 'danger',
      author: EVE,
      authorCallsign: 'Eve',
      warbandId: 'wb_rival',
      createdAt: 1_700_000_005_000,
      expiresAt: 1_700_000_095_000,
    };
    snap.beacons = [aliceBeacon, eveBeacon];

    const emptyExplored = new Map<string, Set<string>>();
    const aliceView = projectSnapshotForViewer(snap, ALICE, emptyExplored);
    const bobView = projectSnapshotForViewer(snap, BOB, emptyExplored);
    const eveView = projectSnapshotForViewer(snap, EVE, emptyExplored);
    const spectatorView = projectSnapshotForViewer(snap, null, emptyExplored);

    assert.deepEqual(
      aliceView.beacons?.map((b) => b.id),
      ['bcn_alice_1'],
      'Alice must see her own beacon and never rival beacons',
    );
    assert.deepEqual(
      bobView.beacons?.map((b) => b.id),
      ['bcn_alice_1'],
      'Warband ally Bob must see Alice beacon and never rival beacons',
    );
    assert.deepEqual(
      eveView.beacons?.map((b) => b.id),
      ['bcn_eve_1'],
      'Rival Eve must only see her own beacon and never Alice beacon',
    );
    assert.deepEqual(
      spectatorView.beacons,
      [],
      'Unauthenticated spectators must see 0 beacons',
    );
  });

  await runTest('Wave 22 ExposedHex becomes explored for rivals while secrets stay redacted', () => {
    const snap = makeBaseSnapshot(16);
    const rivalTileIdx = snap.tiles.findIndex((t) => t.q === 12 && t.r === 12);
    snap.tiles[rivalTileIdx] = makeTile(12, 12, {
      biome: 'ashlands',
      owner: RIVAL,
      isStronghold: true,
      structures: { keep: 2, barracks: 3, watchtower: 2, vault: 1 },
      garrisonCommitment: '999888777',
      threatTier: 3,
      reserveUnits: 22,
      recruitQueue: [
        {
          id: 'rec_hidden',
          unit: 'raider',
          count: 5,
          startedAt: 1_700_000_001_000,
          completesAt: 1_700_000_050_000,
        },
      ],
      equippedRelicId: 42,
    });
    snap.lords[ALICE] = makeLord(ALICE, { callsign: 'Alice' });
    snap.lords[EVE] = makeLord(EVE, { callsign: 'Eve' });
    snap.lords[RIVAL] = makeLord(RIVAL, { callsign: 'Rival' });

    const activeExposure: ExposedHex = {
      q: 12,
      r: 12,
      exposedBy: ALICE,
      exposedByCallsign: 'Alice',
      exposedAt: snap.serverTime - 5_000,
      expiresAt: snap.serverTime + 175_000,
    };
    const expiredExposure: ExposedHex = {
      q: 14,
      r: 14,
      exposedBy: ALICE,
      exposedByCallsign: 'Alice',
      exposedAt: snap.serverTime - 200_000,
      expiresAt: snap.serverTime - 1_000,
    };
    snap.exposedHexes = [activeExposure, expiredExposure];
    snap.recentEvents = [
      {
        id: 101,
        type: 'location_exposed',
        timestamp: snap.serverTime - 5_000,
        summary: 'Alice exposed (12,12) to the entire Realm for 3m!',
        payload: { q: 12, r: 12, exposedBy: ALICE },
      },
    ];

    const eveView = projectSnapshotForViewer(
      snap,
      EVE,
      new Map<string, Set<string>>(),
      { sparse: true },
    );
    assert.equal(eveView.exposedHexes?.length, 1, 'Expired exposure must be filtered out');
    assert.equal(eveView.exposedHexes?.[0]?.q, 12);
    assert.equal(eveView.exposedHexes?.[0]?.r, 12);

    const exposedTile = eveView.tiles.find((t) => t.q === 12 && t.r === 12);
    assert.ok(exposedTile, 'Unrelated rival Eve must see exposed hex (12,12)');
    assert.equal(exposedTile.visibility, 'explored');
    assert.equal(exposedTile.owner, RIVAL);
    assert.equal(exposedTile.biome, 'ashlands');
    assert.equal(exposedTile.structures.keep, 2);
    assert.equal(exposedTile.structures.barracks, 0, 'barracks must stay redacted');
    assert.equal(exposedTile.structures.watchtower, 0, 'watchtower must stay redacted');
    assert.equal(exposedTile.structures.vault, 0, 'vault must stay redacted');
    assert.equal(exposedTile.garrisonCommitment, null, 'garrisonCommitment must stay redacted');
    assert.equal(exposedTile.threatTier, 0, 'threatTier must stay redacted');
    assert.equal(exposedTile.reserveUnits, 0, 'reserveUnits must stay redacted');
    assert.deepEqual(exposedTile.recruitQueue, [], 'recruitQueue must stay redacted');
    assert.equal(exposedTile.equippedRelicId, null, 'equippedRelicId must stay redacted');

    assert.equal(
      eveView.tiles.some((t) => t.q === 14 && t.r === 14),
      false,
      'Expired exposed hex (14,14) must stay hidden in sparse fog view',
    );
    assert.ok(
      eveView.recentEvents.some((e) => e.id === 101 && e.type === 'location_exposed'),
      'location_exposed Chronicle event must be globally visible',
    );
  });

  await runTest('A viewer who has not signed in gets one empty clearing, never the map', () => {
    const snap = makeBaseSnapshot(16);
    // Every hex but a few belongs to someone, so any clearing overlaps rival land
    snap.tiles = snap.tiles.map((t) => (t.q % 4 === 0 ? { ...t, owner: RIVAL, reserveUnits: 9 } : t));
    snap.lords[RIVAL] = makeLord(RIVAL, { callsign: 'Rival', gold: 321 });
    snap.recentProofs = [
      { id: 'p1', circuit: 'stealth_march', prover: RIVAL, publicSignals: ['1', '5', '4', '8'], verified: true, timestamp: 1, proof: {} },
    ];
    snap.recentEvents = [
      { id: 1, type: 'stronghold_claimed', timestamp: 1, summary: 'Rival settled (4,8)', payload: { address: RIVAL, q: 4, r: 8 } },
    ];
    for (const viewer of [null, undefined, '', EVE]) {
      const view = projectSnapshotForViewer(snap, viewer, new Map());
      const lit = view.tiles.filter((t) => t.visibility !== 'unexplored');
      assert.equal(view.fogMode, true);
      assert.ok(lit.length > 0 && lit.length <= 19, `${lit.length} hexes visible`);
      assert.equal(view.tiles.some((t) => t.owner), false, 'A clearing must not show rival land');
      assert.equal(view.lords[RIVAL]?.gold, 0);
      assert.equal(view.lords[RIVAL]?.deeds, 64, 'Deeds count towards the Crown, so the ranking shows them all');
      assert.deepEqual(view.recentEvents, []);
      assert.deepEqual([view.recentProofs[0]!.publicSignals, view.recentProofs[0]!.proof], [[], undefined]);
    }
    assert.deepEqual(projectSnapshotForViewer(snap, RIVAL, new Map()).recentProofs[0]!.publicSignals, ['1', '5', '4', '8']);

    // An exposed hex somewhere else must not cost a newcomer their clearing
    snap.exposedHexes = [
      { q: 0, r: 0, exposedBy: RIVAL, exposedByCallsign: 'Rival', exposedAt: snap.serverTime, expiresAt: snap.serverTime + 60_000 },
    ];
    assert.ok(projectSnapshotForViewer(snap, EVE, new Map(), { sparse: true }).tiles.length > 1);
  });

  await runTest('View tokens cannot be forged, moved to another lord or used after a day', () => {
    const lord = 'GB46OU6TMJFHW6XCTEALXTWI274IO3ASXDUR3C5DXLAE5Q5I7DTBGS3K';
    const other = 'GA7QC6CLWMR453G4VKCEZTMU544CM6EBETQY7HKSCQVYYVRLRA4TTV3J';
    const now = Date.now();
    const { token, expiresAt } = issueViewToken(lord, now);
    assert.equal(verifyViewToken(token, now), lord);
    assert.equal(verifyViewToken(token, expiresAt), null, 'expired');
    assert.equal(verifyViewToken(token.replace(lord, other), now), null, 'moved to another lord');
    assert.equal(verifyViewToken(token.replace(String(expiresAt), String(expiresAt + 1)), now), null, 'extended');
    for (const bad of [undefined, null, '', lord, `${lord}.${expiresAt}.`, `${token}.x`, {}]) {
      assert.equal(verifyViewToken(bad, now), null);
    }

    const saved = process.env.HEX_OBSERVER_KEY;
    delete process.env.HEX_OBSERVER_KEY;
    assert.equal(isObserverKey(''), false, 'no key configured');
    process.env.HEX_OBSERVER_KEY = 'short';
    assert.equal(isObserverKey('short'), false, 'short keys are refused');
    process.env.HEX_OBSERVER_KEY = 'a-long-enough-key';
    assert.deepEqual([isObserverKey('a-long-enough-key'), isObserverKey('a-long-enough-kez')], [true, false]);
    if (saved === undefined) delete process.env.HEX_OBSERVER_KEY;
    else process.env.HEX_OBSERVER_KEY = saved;
  });

  await runTest('Wave 22 Cartographer Map Chart HMAC export/import roundtrip & tamper rejection', () => {
    const engineAlice = 'GB46OU6TMJFHW6XCTEALXTWI274IO3ASXDUR3C5DXLAE5Q5I7DTBGS3K';
    const engineBob = 'GA7QC6CLWMR453G4VKCEZTMU544CM6EBETQY7HKSCQVYYVRLRA4TTV3J';
    const engine = new WorldEngine({ realmId: 7, name: 'Cartographer Test', gridSize: 16 });
    const baseState = makePersistedRealm(7, 'Cartographer Test');
    baseState.tiles = makeBaseSnapshot(16).tiles;
    baseState.lords = {};
    baseState.exploredByLord = {};
    engine.importState(baseState);
    engine.register({ address: engineAlice, callsign: 'Alice', isAgent: false });
    engine.register({ address: engineBob, callsign: 'Bob', isAgent: false });

    // Explore Alice's first visible landing hex
    const aliceInitial = engine.getSnapshotForViewer(engineAlice, { sparse: true });
    const landingTiles = aliceInitial.tiles.filter((t) => t.visibility === 'visible');
    assert.ok(landingTiles.length >= 2, 'Expected visible landing clearing for Alice');
    const hexA = landingTiles[0]!;
    const hexB = landingTiles[1]!;

    engine.exploreTile({ address: engineAlice, q: hexA.q, r: hexA.r });

    // Alice broadcasts hexA to the realm (15g, 60s cooldown)
    const exposed = engine.broadcastLocation({ address: engineAlice, q: hexA.q, r: hexA.r, fogView: true });
    assert.equal(exposed.ok, true);
    assert.equal(exposed.exposedHex.q, hexA.q);
    assert.equal(exposed.exposedHex.r, hexA.r);
    assert.equal(exposed.costGold, 15);
    assert.throws(
      () => engine.broadcastLocation({ address: engineAlice, q: hexB.q, r: hexB.r, fogView: true }),
      /cooldown/i,
      'Immediate second broadcast by same Lord must hit cooldown',
    );

    const chart = engine.exportMapChart(engineAlice);
    assert.equal(chart.version, 1);
    assert.equal(chart.realmId, 7);
    assert.equal(chart.gridSize, 16);
    assert.ok(chart.coords.some(([q, r]) => q === hexA.q && r === hexA.r));
    assert.match(chart.signature, /^[0-9a-f]{64}$/);

    // Bob imports valid chart -> succeeds with zero scan energy spent
    const imported = engine.importMapChart(engineBob, chart, { fogView: true });
    assert.equal(imported.ok, true);
    assert.ok(imported.importedCount >= 1);
    assert.equal(imported.exportedByCallsign, 'Alice');
    assert.ok(
      imported.snapshot.tiles.some(
        (t) => t.q === hexA.q && t.r === hexA.r && (t.visibility === 'explored' || t.visibility === 'visible'),
      ),
      'Bob must now see imported explored hex',
    );

    // Tampered coords must be rejected
    const tamperedCoords = {
      ...chart,
      coords: [...chart.coords, [15, 15] as [number, number]],
    };
    assert.throws(
      () => engine.importMapChart(engineBob, tamperedCoords),
      /signature/i,
      'Tampered coords must fail HMAC signature verification',
    );

    // Forged signature must be rejected
    const forgedSig = {
      ...chart,
      signature: '0'.repeat(64),
    };
    assert.throws(
      () => engine.importMapChart(engineBob, forgedSig),
      /signature/i,
      'Forged signature must fail HMAC verification',
    );

    // Wrong realm chart must be rejected
    const wrongRealm = { ...chart, realmId: 999 };
    assert.throws(
      () => engine.importMapChart(engineBob, wrongRealm),
      /Realm/i,
      'Wrong realm chart must be rejected',
    );
  });

  console.log(`\nALL NODE FOG & PERSISTENCE UNIT TESTS PASSED (${Date.now() - startedAt}ms)`);
}

main().catch((err) => {
  console.error('[FOG UNIT TEST FAILURE]', err);
  process.exit(1);
});
