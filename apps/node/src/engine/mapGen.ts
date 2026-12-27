import {
  RIFT_NAMES,
  deterministicByte,
  generateBiome,
  getSpaceZone,
  hexDistance,
  hexNeighbors,
  type Biome,
  type DrandPulse,
  type LordProfile,
  type RiftDungeon,
  type RiftTier,
  type Squad,
  type TileState,
} from '@hex-and-dagger/game-core';
import {
  DEFAULT_RIFT_TELEGRAPH_MS,
  RIFT_DURATION_MS_BY_TIER,
  RIFT_GUARDIANS_BY_TIER,
  RIFT_SURGE_INTERVAL_MS,
  makeId,
  realmSeedHex,
  rollRiftTier,
  type RiftTierBias,
} from './constants.js';

export function computeNeutralGuards(
  biome: Biome,
  dist: number,
  outerThresh: number,
  midThresh: number,
  b: number,
): Squad {
  const extra = b % 2;
  const alt = (b >> 2) % 2;

  if (dist >= outerThresh) {
    switch (biome) {
      case 'meadow': // Peepbow-heavy (weak to Stabnibs)
        return { vanguard: extra, ranger: 2 + alt, arcanist: 0, raider: 0 };
      case 'crags': // Shellbasher-heavy (weak to Peepbows)
        return { vanguard: 2 + alt, ranger: extra, arcanist: 0, raider: 0 };
      case 'peaks': // Fizzlewiz-heavy (weak to Stabnibs; peaks adds +20% def)
        return { vanguard: 0, ranger: extra, arcanist: 2, raider: 0 };
      case 'marsh': // Stabnib-heavy (weak to Shellbashers)
        return { vanguard: 0, ranger: extra, arcanist: 0, raider: 2 + (1 - extra) * alt };
      case 'ashlands': // Balanced Rift Horror mix
      default:
        return { vanguard: 1, ranger: extra, arcanist: alt, raider: 1 };
    }
  }

  if (dist >= midThresh) {
    switch (biome) {
      case 'meadow':
        return { vanguard: 1, ranger: 3 + extra, arcanist: 1, raider: alt };
      case 'crags':
        return { vanguard: 3 + extra, ranger: 1, arcanist: alt, raider: 1 };
      case 'peaks':
        return { vanguard: 1, ranger: alt, arcanist: 3, raider: extra };
      case 'marsh':
        return { vanguard: 1, ranger: 1, arcanist: 0, raider: 3 + extra };
      case 'ashlands':
      default:
        return {
          vanguard: 1 + extra,
          ranger: 1 + alt,
          arcanist: 1,
          raider: 1 + ((b >> 3) % 2),
        };
    }
  }

  switch (biome) {
    case 'meadow':
      return { vanguard: 2, ranger: 4 + extra, arcanist: 1 + alt, raider: 1 };
    case 'crags':
      return { vanguard: 4 + extra, ranger: 1 + alt, arcanist: 1, raider: 2 };
    case 'peaks':
      return { vanguard: 1, ranger: 1, arcanist: 4, raider: 1 + alt };
    case 'marsh':
      return { vanguard: 1 + extra, ranger: 1, arcanist: 1 + alt, raider: 4 };
    case 'ashlands':
    default:
      return { vanguard: 2, ranger: 2 + extra, arcanist: 2, raider: 2 + alt };
  }
}

export function generateRealmTiles(params: {
  seedHex: string;
  gridSize: number;
  now?: number;
}): TileState[] {
  const { seedHex, gridSize } = params;
  const now = params.now ?? Date.now();
  const center = Math.floor(gridSize / 2);
  const outerThresh = Math.max(3, Math.round(gridSize * 0.36));
  const midThresh = Math.max(2, Math.round(gridSize * 0.18));
  const tiles: TileState[] = [];

  for (let r = 0; r < gridSize; r++) {
    for (let q = 0; q < gridSize; q++) {
      const biome = generateBiome(seedHex, q, r, gridSize);
      const dist = hexDistance(q, r, center, center);
      const b = deterministicByte(seedHex, q * 13 + r * 29 + 5);
      const neutralGuards = computeNeutralGuards(biome, dist, outerThresh, midThresh, b);

      tiles.push({
        q,
        r,
        biome,
        owner: null,
        deedTokenId: null,
        isStronghold: false,
        structures: { keep: 0, barracks: 0, watchtower: 0, vault: 0 },
        neutralGuards,
        garrisonCommitment: null,
        threatTier: 0,
        reserveUnits: 0,
        lastHarvestAt: now,
        recruitQueue: [],
        equippedRelicId: null,
      });
    }
  }

  return tiles;
}

export function selectRiftSpawnTile(params: {
  tiles: readonly TileState[];
  neutralFree: readonly TileState[];
  lords: Record<string, LordProfile>;
  gridSize: number;
  tier: RiftTier;
  riftSeed: string;
  seedCounter: number;
}): TileState | null {
  const { tiles, neutralFree, lords, gridSize, tier, riftSeed, seedCounter } = params;
  if (neutralFree.length === 0) {
    return null;
  }

  const existingKeeps = tiles.filter((t) => t.owner !== null && t.isStronghold);
  const awayFromKeeps = (tile: TileState): boolean =>
    existingKeeps.every((keep) => hexDistance(tile.q, tile.r, keep.q, keep.r) > 1);
  const isInterior = (tile: TileState): boolean =>
    tile.q > 0 && tile.q < gridSize - 1 && tile.r > 0 && tile.r < gridSize - 1;

  const preferredCandidates = neutralFree.filter(
    (tile) => awayFromKeeps(tile) && (tier !== 1 || isInterior(tile)),
  );
  const keepSafeCandidates =
    preferredCandidates.length > 0 ? preferredCandidates : neutralFree.filter(awayFromKeeps);
  const spawnPool = keepSafeCandidates.length > 0 ? keepSafeCandidates : neutralFree;

  // Underdog Rift Proximity Bias: when 2+ Lords exist and a Crown Leader has > 0 Essence,
  // grant 1.8x spawn weight bonus to open neutral tiles within hex distance 2..4 of trailing Lords.
  const lordList = Object.values(lords);
  let maxEssence = 0;
  let leaderCount = 0;
  for (const l of lordList) {
    if (l.essence > maxEssence) {
      maxEssence = l.essence;
      leaderCount = 1;
    } else if (l.essence === maxEssence) {
      leaderCount += 1;
    }
  }
  const hasUnderdogBias = lordList.length >= 2 && maxEssence > 0 && leaderCount < lordList.length;
  const trailingLordTiles = hasUnderdogBias
    ? tiles.filter((t) => {
        if (!t.owner) return false;
        const ownerLord = lords[t.owner];
        return Boolean(ownerLord && ownerLord.essence < maxEssence);
      })
    : [];

  // Strongly prefer ashlands (4x weight), then borderland neutral hexes adjacent to owned tiles (2x weight)
  const weighted: Array<{ tile: TileState; weight: number }> = [];
  let totalWeight = 0;
  for (const tile of spawnPool) {
    let weight = 10;
    if (tile.biome === 'ashlands') {
      weight = 40;
    } else {
      const isBorderland = hexNeighbors(tile.q, tile.r, gridSize).some((n) => {
        const neighbor = tiles[n.r * gridSize + n.q];
        return Boolean(neighbor && neighbor.owner !== null);
      });
      if (isBorderland) {
        weight = 20;
      }
    }

    if (tier >= 2 && getSpaceZone(tile.q, tile.r, gridSize) === 'core') {
      weight = Math.round(weight * 1.4);
    }

    if (hasUnderdogBias && trailingLordTiles.length > 0) {
      const nearTrailingLord = trailingLordTiles.some((lt) => {
        const dist = hexDistance(tile.q, tile.r, lt.q, lt.r);
        return dist >= 2 && dist <= 4;
      });
      if (nearTrailingLord) {
        weight = Math.round(weight * 1.8);
      }
    }

    weighted.push({ tile, weight });
    totalWeight += weight;
  }

  const b1 = deterministicByte(riftSeed, 1);
  const b2 = deterministicByte(riftSeed, 2);
  let pick = (b1 * 257 + b2 + seedCounter * 17) % Math.max(1, totalWeight);
  let chosenTile = weighted[0].tile;
  for (const entry of weighted) {
    pick -= entry.weight;
    if (pick < 0) {
      chosenTile = entry.tile;
      break;
    }
  }
  return chosenTile;
}

export function createMechanicalRift(params: {
  tiles: readonly TileState[];
  rifts: readonly RiftDungeon[];
  lords: Record<string, LordProfile>;
  gridSize: number;
  realmId: number;
  seasonNumber: number;
  riftTierBias: RiftTierBias;
  seedCounter: number;
  pulse: DrandPulse;
  tierOverride?: RiftTier;
  immediateOpen?: boolean;
  telegraphMs?: number;
  timeScale?: number;
  now?: number;
}): RiftDungeon | null {
  const {
    tiles,
    rifts,
    lords,
    gridSize,
    realmId,
    seasonNumber,
    riftTierBias,
    seedCounter,
    pulse,
  } = params;
  const now = params.now ?? Date.now();
  const occupied = new Set(
    rifts.filter((rf) => rf.status !== 'collapsed').map((rf) => `${rf.q},${rf.r}`),
  );

  // STRICTLY unowned/neutral hexes without an active Rift (NEVER on Strongholds or owned tiles!)
  const neutralFree = tiles.filter(
    (tile) => tile.owner === null && !tile.isStronghold && !occupied.has(`${tile.q},${tile.r}`),
  );
  if (neutralFree.length === 0) {
    return null;
  }

  const riftSeed = realmSeedHex(pulse.randomness, realmId, seasonNumber, `:rift:${seedCounter}`);
  const tierRoll = deterministicByte(riftSeed, 3) % 100;
  const activeTier1Count = rifts.filter((rf) => rf.status !== 'collapsed' && rf.tier === 1).length;
  const minTier1Target = gridSize >= 24 ? 2 : 1;
  const tier: RiftTier =
    params.tierOverride ??
    (activeTier1Count < minTier1Target ? 1 : rollRiftTier(tierRoll, riftTierBias));

  const chosenTile = selectRiftSpawnTile({
    tiles,
    neutralFree,
    lords,
    gridSize,
    tier,
    riftSeed,
    seedCounter,
  });
  if (!chosenTile) {
    return null;
  }

  const names = RIFT_NAMES[tier];
  const name = names[deterministicByte(riftSeed, 4) % names.length];
  const guardians: Squad = { ...RIFT_GUARDIANS_BY_TIER[tier] };
  const immediateOpen = Boolean(params.immediateOpen);
  const telegraphMs = immediateOpen ? 0 : (params.telegraphMs ?? DEFAULT_RIFT_TELEGRAPH_MS);
  const timeScale = params.timeScale ?? 1;
  const durationMs = RIFT_DURATION_MS_BY_TIER[tier] * timeScale;

  return {
    id: makeId('rift'),
    q: chosenTile.q,
    r: chosenTile.r,
    tier,
    name,
    drandRound: pulse.round,
    drandRandomness: pulse.randomness,
    spawnedAt: now,
    opensAt: now + telegraphMs,
    collapsesAt: now + telegraphMs + durationMs,
    nextSurgeAt: now + telegraphMs + RIFT_SURGE_INTERVAL_MS * timeScale,
    surgeCount: 0,
    guardians,
    claimer: null,
    claimerCommitment: null,
    claimerThreatTier: 0,
    accumulatedEssence: 0,
    status: immediateOpen ? 'open' : 'telegraph',
    delveChoice: null,
    delveOutcome: null,
    relicBonusBps: 0,
  };
}
