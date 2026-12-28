import {
  BASE_VISION_RADIUS,
  computeActiveVisionSet,
  computeTileVisibility,
  coordKey,
  hexDistance,
  pickBestSpawnHex,
  type GameEvent,
  type LordProfile,
  type RealmSnapshot,
  type Squad,
  type TileState,
  type TileVisibility,
} from '@hex-and-dagger/game-core';

export interface ProjectFogOptions {
  sparse?: boolean;
  maxPublicLords?: number;
}

const ZERO_SQUAD: Squad = { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };

/** Stands in for the address of a viewer who has not signed in. No lord can have it. */
export const SPECTATOR = 'spectator';

const GLOBAL_EVENT_TYPES = new Set([
  'crown_claimed',
  'shard_crowned',
  'season_reset',
  'cataclysm_started',
  'cataclysm_rotated',
  'drand_pulse',
  'realm_booted',
]);

const COORD_EVENT_TYPES = new Set([
  'tile_explored',
  'stronghold_claimed',
  'battle_resolved',
  'pvp_battle_resolved',
  'neutral_battle_resolved',
  'rift_battle_resolved',
  'stealth_march_launched',
  'bounty_posted',
  'bounty_claimed',
  'bounty_refunded',
  'rift_spawned',
  'rift_opened',
  'rift_claimed',
  'rift_expired',
  'rift_surge',
  'rift_collapse_ready',
  'rift_collapsed',
  'rift_delved',
  'structure_upgraded',
  'recruit_started',
  'recruit_completed',
  'scout_requested',
  'scout_answered',
  'scout_timed_out',
  'troops_reinforced',
  'siege_arrived',
  'relic_looted',
  'rebirth_relief',
]);

function scrubUnexploredTile(tile: TileState): TileState {
  return {
    q: tile.q,
    r: tile.r,
    biome: 'meadow',
    owner: null,
    deedTokenId: null,
    isStronghold: false,
    structures: { keep: 0, barracks: 0, watchtower: 0, vault: 0 },
    neutralGuards: { ...ZERO_SQUAD },
    garrisonCommitment: null,
    threatTier: 0,
    reserveUnits: 0,
    lastHarvestAt: 0,
    recruitQueue: [],
    equippedRelicId: null,
    visibility: 'unexplored',
  };
}

function redactExploredTile(tile: TileState): TileState {
  return {
    ...tile,
    structures: {
      keep: tile.structures.keep,
      barracks: 0,
      watchtower: 0,
      vault: 0,
    },
    neutralGuards: { ...tile.neutralGuards },
    garrisonCommitment: null,
    threatTier: 0,
    reserveUnits: 0,
    lastHarvestAt: 0,
    recruitQueue: [],
    equippedRelicId: null,
    visibility: 'explored',
  };
}

function eventInvolvesMembers(event: GameEvent, members: ReadonlySet<string>): boolean {
  const payload = event.payload;
  const actorFields = [
    payload.address,
    payload.attacker,
    payload.defender,
    payload.claimer,
    payload.poster,
    payload.breaker,
    payload.victim,
    payload.leader,
    payload.lordA,
    payload.lordB,
    payload.actor,
    payload.prover,
    payload.owner,
  ];
  for (const field of actorFields) {
    if (typeof field === 'string' && members.has(field)) {
      return true;
    }
  }
  const winner = payload.winner;
  if (winner && typeof winner === 'object' && !Array.isArray(winner)) {
    const addr = (winner as Record<string, unknown>).address;
    if (typeof addr === 'string' && members.has(addr)) {
      return true;
    }
  }
  const receipt = payload.receipt;
  if (receipt && typeof receipt === 'object' && !Array.isArray(receipt)) {
    const addr = (receipt as Record<string, unknown>).address;
    if (typeof addr === 'string' && members.has(addr)) {
      return true;
    }
  }
  return false;
}

function extractEventCoords(payload: Record<string, unknown>): Array<{ q: number; r: number }> {
  const coords: Array<{ q: number; r: number }> = [];
  if (typeof payload.q === 'number' && typeof payload.r === 'number') {
    coords.push({ q: payload.q, r: payload.r });
  }
  if (typeof payload.targetQ === 'number' && typeof payload.targetR === 'number') {
    coords.push({ q: payload.targetQ, r: payload.targetR });
  }
  if (typeof payload.fromQ === 'number' && typeof payload.fromR === 'number') {
    coords.push({ q: payload.fromQ, r: payload.fromR });
  }
  return coords;
}

export function filterEventsForViewer(
  events: GameEvent[],
  viewer: string,
  visibleSet: ReadonlySet<string>,
  exploredSet: ReadonlySet<string>,
  warbandMembers: ReadonlySet<string>,
): GameEvent[] {
  const members = warbandMembers.has(viewer)
    ? warbandMembers
    : new Set<string>([...warbandMembers, viewer]);

  const filtered: GameEvent[] = [];
  for (const event of events) {
    if (GLOBAL_EVENT_TYPES.has(event.type) || eventInvolvesMembers(event, members)) {
      filtered.push(event);
      continue;
    }

    const coords = extractEventCoords(event.payload);
    if (COORD_EVENT_TYPES.has(event.type) || coords.length > 0) {
      const hasKnownCoord = coords.some(({ q, r }) => {
        const key = coordKey(q, r);
        return visibleSet.has(key) || exploredSet.has(key);
      });
      if (hasKnownCoord) {
        filtered.push(event);
      } else if (event.type === 'rift_spawned') {
        filtered.push({
          ...event,
          summary: 'A distant Rift tremor echoes somewhere beneath the fog.',
          payload: {
            ...(event.payload.tier !== undefined ? { tier: event.payload.tier } : {}),
            ...(event.payload.status !== undefined ? { status: event.payload.status } : {}),
            ...(event.payload.drandRound !== undefined ? { drandRound: event.payload.drandRound } : {}),
            redacted: true,
          },
        });
      }
      continue;
    }
  }
  return filtered;
}

export function getWarbandMemberSet(
  snapshot: Pick<RealmSnapshot, 'lords' | 'warbands'>,
  viewerAddress: string,
): Set<string> {
  const members = new Set<string>([viewerAddress]);
  const warbandId = snapshot.lords[viewerAddress]?.warbandId;
  if (!warbandId) return members;
  const band = snapshot.warbands.find((w) => w.id === warbandId);
  if (band) {
    for (const member of band.members) {
      members.add(member);
    }
  }
  return members;
}

export function redactRivalProfile(lord: LordProfile): LordProfile {
  return {
    ...lord,
    gold: 0,
    bondedGold: 0,
    grossYieldPerMin: 0,
    upkeepPerMin: 0,
    ...(lord.netIncomePerMin !== undefined ? { netIncomePerMin: 0 } : {}),
  };
}

export function projectSnapshotForViewer(
  snapshot: RealmSnapshot,
  viewer: string | null | undefined,
  exploredByLord: ReadonlySet<string> | ReadonlyMap<string, ReadonlySet<string>>,
  options?: ProjectFogOptions,
): RealmSnapshot {
  const now = snapshot.serverTime || Date.now();
  const activeExposedHexes = (snapshot.exposedHexes ?? []).filter((e) => e.expiresAt > now);

  // Someone who has not proved who they are sees what a newcomer would: one empty clearing.
  const viewerAddress = viewer || SPECTATOR;
  const warbandMembers = getWarbandMemberSet(snapshot, viewerAddress);
  const viewerWarbandId = snapshot.lords[viewerAddress]?.warbandId ?? null;

  // Read-time union of explored memory across Warband teammates (never mutates private sets).
  const effectiveExplored = new Set<string>();
  const isExploredMap = (
    input: ReadonlySet<string> | ReadonlyMap<string, ReadonlySet<string>>,
  ): input is ReadonlyMap<string, ReadonlySet<string>> =>
    typeof (input as ReadonlyMap<string, ReadonlySet<string>>).get === 'function';

  if (isExploredMap(exploredByLord)) {
    for (const member of warbandMembers) {
      const memberSet = exploredByLord.get(member);
      if (!memberSet) continue;
      for (const key of memberSet) {
        effectiveExplored.add(key);
      }
    }
  } else {
    for (const key of exploredByLord) {
      effectiveExplored.add(key);
    }
  }

  // Realm-wide exposed hexes are added to effectiveExplored for every viewer (secret garrison fields stay redacted).
  const hasExplored = effectiveExplored.size > 0;
  for (const exp of activeExposedHexes) {
    effectiveExplored.add(coordKey(exp.q, exp.r));
  }

  const activeVision = computeActiveVisionSet(snapshot.tiles, viewerAddress, warbandMembers);

  // Pre-spawn landing clearing: reveal a cozy radius-2 clearing around the viewer's
  // deterministic outer-rim spawn hex without leaking the rest of the map or mutating explored sets.
  const viewerOwnsTile = snapshot.tiles.some((tile) => tile.owner === viewerAddress);
  if (!viewerOwnsTile && !hasExplored && activeVision.size === 0) {
    const landing = pickBestSpawnHex(
      snapshot.tiles,
      snapshot.rifts,
      snapshot.gridSize,
      viewerAddress,
    );
    if (landing) {
      for (const tile of snapshot.tiles) {
        // Anyone can make a new wallet for a fresh clearing, so it never shows another lord's hex
        if (!tile.owner && hexDistance(tile.q, tile.r, landing.q, landing.r) <= BASE_VISION_RADIUS) {
          activeVision.add(coordKey(tile.q, tile.r));
        }
      }
    }
  }

  const sparse = Boolean(options?.sparse);
  const maxPublicLords = Math.max(0, options?.maxPublicLords ?? 20);

  const visibilityByCoord = new Map<string, TileVisibility>();
  const knownOwners = new Set<string>();
  const deedsByLord = new Map<string, number>();
  const projectedTiles: TileState[] = [];

  for (const tile of snapshot.tiles) {
    if (tile.owner) {
      deedsByLord.set(tile.owner, (deedsByLord.get(tile.owner) ?? 0) + 1);
    }

    const key = coordKey(tile.q, tile.r);
    const visibility = computeTileVisibility(tile.q, tile.r, activeVision, effectiveExplored);
    visibilityByCoord.set(key, visibility);

    if (visibility === 'visible') {
      if (tile.owner) knownOwners.add(tile.owner);
      projectedTiles.push({ ...tile, visibility: 'visible' as const });
    } else if (visibility === 'explored') {
      if (tile.owner) knownOwners.add(tile.owner);
      projectedTiles.push(redactExploredTile(tile));
    } else if (!sparse) {
      projectedTiles.push(scrubUnexploredTile(tile));
    }
  }

  // Active Rifts only: exclude collapsed Rifts from visibility & hiddenRiftCount.
  let hiddenRiftCount = 0;
  const projectedRifts = snapshot.rifts.filter((rift) => {
    if (rift.status === 'collapsed') {
      return false;
    }
    const vis = visibilityByCoord.get(coordKey(rift.q, rift.r)) ?? 'unexplored';
    if (vis === 'visible' || vis === 'explored') {
      return true;
    }
    hiddenRiftCount += 1;
    return false;
  });

  const projectedMarches = snapshot.marches.filter((march) => {
    if (march.attacker === viewerAddress || warbandMembers.has(march.attacker)) {
      return true;
    }
    if (activeVision.has(coordKey(march.fromQ, march.fromR))) {
      return true;
    }
    if (
      march.revealedTargetQ !== undefined &&
      march.revealedTargetR !== undefined &&
      activeVision.has(coordKey(march.revealedTargetQ, march.revealedTargetR))
    ) {
      return true;
    }
    return false;
  });

  const projectedScouts = snapshot.scouts.filter((scout) => {
    if (
      scout.attacker === viewerAddress ||
      scout.defender === viewerAddress ||
      warbandMembers.has(scout.attacker) ||
      warbandMembers.has(scout.defender)
    ) {
      return true;
    }
    return activeVision.has(coordKey(scout.q, scout.r));
  });

  const projectedBounties = snapshot.bounties.filter((bounty) => {
    if (
      bounty.poster === viewerAddress ||
      (bounty.claimedBy && bounty.claimedBy === viewerAddress) ||
      warbandMembers.has(bounty.poster) ||
      (bounty.claimedBy && warbandMembers.has(bounty.claimedBy))
    ) {
      return true;
    }
    const key = coordKey(bounty.targetQ, bounty.targetR);
    return activeVision.has(key) || effectiveExplored.has(key);
  });

  const projectedTreaties = snapshot.treaties.filter(
    (treaty) =>
      treaty.lordA === viewerAddress ||
      treaty.lordB === viewerAddress ||
      warbandMembers.has(treaty.lordA) ||
      warbandMembers.has(treaty.lordB),
  );

  const projectedPinnedIntel = snapshot.pinnedIntel?.filter((intel) => {
    if (intel.scoutedBy === viewerAddress || warbandMembers.has(intel.scoutedBy)) {
      return true;
    }
    if (intel.defender === viewerAddress) {
      return true;
    }
    if (viewerWarbandId && intel.warbandId === viewerWarbandId) {
      return true;
    }
    const key = coordKey(intel.q, intel.r);
    return activeVision.has(key) || effectiveExplored.has(key);
  });

  const projectedBeacons = (snapshot.beacons ?? []).filter(
    (b) => b.author === viewerAddress || (viewerWarbandId !== null && b.warbandId === viewerWarbandId),
  );

  // A march proof's public signals contain the hex it left from
  const projectedProofs = snapshot.recentProofs.map((receipt) =>
    warbandMembers.has(receipt.prover) ? receipt : { ...receipt, publicSignals: [], proof: undefined },
  );

  const projectedEvents = filterEventsForViewer(
    snapshot.recentEvents,
    viewerAddress,
    activeVision,
    effectiveExplored,
    warbandMembers,
  );

  // 1,000-lord obfuscated & Top-N leaderboard projection.
  const allLords = Object.values(snapshot.lords);
  const totalLordCount = allLords.length;
  const topLords = [...allLords]
    .sort((a, b) => {
      if (b.essence !== a.essence) return b.essence - a.essence;
      const deedsDiff = (deedsByLord.get(b.address) ?? 0) - (deedsByLord.get(a.address) ?? 0);
      if (deedsDiff !== 0) return deedsDiff;
      if (b.victories !== a.victories) return b.victories - a.victories;
      return a.address.localeCompare(b.address);
    })
    .slice(0, maxPublicLords);

  const includedLordAddresses = new Set<string>();
  includedLordAddresses.add(viewerAddress);
  for (const member of warbandMembers) includedLordAddresses.add(member);
  for (const owner of knownOwners) includedLordAddresses.add(owner);
  for (const lord of topLords) includedLordAddresses.add(lord.address);

  const projectedLords: Record<string, LordProfile> = {};
  for (const addr of includedLordAddresses) {
    const profile = snapshot.lords[addr];
    if (!profile) continue;
    const isSelfOrAlly = addr === viewerAddress || warbandMembers.has(addr);
    const isVisibleOrExploredOwner = knownOwners.has(addr);
    projectedLords[addr] = {
      ...(isSelfOrAlly || isVisibleOrExploredOwner ? profile : redactRivalProfile(profile)),
      deeds: deedsByLord.get(addr) ?? 0,
    };
  }

  return {
    ...snapshot,
    fogMode: true,
    ...(sparse ? { sparseMode: true } : {}),
    exploredCount: effectiveExplored.size,
    hiddenRiftCount,
    totalLordCount,
    tiles: projectedTiles,
    rifts: projectedRifts,
    marches: projectedMarches,
    scouts: projectedScouts,
    bounties: projectedBounties,
    treaties: projectedTreaties,
    ...(snapshot.pinnedIntel !== undefined ? { pinnedIntel: projectedPinnedIntel } : {}),
    beacons: projectedBeacons,
    recentProofs: projectedProofs,
    exposedHexes: activeExposedHexes,
    lords: projectedLords,
    recentEvents: projectedEvents,
  };
}
