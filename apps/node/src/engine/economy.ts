import {
  MAX_SCAN_ENERGY,
  SCAN_ENERGY_REGEN_MS,
  SPACE_ZONE_META,
  getSpaceZone,
  hexNeighbors,
  type CataclysmEvent,
  type LordProfile,
  type RelicNFT,
  type StakedTreaty,
  type TileState,
} from '@hex-and-dagger/game-core';

export interface LordEconomySummary {
  ownedTileCount: number;
  totalReserveUnits: number;
  grossYieldPerMin: number;
  upkeepPerMin: number;
  netIncomePerMin: number;
}

export interface UpkeepBreakdown {
  extraTiles: number;
  tileUpkeep: number;
  armyUpkeep: number;
  upkeepPerMin: number;
}

export interface ScanEnergyState {
  scanEnergy: number;
  maxScanEnergy: number;
  scanEnergyUpdatedAt: number;
  regenMs: number;
}

export function getScanEnergyRegenMs(maxWatchtowerLv: number): number {
  return Math.max(2000, SCAN_ENERGY_REGEN_MS - maxWatchtowerLv * 800);
}

export function computeEffectiveScanEnergy(
  lord: LordProfile,
  maxWatchtowerLv: number,
  now = Date.now(),
): ScanEnergyState {
  const maxScanEnergy = lord.maxScanEnergy ?? MAX_SCAN_ENERGY;
  const regenMs = getScanEnergyRegenMs(maxWatchtowerLv);
  const baseEnergy = typeof lord.scanEnergy === 'number' ? lord.scanEnergy : maxScanEnergy;
  const baseUpdatedAt =
    typeof lord.scanEnergyUpdatedAt === 'number' ? lord.scanEnergyUpdatedAt : now;

  if (baseEnergy >= maxScanEnergy) {
    return {
      scanEnergy: maxScanEnergy,
      maxScanEnergy,
      scanEnergyUpdatedAt: now,
      regenMs,
    };
  }

  const elapsed = Math.max(0, now - baseUpdatedAt);
  const gained = Math.floor(elapsed / regenMs);
  if (gained <= 0) {
    return {
      scanEnergy: baseEnergy,
      maxScanEnergy,
      scanEnergyUpdatedAt: baseUpdatedAt,
      regenMs,
    };
  }

  const nextEnergy = Math.min(maxScanEnergy, baseEnergy + gained);
  const nextUpdatedAt = nextEnergy >= maxScanEnergy ? now : baseUpdatedAt + gained * regenMs;
  return {
    scanEnergy: nextEnergy,
    maxScanEnergy,
    scanEnergyUpdatedAt: nextUpdatedAt,
    regenMs,
  };
}

export function countDomainLinks(
  tile: TileState,
  tiles: readonly TileState[],
  gridSize: number,
): number {
  if (!tile.owner) return 0;
  return hexNeighbors(tile.q, tile.r, gridSize).filter((n) => {
    const neighbor = tiles[n.r * gridSize + n.q];
    return Boolean(neighbor && neighbor.owner === tile.owner);
  }).length;
}

export function getTileEquippedRelic(
  tile: TileState | null | undefined,
  relics: readonly RelicNFT[],
  relicById?: ReadonlyMap<number, RelicNFT>,
): RelicNFT | null {
  if (!tile || tile.equippedRelicId === null || !tile.owner) return null;
  const relic = relicById
    ? relicById.get(tile.equippedRelicId)
    : relics.find((r) => r.tokenId === tile.equippedRelicId);
  if (!relic || relic.owner !== tile.owner) return null;
  return relic;
}

export function getLordRelicBonusBps(
  address: string,
  mode: 'attack' | 'defense' | 'rift_attack',
  relics: readonly RelicNFT[],
  tile?: TileState | null,
): number {
  let bps = 0;
  const counted = new Set<number>();

  // Equipped relic on the active launch/defend tile ALWAYS applies its full powerBonusBps.
  const equipped = tile && tile.owner === address ? getTileEquippedRelic(tile, relics) : null;
  if (equipped) {
    bps += equipped.powerBonusBps;
    counted.add(equipped.tokenId);
  }

  for (const relic of relics) {
    if (relic.owner !== address || counted.has(relic.tokenId)) continue;
    if (mode === 'defense' && relic.kind === 'cloak_of_fog') {
      bps += relic.powerBonusBps;
    } else if (mode === 'attack' && relic.kind === 'rift_dagger') {
      bps += relic.powerBonusBps;
    } else if (mode === 'rift_attack') {
      if (relic.kind === 'rift_dagger' || relic.kind === 'siege_horn') {
        bps += relic.powerBonusBps;
      }
    }
  }
  return Math.min(3500, bps);
}

export function hasCrownOfShards(
  address: string,
  relics: readonly RelicNFT[],
  tile?: TileState | null,
  ownsCrown?: boolean,
  relicById?: ReadonlyMap<number, RelicNFT>,
): boolean {
  if (ownsCrown) return true;
  if (getTileEquippedRelic(tile, relics, relicById)?.kind === 'crown_of_shards') return true;
  return relics.some((r) => r.owner === address && r.kind === 'crown_of_shards');
}

export function buildTreatyPartnersIndex(
  treaties: readonly StakedTreaty[],
): Map<string, Set<string>> {
  const treatyPartnersByLord = new Map<string, Set<string>>();
  for (const treaty of treaties) {
    if (treaty.status !== 'active') continue;
    let setA = treatyPartnersByLord.get(treaty.lordA);
    if (!setA) {
      setA = new Set<string>();
      treatyPartnersByLord.set(treaty.lordA, setA);
    }
    setA.add(treaty.lordB);
    let setB = treatyPartnersByLord.get(treaty.lordB);
    if (!setB) {
      setB = new Set<string>();
      treatyPartnersByLord.set(treaty.lordB, setB);
    }
    setB.add(treaty.lordA);
  }
  return treatyPartnersByLord;
}

export function getActiveTreatyPartnerBonus(
  lordAddress: string,
  treaties: readonly StakedTreaty[],
): number {
  const partners = new Set<string>();
  for (const treaty of treaties) {
    if (treaty.status !== 'active') continue;
    if (treaty.lordA === lordAddress) partners.add(treaty.lordB);
    else if (treaty.lordB === lordAddress) partners.add(treaty.lordA);
  }
  return Math.min(0.2, partners.size * 0.1);
}

export function computeUpkeepBracket(
  ownedTileCount: number,
  totalReserveUnits: number,
): UpkeepBreakdown {
  const extraTiles = Math.max(0, ownedTileCount - 4);
  const tileUpkeep = ownedTileCount * 2 + extraTiles * extraTiles * 4;
  const armyUpkeep = Math.round(totalReserveUnits * 0.4);
  return {
    extraTiles,
    tileUpkeep,
    armyUpkeep,
    upkeepPerMin: tileUpkeep + armyUpkeep,
  };
}

export function computeTileEssencePerMin(params: {
  tile: TileState;
  hasCrown: boolean;
  domainLinks?: number;
  gridSize?: number;
}): number {
  const { tile, hasCrown, domainLinks = 0, gridSize = 16 } = params;
  let epm = 1.0;
  if (tile.structures.keep >= 3) epm += 8.0;
  else if (tile.structures.keep >= 2) epm += 5.0;
  if (tile.structures.vault >= 3) epm += 8.0;
  else if (tile.structures.vault >= 2) epm += 5.0;
  if (domainLinks >= 3) epm += 1.5;
  const zone = getSpaceZone(tile.q, tile.r, gridSize);
  if (zone === 'core') epm += SPACE_ZONE_META.core.essencePerMin;
  if (tile.biome === 'marsh') epm *= 1.25;
  if (hasCrown) epm *= 1.2;
  return epm;
}

export function computeTileGrossYieldPerMin(params: {
  tile: TileState;
  yieldMultiplier: number;
  activeCataclysm: CataclysmEvent | null;
  domainLinks: number;
  treatyBonus: number;
  hasCrown: boolean;
  gridSize?: number;
}): number {
  const {
    tile,
    yieldMultiplier,
    activeCataclysm,
    domainLinks,
    treatyBonus,
    hasCrown,
    gridSize = 16,
  } = params;
  const effectiveDomainLinks = Math.min(3, domainLinks);
  const zone = getSpaceZone(tile.q, tile.r, gridSize);
  const zoneGoldMult = 1 + SPACE_ZONE_META[zone].goldBonusPct / 100;

  let goldPerMin =
    (24 + tile.structures.vault * 12 + (tile.isStronghold ? 10 : 0)) * yieldMultiplier;
  if (zoneGoldMult !== 1) goldPerMin *= zoneGoldMult;
  if (tile.biome === 'meadow') goldPerMin *= 1.25;
  if (activeCataclysm?.kind === 'gilded_tide') goldPerMin *= 1.4;
  if (effectiveDomainLinks > 0) goldPerMin *= 1 + effectiveDomainLinks * 0.1;
  if (treatyBonus > 0) goldPerMin *= 1 + treatyBonus;
  if (hasCrown) goldPerMin *= 1.2;
  return goldPerMin;
}

export function computeLordEconomy(params: {
  address: string;
  tiles: readonly TileState[];
  gridSize: number;
  yieldMultiplier: number;
  activeCataclysm: CataclysmEvent | null;
  relics: readonly RelicNFT[];
  treaties: readonly StakedTreaty[];
}): LordEconomySummary {
  const { address, tiles, gridSize, yieldMultiplier, activeCataclysm, relics, treaties } = params;
  const treatyBonus = getActiveTreatyPartnerBonus(address, treaties);
  let ownedTileCount = 0;
  let totalReserveUnits = 0;
  let grossYieldPerMin = 0;

  for (const tile of tiles) {
    if (tile.owner !== address) continue;
    ownedTileCount += 1;
    totalReserveUnits += tile.reserveUnits;
    grossYieldPerMin += computeTileGrossYieldPerMin({
      tile,
      yieldMultiplier,
      activeCataclysm,
      domainLinks: countDomainLinks(tile, tiles, gridSize),
      treatyBonus,
      hasCrown: hasCrownOfShards(address, relics, tile),
      gridSize,
    });
  }

  const { upkeepPerMin } = computeUpkeepBracket(ownedTileCount, totalReserveUnits);
  const roundedGross = Math.round(grossYieldPerMin);
  return {
    ownedTileCount,
    totalReserveUnits,
    grossYieldPerMin: roundedGross,
    upkeepPerMin,
    netIncomePerMin: roundedGross - upkeepPerMin,
  };
}

export function computeEnrichedLords(params: {
  lords: Record<string, LordProfile>;
  tiles: readonly TileState[];
  gridSize: number;
  yieldMultiplier: number;
  activeCataclysm: CataclysmEvent | null;
  relics: readonly RelicNFT[];
  treaties: readonly StakedTreaty[];
  now?: number;
}): Record<string, LordProfile> {
  const { lords, tiles, gridSize, yieldMultiplier, activeCataclysm, relics, treaties } = params;
  const now = params.now ?? Date.now();

  // Pre-index tiles, treaties, relics, and max watchtower level in O(T + R + Tr) instead of O(L * T)
  const ownedTilesByLord = new Map<string, TileState[]>();
  const maxWatchtowerByLord = new Map<string, number>();
  for (const tile of tiles) {
    if (!tile.owner) continue;
    let list = ownedTilesByLord.get(tile.owner);
    if (!list) {
      list = [];
      ownedTilesByLord.set(tile.owner, list);
    }
    list.push(tile);
    const prevWt = maxWatchtowerByLord.get(tile.owner) ?? 0;
    if (tile.structures.watchtower > prevWt) {
      maxWatchtowerByLord.set(tile.owner, tile.structures.watchtower);
    }
  }

  const treatyPartnersByLord = buildTreatyPartnersIndex(treaties);
  const crownOwners = new Set<string>();
  const relicById = new Map<number, RelicNFT>();
  for (const relic of relics) {
    relicById.set(relic.tokenId, relic);
    if (relic.kind === 'crown_of_shards') {
      crownOwners.add(relic.owner);
    }
  }

  const enrichedLords: Record<string, LordProfile> = {};
  for (const [address, lord] of Object.entries(lords)) {
    const ownedTiles = ownedTilesByLord.get(address) ?? [];
    const ownedTileCount = ownedTiles.length;
    const treatyBonus = Math.min(0.2, (treatyPartnersByLord.get(address)?.size ?? 0) * 0.1);
    const ownsCrown = crownOwners.has(address);
    let totalReserveUnits = 0;
    let grossYieldPerMin = 0;

    for (const tile of ownedTiles) {
      totalReserveUnits += tile.reserveUnits;
      const hasCrown = hasCrownOfShards(address, relics, tile, ownsCrown, relicById);
      grossYieldPerMin += computeTileGrossYieldPerMin({
        tile,
        yieldMultiplier,
        activeCataclysm,
        domainLinks: countDomainLinks(tile, tiles, gridSize),
        treatyBonus,
        hasCrown,
        gridSize,
      });
    }

    const { upkeepPerMin } = computeUpkeepBracket(ownedTileCount, totalReserveUnits);
    const roundedGross = Math.round(grossYieldPerMin);
    const netIncomePerMin = roundedGross - upkeepPerMin;
    const maxWt = maxWatchtowerByLord.get(address) ?? 0;
    const energyState = computeEffectiveScanEnergy(lord, maxWt, now);

    enrichedLords[address] = {
      ...lord,
      grossYieldPerMin: roundedGross,
      upkeepPerMin,
      netIncomePerMin,
      scanEnergy: energyState.scanEnergy,
      maxScanEnergy: energyState.maxScanEnergy,
      scanEnergyUpdatedAt: energyState.scanEnergyUpdatedAt,
    };
  }

  return enrichedLords;
}
