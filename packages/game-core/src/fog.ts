// HEX & DAGGER — Shared Dark Forest Fog-of-War Rules & Helpers
// Pure deterministic helpers shared by World Node, Web Atlas, and Agent SDK.

import {
  hexDistance,
  hexNeighbors,
  type RiftDungeon,
  type TileState,
} from './index.js';

export type TileVisibility = 'unexplored' | 'explored' | 'visible';

export const BASE_VISION_RADIUS = 2;

export function coordKey(q: number, r: number): string {
  return `${q},${r}`;
}

export function getTileVisionRadius(tile: Pick<TileState, 'structures'>): number {
  return BASE_VISION_RADIUS + Math.min(3, Math.max(0, tile.structures.watchtower));
}

export function computeActiveVisionSet(
  tiles: TileState[],
  viewerAddress: string,
  warbandMembers?: ReadonlySet<string>,
): Set<string> {
  const vision = new Set<string>();
  if (!viewerAddress) return vision;

  const sources: Array<{ q: number; r: number; radius: number }> = [];
  for (const tile of tiles) {
    if (!tile.owner) continue;
    const isSelf = tile.owner === viewerAddress;
    const isAlly = warbandMembers ? warbandMembers.has(tile.owner) : false;
    if (isSelf || isAlly) {
      sources.push({
        q: tile.q,
        r: tile.r,
        radius: getTileVisionRadius(tile),
      });
    }
  }

  if (sources.length === 0) return vision;

  for (const tile of tiles) {
    for (const src of sources) {
      if (hexDistance(tile.q, tile.r, src.q, src.r) <= src.radius) {
        vision.add(coordKey(tile.q, tile.r));
        break;
      }
    }
  }

  return vision;
}

export function computeTileVisibility(
  q: number,
  r: number,
  activeVision: ReadonlySet<string>,
  exploredSet: ReadonlySet<string>,
): TileVisibility {
  const key = coordKey(q, r);
  if (activeVision.has(key)) return 'visible';
  if (exploredSet.has(key)) return 'explored';
  return 'unexplored';
}

export function getFrontierFogCoords(
  tiles: TileState[],
  gridSize: number,
  activeVision: ReadonlySet<string>,
  exploredSet: ReadonlySet<string>,
): Array<{ q: number; r: number; dist: number }> {
  const center = Math.floor(gridSize / 2);

  // If the viewer has no explored or visible tiles yet, return center landing candidates.
  if (activeVision.size === 0 && exploredSet.size === 0) {
    return tiles
      .map((tile) => ({
        q: tile.q,
        r: tile.r,
        dist: hexDistance(tile.q, tile.r, center, center),
      }))
      .filter((entry) => entry.dist <= BASE_VISION_RADIUS)
      .sort((a, b) => a.dist - b.dist || a.r - b.r || a.q - b.q);
  }

  let sumQ = 0;
  let sumR = 0;
  let count = 0;
  const preferActive = activeVision.size > 0;
  for (const tile of tiles) {
    const key = coordKey(tile.q, tile.r);
    if (preferActive ? activeVision.has(key) : exploredSet.has(key)) {
      sumQ += tile.q;
      sumR += tile.r;
      count += 1;
    }
  }
  const anchorQ = count > 0 ? Math.round(sumQ / count) : center;
  const anchorR = count > 0 ? Math.round(sumR / count) : center;

  const frontier: Array<{ q: number; r: number; dist: number }> = [];
  for (const tile of tiles) {
    if (computeTileVisibility(tile.q, tile.r, activeVision, exploredSet) !== 'unexplored') {
      continue;
    }
    const adjacentToKnown = hexNeighbors(tile.q, tile.r, gridSize).some((n) => {
      const nKey = coordKey(n.q, n.r);
      return activeVision.has(nKey) || exploredSet.has(nKey);
    });
    if (!adjacentToKnown) continue;
    frontier.push({
      q: tile.q,
      r: tile.r,
      dist: hexDistance(tile.q, tile.r, anchorQ, anchorR),
    });
  }

  frontier.sort((a, b) => a.dist - b.dist || a.r - b.r || a.q - b.q);
  return frontier;
}

export function pickBestSpawnHex(
  tiles: TileState[],
  rifts: RiftDungeon[],
  gridSize: number,
): { q: number; r: number } | null {
  const activeRiftKeys = new Set(
    rifts.filter((rf) => rf.status !== 'collapsed').map((rf) => coordKey(rf.q, rf.r)),
  );

  const candidates = tiles.filter(
    (tile) => tile.owner === null && !tile.isStronghold && !activeRiftKeys.has(coordKey(tile.q, tile.r)),
  );
  if (candidates.length === 0) return null;

  const ownedTiles = tiles.filter((tile) => tile.owner !== null);
  const minDistToOwned = (tile: TileState): number => {
    if (ownedTiles.length === 0) return Infinity;
    let best = Infinity;
    for (const owned of ownedTiles) {
      const d = hexDistance(tile.q, tile.r, owned.q, owned.r);
      if (d < best) best = d;
    }
    return best;
  };

  const isPreferredBiome = (tile: TileState): boolean =>
    tile.biome === 'meadow' || tile.biome === 'crags';

  const tiers: TileState[][] = [
    candidates.filter((t) => isPreferredBiome(t) && minDistToOwned(t) >= 3),
    candidates.filter((t) => minDistToOwned(t) >= 3),
    candidates.filter((t) => isPreferredBiome(t) && minDistToOwned(t) >= 2),
    candidates.filter((t) => minDistToOwned(t) >= 2),
    candidates.filter((t) => isPreferredBiome(t)),
    candidates,
  ];

  const pool = tiers.find((tier) => tier.length > 0) ?? candidates;
  const center = Math.floor(gridSize / 2);
  const idealDist = Math.max(2, Math.round(gridSize * 0.32));

  const biomeRank = (biome: TileState['biome']): number => {
    if (biome === 'meadow') return 0;
    if (biome === 'crags') return 1;
    if (biome === 'marsh') return 2;
    if (biome === 'peaks') return 3;
    return 4;
  };

  const sorted = [...pool].sort((a, b) => {
    const da = Math.abs(hexDistance(a.q, a.r, center, center) - idealDist);
    const db = Math.abs(hexDistance(b.q, b.r, center, center) - idealDist);
    if (da !== db) return da - db;
    const ba = biomeRank(a.biome);
    const bb = biomeRank(b.biome);
    if (ba !== bb) return ba - bb;
    return a.r - b.r || a.q - b.q;
  });

  return { q: sorted[0].q, r: sorted[0].r };
}
