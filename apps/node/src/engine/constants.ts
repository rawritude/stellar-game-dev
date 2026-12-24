import crypto from 'node:crypto';
import {
  CROWN_DEEDS_ESSENCE_TARGET,
  CROWN_DEEDS_TARGET,
  CROWN_ESSENCE_TARGET,
  DEFENDER_REVEAL_WINDOW_MS,
  RELIC_CATALOG,
  RIFT_ESSENCE_CAPS,
  RIFT_NAMES,
  SCOUT_COST,
  totalSquadUnits,
  type CataclysmEvent,
  type LordProfile,
  type RiftTier,
  type Squad,
  type StructureKind,
  type TileState,
  type TrapType,
  type UnitKey,
} from '@hex-and-dagger/game-core';

export { RELIC_CATALOG, RIFT_ESSENCE_CAPS, RIFT_NAMES };

export class ActionError extends Error {
  status: number;
  details?: Record<string, unknown>;

  constructor(message: string, status = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ActionError';
    this.status = status;
    this.details = details;
  }
}

export const LORD_COLORS = [
  '#f43f5e',
  '#38bdf8',
  '#facc15',
  '#a855f7',
  '#22c55e',
  '#fb923c',
  '#ec4899',
  '#14b8a6',
];

export interface CataclysmSpec {
  kind: CataclysmEvent['kind'];
  name: string;
  desc: string;
}

export const CATACLYSM_CATALOG: CataclysmSpec[] = [
  {
    kind: 'blood_moon',
    name: 'Blood Moon Frenzy',
    desc: 'Stabnib Raiders gain +20% combat power across the realm.',
  },
  {
    kind: 'eclipse_veil',
    name: 'Eclipse Veil',
    desc: 'Dark skies cloak Stealth Marches and empower hidden traps.',
  },
  {
    kind: 'gilded_tide',
    name: 'Gilded Tide',
    desc: 'Harvesting owned hexes yields +40% SEP-41 RealmGold.',
  },
  {
    kind: 'rift_tempest',
    name: 'Rift Tempest',
    desc: 'Claimed Rift Dungeons accrue +30% Rift Essence per pulse.',
  },
];

export const ZERO_SQUAD: Squad = { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };

export const DEFAULT_GRID_SIZE = 16;
export const DEFAULT_REALM_ID = 1;
export const DEFAULT_REALM_NAME = 'Shard I: Shattered Meadows';
export const DEFAULT_SPEED_MULTIPLIER = 2;
export const DEFAULT_STRONGHOLD_BOND_GOLD = 60;
export const DEFAULT_MAX_ACTIVE_RIFTS = 6;
export const DEFAULT_CROWN_TARGET_ESSENCE = CROWN_ESSENCE_TARGET;
export const CROWN_TILE_THRESHOLD = CROWN_DEEDS_TARGET;
export const CROWN_TILE_ESSENCE_THRESHOLD = CROWN_DEEDS_ESSENCE_TARGET;
export const STARTER_GOLD = 250;
export const SCOUT_FEE_GOLD = SCOUT_COST;
export const SCOUT_DEADLINE_MS = 25_000;
export const REVEAL_DEADLINE_MS = DEFENDER_REVEAL_WINDOW_MS;
export const RIFT_SURGE_INTERVAL_MS = 30_000;
export const RIFT_SPAWN_INTERVAL_MS = 45_000;
export const DEFAULT_RIFT_TELEGRAPH_MS = 15_000;
export const CATACLYSM_ROTATE_MS = 90_000;
export const MAX_RECENT_EVENTS = 120;
export const MAX_RECENT_PROOFS = 50;
export const MAX_PROOFS_WITH_BODY = 15;
export const MAX_RECENT_ONCHAIN_TXS = 50;
export const EXPLORE_COOLDOWN_MS = 450;
export const SHARD_SOFT_CAP = 24;
export const PRUNE_RESOLVED_AGE_MS = 5 * 60_000;
export const HEARTBEAT_BROADCAST_MS = 2_000;

/** Structure upgrade table */
export const STRUCTURE_KINDS: readonly StructureKind[] = [
  'keep',
  'barracks',
  'watchtower',
  'vault',
];
export const STRUCTURE_MAX_LEVEL = 3;
export const STRUCTURE_UPGRADE_COST_BY_LEVEL: Readonly<Record<number, number>> = {
  1: 35,
  2: 70,
  3: 105,
};

export function getStructureUpgradeCost(nextLevel: number): number {
  return STRUCTURE_UPGRADE_COST_BY_LEVEL[nextLevel] ?? 35 * nextLevel;
}

/** Rift Dungeon templates by tier */
export const RIFT_GUARDIANS_BY_TIER: Readonly<Record<RiftTier, Squad>> = {
  1: { vanguard: 2, ranger: 2, arcanist: 0, raider: 1 },
  2: { vanguard: 4, ranger: 3, arcanist: 2, raider: 2 },
  3: { vanguard: 6, ranger: 5, arcanist: 4, raider: 4 },
};

export const RIFT_DURATION_MS_BY_TIER: Readonly<Record<RiftTier, number>> = {
  1: 180_000,
  2: 210_000,
  3: 240_000,
};

export type HexTile = TileState;

export interface LadderEntry {
  address: string;
  callsign: string;
  isAgent: boolean;
  color: string;
  essence: number;
  gold: number;
  tiles: number;
  relics: number;
  victories: number;
  riftsClaimed: number;
  oathbreaker: boolean;
  crownWins: number;
  realmId: number;
  realmName: string;
  joinedAt: number;
}

export interface PaginatedLordsResult {
  lords: LordProfile[];
  total: number;
  limit: number;
  offset: number;
}

export type RiftTierBias = 'balanced' | 'high_stakes';

export interface WorldEngineOptions {
  realmId?: number;
  name?: string;
  gridSize?: number;
  speedMultiplier?: number;
  bondCost?: number;
  riftTierBias?: RiftTierBias;
  stakesLabel?: string;
  maxActiveRifts?: number;
  crownTargetEssence?: number;
  onStateChange?: (realmId: number) => void;
}

export function rollRiftTier(tierRoll: number, riftTierBias: RiftTierBias): RiftTier {
  if (riftTierBias === 'high_stakes') {
    return tierRoll < 20 ? 1 : tierRoll < 65 ? 2 : 3;
  }
  return tierRoll < 50 ? 1 : tierRoll < 85 ? 2 : 3;
}

/** Pure ID / SHA-256 seed / validation / squad normalization helpers */
export function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

export function realmSeedHex(
  baseHex: string,
  realmId: number,
  seasonNumber: number,
  suffix = '',
): string {
  const seasonPart = seasonNumber > 1 ? `:season:${seasonNumber}` : '';
  return crypto
    .createHash('sha256')
    .update(`${baseHex}:realm:${realmId}${seasonPart}${suffix}`)
    .digest('hex');
}

export function isValidCoord(q: unknown, r: unknown, gridSize: number): q is number {
  return (
    typeof q === 'number' &&
    typeof r === 'number' &&
    Number.isInteger(q) &&
    Number.isInteger(r) &&
    q >= 0 &&
    q < gridSize &&
    r >= 0 &&
    r < gridSize
  );
}

export function parseSquad(raw: unknown): Squad {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ActionError('Invalid squad object', 400);
  }
  const obj = raw as Record<string, unknown>;
  const fields: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];
  const squad: Squad = { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };
  for (const f of fields) {
    const rawVal = obj[f];
    if (rawVal === undefined) {
      squad[f] = 0;
      continue;
    }
    if (
      typeof rawVal !== 'number' ||
      !Number.isFinite(rawVal) ||
      !Number.isInteger(rawVal) ||
      rawVal < 0 ||
      rawVal > 500
    ) {
      throw new ActionError(
        `Invalid squad unit count for ${f}: must be an integer in [0, 500]`,
        400,
      );
    }
    squad[f] = rawVal;
  }
  return squad;
}

export function parseTrap(raw: unknown): TrapType {
  const n = Number(raw ?? 0);
  if (n !== 0 && n !== 1 && n !== 2 && n !== 3) {
    throw new ActionError('Invalid trap type: must be 0, 1, 2, or 3');
  }
  return n;
}

export function scaleSquadToReserve(squad: Squad, reserveUnits: number): Squad {
  const total = totalSquadUnits(squad);
  const target = Math.max(0, Math.floor(reserveUnits));
  if (total <= target) {
    return { ...squad };
  }
  if (target === 0) {
    return { ...ZERO_SQUAD };
  }
  const keys: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];
  const scaled: Squad = { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };
  let sumFloored = 0;
  for (const k of keys) {
    const floored = Math.floor((squad[k] * target) / total);
    scaled[k] = floored;
    sumFloored += floored;
  }
  let remainder = target - sumFloored;
  const order = [...keys].sort((a, b) => {
    if (squad[b] !== squad[a]) return squad[b] - squad[a];
    const remA = (squad[a] * target) / total - scaled[a];
    const remB = (squad[b] * target) / total - scaled[b];
    return remB - remA;
  });
  for (const k of order) {
    if (remainder <= 0) break;
    if (scaled[k] < squad[k]) {
      scaled[k] += 1;
      remainder -= 1;
    }
  }
  return scaled;
}
