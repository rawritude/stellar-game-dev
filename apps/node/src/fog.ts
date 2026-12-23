import {
  BASE_VISION_RADIUS,
  computeActiveVisionSet,
  computeTileVisibility,
  coordKey,
  hexDistance,
  pickBestSpawnHex,
  type RealmSnapshot,
  type Squad,
  type TileState,
  type TileVisibility,
} from '@hex-and-dagger/game-core';

const ZERO_SQUAD: Squad = { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };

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
    neutralGuards: { ...ZERO_SQUAD },
    reserveUnits: 0,
    recruitQueue: [],
    threatTier: 0,
    visibility: 'explored',
  };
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

export function projectSnapshotForViewer(
  snapshot: RealmSnapshot,
  viewerAddress: string | null | undefined,
  exploredKeys: ReadonlySet<string>,
): RealmSnapshot {
  if (!viewerAddress) {
    return snapshot;
  }

  const warbandMembers = getWarbandMemberSet(snapshot, viewerAddress);
  const activeVision = computeActiveVisionSet(snapshot.tiles, viewerAddress, warbandMembers);

  // Pre-spawn landing clearing: reveal a cozy radius-2 clearing around the best spawn hex
  // without leaking the rest of the map or mutating exploredKeys.
  const viewerOwnsTile = snapshot.tiles.some((tile) => tile.owner === viewerAddress);
  if (!viewerOwnsTile && exploredKeys.size === 0 && activeVision.size === 0) {
    const landing = pickBestSpawnHex(snapshot.tiles, snapshot.rifts, snapshot.gridSize);
    if (landing) {
      for (const tile of snapshot.tiles) {
        if (hexDistance(tile.q, tile.r, landing.q, landing.r) <= BASE_VISION_RADIUS) {
          activeVision.add(coordKey(tile.q, tile.r));
        }
      }
    }
  }

  const visibilityByCoord = new Map<string, TileVisibility>();
  const projectedTiles = snapshot.tiles.map((tile) => {
    const key = coordKey(tile.q, tile.r);
    const visibility = computeTileVisibility(tile.q, tile.r, activeVision, exploredKeys);
    visibilityByCoord.set(key, visibility);

    if (visibility === 'visible') {
      return { ...tile, visibility: 'visible' as const };
    }
    if (visibility === 'explored') {
      return redactExploredTile(tile);
    }
    return scrubUnexploredTile(tile);
  });

  let hiddenRiftCount = 0;
  const projectedRifts = snapshot.rifts.filter((rift) => {
    const vis = visibilityByCoord.get(coordKey(rift.q, rift.r)) ?? 'unexplored';
    if (vis === 'visible' || vis === 'explored') {
      return true;
    }
    if (rift.status !== 'collapsed') {
      hiddenRiftCount += 1;
    }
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

  return {
    ...snapshot,
    fogMode: true,
    exploredCount: exploredKeys.size,
    hiddenRiftCount,
    tiles: projectedTiles,
    rifts: projectedRifts,
    marches: projectedMarches,
  };
}
