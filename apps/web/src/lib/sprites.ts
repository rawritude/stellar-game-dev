// Central registry of all 52 crisp transparent 16-bit pixel sprites in /public/sprites/
import type {
  Biome,
  CataclysmEvent,
  RelicNFT,
  RiftTier,
  Squad,
  StructureKind,
  TrapType,
  UnitKey,
} from '@hex-and-dagger/game-core';

export const EMBLEM_SPRITE = '/sprites/emblem.png';
export const LOOT_CHEST_SPRITE = '/sprites/loot-chest.png';

// Wave 3 tactical & map ornament sprites
export const FX_FOG_CLOUD = '/sprites/fx-fog-cloud.png';
export const FX_ZK_SHIELD = '/sprites/fx-zk-shield.png';
export const FX_SWORDS = '/sprites/fx-swords.png';
export const FX_COMPASS = '/sprites/fx-compass.png';
export const BADGE_OATHBREAKER = '/sprites/badge-oathbreaker.png';
export const BADGE_WARBAND = '/sprites/badge-warband.png';

export const UNIT_PORTRAITS: Record<UnitKey, string> = {
  vanguard: '/sprites/portrait-vanguard.png',
  ranger: '/sprites/portrait-ranger.png',
  arcanist: '/sprites/portrait-arcanist.png',
  raider: '/sprites/portrait-raider.png',
};

export const UNIT_SPRITES: Record<UnitKey, { idle: string; f0: string; f1: string }> = {
  vanguard: {
    idle: '/sprites/sprite-shellbasher.png',
    f0: '/sprites/sprite-shellbasher-f0.png',
    f1: '/sprites/sprite-shellbasher-f1.png',
  },
  ranger: {
    idle: '/sprites/sprite-peepbow.png',
    f0: '/sprites/sprite-peepbow-f0.png',
    f1: '/sprites/sprite-peepbow-f1.png',
  },
  arcanist: {
    idle: '/sprites/sprite-fizzlewiz.png',
    f0: '/sprites/sprite-fizzlewiz-f0.png',
    f1: '/sprites/sprite-fizzlewiz-f1.png',
  },
  raider: {
    idle: '/sprites/sprite-stabnib.png',
    f0: '/sprites/sprite-stabnib-f0.png',
    f1: '/sprites/sprite-stabnib-f1.png',
  },
};

export const KEEP_SPRITES: Record<1 | 2 | 3, string> = {
  1: '/sprites/keep-lv1.png',
  2: '/sprites/keep-lv2.png',
  3: '/sprites/keep-lv3.png',
};

export const STRUCTURE_ICONS: Record<Exclude<StructureKind, 'keep'>, string> = {
  barracks: '/sprites/struct-barracks.png',
  watchtower: '/sprites/struct-watchtower.png',
  vault: '/sprites/struct-vault.png',
};

export type MobKind = 'slime' | 'mimic' | 'golem';

export const MOB_SPRITES: Record<MobKind, string> = {
  slime: '/sprites/mob-slime.png',
  mimic: '/sprites/mob-mimic.png',
  golem: '/sprites/mob-golem.png',
};

export const MOB_LABELS: Record<MobKind, string> = {
  slime: 'Jelly Slime',
  mimic: 'Giggle Mimic',
  golem: 'Pebble Golem',
};

export const CATACLYSM_ICONS: Record<CataclysmEvent['kind'], string> = {
  blood_moon: '/sprites/cata-bloodmoon.png',
  eclipse_veil: '/sprites/cata-eclipse.png',
  gilded_tide: '/sprites/cata-gilded.png',
  rift_tempest: '/sprites/cata-tempest.png',
};

export const RIFT_SPRITES: Record<RiftTier, string> = {
  1: '/sprites/rift-t1.png',
  2: '/sprites/rift-t2.png',
  3: '/sprites/rift-t3.png',
};

export const BIOME_PROPS: Record<Biome, string> = {
  meadow: '/sprites/prop-meadow.png',
  crags: '/sprites/prop-crags.png',
  peaks: '/sprites/prop-peaks.png',
  marsh: '/sprites/prop-marsh.png',
  ashlands: '/sprites/prop-ashlands.png',
};

export const TRAP_ICONS: Partial<Record<TrapType, string>> = {
  1: '/sprites/trap-spikes.png',
  2: '/sprites/trap-snare.png',
  3: '/sprites/trap-decoy.png',
};

export const RELIC_ICONS: Record<RelicNFT['kind'], string> = {
  cloak_of_fog: '/sprites/relic-cloak.png',
  rift_dagger: '/sprites/relic-dagger.png',
  crown_of_shards: '/sprites/relic-crown.png',
  siege_horn: '/sprites/relic-horn.png',
};

/** Resolve Keep sprite for any keep level (clamped 1..3). */
export function getKeepSprite(level: number): string {
  if (level >= 3) return KEEP_SPRITES[3];
  if (level === 2) return KEEP_SPRITES[2];
  return KEEP_SPRITES[1];
}

/** Resolve Structure sprite for any StructureKind and level. */
export function getStructureSprite(kind: StructureKind, level: number): string {
  if (kind === 'keep') return getKeepSprite(Math.max(1, level));
  return STRUCTURE_ICONS[kind];
}

/** Deterministic neutral borderland guardian mob by tile coordinate. */
export function getNeutralMobKind(q: number, r: number): MobKind {
  const order: MobKind[] = ['slime', 'mimic', 'golem'];
  const idx = ((q * 13 + r * 29) & 0x7fffffff) % order.length;
  return order[idx];
}

/** Deterministic neutral borderland guardian mob sprite URL by tile coordinate. */
export function getNeutralMobSprite(q: number, r: number): string {
  return MOB_SPRITES[getNeutralMobKind(q, r)];
}

/** Rift guardian mob kind mapped by Rift tier (T1 Slime, T2 Mimic, T3 Golem). */
export function getRiftMobKind(tier: number): MobKind {
  if (tier >= 3) return 'golem';
  if (tier === 2) return 'mimic';
  return 'slime';
}

/** Resolve Rift sprite for any tier (clamped 1..3). */
export function getRiftSprite(tier: number): string {
  if (tier >= 3) return RIFT_SPRITES[3];
  if (tier === 2) return RIFT_SPRITES[2];
  return RIFT_SPRITES[1];
}

/** Pick the dominant UnitKey inside a squad, or a fallback UnitKey if empty. */
export function getDominantUnit(squad: Squad | null | undefined, fallback: UnitKey = 'vanguard'): UnitKey {
  if (!squad) return fallback;
  const order: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];
  let best: UnitKey = fallback;
  let bestCount = -1;
  for (const key of order) {
    if (squad[key] > bestCount) {
      bestCount = squad[key];
      best = key;
    }
  }
  return bestCount > 0 ? best : fallback;
}

/** Deterministic UnitKey from a string seed (used for concealed rival squads). */
export function hashToUnitKey(seed: string): UnitKey {
  const keys: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return keys[h % keys.length];
}

/** Complete ordered list of all 52 sprites for Canvas preloading & validation. */
export const ALL_SPRITE_URLS: string[] = [
  EMBLEM_SPRITE,
  LOOT_CHEST_SPRITE,
  FX_FOG_CLOUD,
  FX_ZK_SHIELD,
  FX_SWORDS,
  FX_COMPASS,
  BADGE_OATHBREAKER,
  BADGE_WARBAND,
  ...Object.values(UNIT_PORTRAITS),
  ...Object.values(UNIT_SPRITES).flatMap((u) => [u.idle, u.f0, u.f1]),
  ...Object.values(KEEP_SPRITES),
  ...Object.values(STRUCTURE_ICONS),
  ...Object.values(MOB_SPRITES),
  ...Object.values(CATACLYSM_ICONS),
  ...Object.values(RIFT_SPRITES),
  ...Object.values(BIOME_PROPS),
  TRAP_ICONS[1]!,
  TRAP_ICONS[2]!,
  TRAP_ICONS[3]!,
  ...Object.values(RELIC_ICONS),
];
