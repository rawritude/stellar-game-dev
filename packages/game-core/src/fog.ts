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
export const MAX_SCAN_ENERGY = 12;
export const SCAN_ENERGY_REGEN_MS = 5000;
export const SPAWN_GRACE_MS = 90_000;

export type CompassDirection = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

export interface RiftEchoHint {
  distance: number;
  direction: CompassDirection;
  intensity: 'strong' | 'faint';
}

const SQRT3_OVER_2 = 0.8660254037844386;

function oddRVisualCoords(q: number, r: number): { x: number; y: number } {
  return {
    x: q + ((r & 1) !== 0 ? 0.5 : 0),
    y: r * SQRT3_OVER_2,
  };
}

function compassFromDelta(dx: number, dy: number): CompassDirection {
  const sector = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  switch (sector) {
    case 0:
      return 'E';
    case 1:
      return 'SE';
    case 2:
      return 'S';
    case 3:
      return 'SW';
    case -1:
      return 'NE';
    case -2:
      return 'N';
    case -3:
      return 'NW';
    default:
      return 'W';
  }
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function computeRiftEchoHint(
  q: number,
  r: number,
  rifts: Array<{ q: number; r: number; status: string }>,
  maxDist = 4,
): RiftEchoHint | null {
  let nearest: { q: number; r: number; dist: number } | null = null;
  for (const rift of rifts) {
    if (rift.status === 'collapsed') continue;
    const dist = hexDistance(q, r, rift.q, rift.r);
    if (dist < 1 || dist > maxDist) continue;
    if (
      !nearest ||
      dist < nearest.dist ||
      (dist === nearest.dist && (rift.r < nearest.r || (rift.r === nearest.r && rift.q < nearest.q)))
    ) {
      nearest = { q: rift.q, r: rift.r, dist };
    }
  }

  if (!nearest) return null;

  const origin = oddRVisualCoords(q, r);
  const target = oddRVisualCoords(nearest.q, nearest.r);
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;

  return {
    distance: nearest.dist,
    direction: compassFromDelta(dx, dy),
    intensity: nearest.dist <= 2 ? 'strong' : 'faint',
  };
}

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
  viewerSeed?: string,
): { q: number; r: number } | null {
  const activeRifts = rifts.filter((rf) => rf.status !== 'collapsed');
  const activeRiftKeys = new Set(activeRifts.map((rf) => coordKey(rf.q, rf.r)));

  const candidates = tiles.filter(
    (tile) => tile.owner === null && !tile.isStronghold && !activeRiftKeys.has(coordKey(tile.q, tile.r)),
  );
  if (candidates.length === 0) return null;

  const strongholdTiles = tiles.filter((tile) => tile.isStronghold);
  const spacedAnchors = strongholdTiles.length > 0 ? strongholdTiles : tiles.filter((tile) => tile.owner !== null);
  const minDistCache = new Map<string, number>();
  const minDistToStronghold = (tile: TileState): number => {
    const key = coordKey(tile.q, tile.r);
    const cached = minDistCache.get(key);
    if (cached !== undefined) return cached;
    if (spacedAnchors.length === 0) {
      minDistCache.set(key, Infinity);
      return Infinity;
    }
    let best = Infinity;
    for (const anchor of spacedAnchors) {
      const d = hexDistance(tile.q, tile.r, anchor.q, anchor.r);
      if (d < best) best = d;
    }
    minDistCache.set(key, best);
    return best;
  };

  const isSafeFromRifts = (tile: TileState): boolean => {
    for (const rift of activeRifts) {
      if (hexDistance(tile.q, tile.r, rift.q, rift.r) <= 1) return false;
    }
    return true;
  };

  const isHardBorder = (tile: TileState): boolean =>
    tile.q === 0 || tile.q === gridSize - 1 || tile.r === 0 || tile.r === gridSize - 1;

  const half = (gridSize - 1) / 2;
  const centerX = half + 0.25;
  const centerY = half * SQRT3_OVER_2;
  const distFromCenter = (tile: TileState): number => {
    const pos = oddRVisualCoords(tile.q, tile.r);
    return Math.hypot(pos.x - centerX, pos.y - centerY);
  };

  const outerMin = gridSize * 0.36;
  const outerMax = gridSize * 0.46;
  const idealDist = gridSize * 0.41;

  const isOuterRim = (tile: TileState): boolean => {
    if (isHardBorder(tile)) return false;
    const d = distFromCenter(tile);
    return d >= outerMin && d <= outerMax;
  };

  const isPreferredBiome = (tile: TileState): boolean =>
    tile.biome === 'meadow' || tile.biome === 'crags';

  const pickPool = (): TileState[] => {
    const thresholds = [4, 3, 2, 1];
    // Prefer tiles outside the d<=1 Rift danger ring first, then relax Rift buffer if needed.
    for (const requireRiftSafe of [true, false]) {
      const base = requireRiftSafe ? candidates.filter(isSafeFromRifts) : candidates;
      if (base.length === 0) continue;

      for (const minDist of thresholds) {
        const spaced = base.filter((t) => minDistToStronghold(t) >= minDist);
        if (spaced.length === 0) continue;

        const outer = spaced.filter(isOuterRim);
        if (outer.length > 0) {
          if (!viewerSeed) {
            const preferredOuter = outer.filter(isPreferredBiome);
            if (preferredOuter.length > 0) return preferredOuter;
          }
          return outer;
        }

        const interior = spaced.filter((t) => !isHardBorder(t));
        if (interior.length > 0) {
          if (!viewerSeed) {
            const preferredInterior = interior.filter(isPreferredBiome);
            if (preferredInterior.length > 0) return preferredInterior;
          }
          return interior;
        }

        return spaced;
      }

      const outerFallback = base.filter(isOuterRim);
      if (outerFallback.length > 0) return outerFallback;
      const interiorFallback = base.filter((t) => !isHardBorder(t));
      if (interiorFallback.length > 0) return interiorFallback;
      return base;
    }

    return candidates;
  };

  const pool = pickPool();

  if (viewerSeed && viewerSeed.length > 0) {
    const sorted = [...pool].sort((a, b) => {
      const ha = fnv1a32(`${viewerSeed}:${a.q},${a.r}`);
      const hb = fnv1a32(`${viewerSeed}:${b.q},${b.r}`);
      if (ha !== hb) return ha - hb;
      return a.r - b.r || a.q - b.q;
    });
    return { q: sorted[0].q, r: sorted[0].r };
  }

  const biomeRank = (biome: TileState['biome']): number => {
    if (biome === 'meadow') return 0;
    if (biome === 'crags') return 1;
    if (biome === 'marsh') return 2;
    if (biome === 'peaks') return 3;
    return 4;
  };

  const sorted = [...pool].sort((a, b) => {
    const da = Math.abs(distFromCenter(a) - idealDist);
    const db = Math.abs(distFromCenter(b) - idealDist);
    if (Math.abs(da - db) > 1e-6) return da - db;
    const ba = biomeRank(a.biome);
    const bb = biomeRank(b.biome);
    if (ba !== bb) return ba - bb;
    return a.r - b.r || a.q - b.q;
  });

  return { q: sorted[0].q, r: sorted[0].r };
}
