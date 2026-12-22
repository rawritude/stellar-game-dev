// Central registry of all 36 crisp transparent 16-bit pixel sprites in /public/sprites/
import type { Biome, RelicNFT, RiftTier, Squad, TrapType, UnitKey } from '@hex-and-dagger/game-core';

export const EMBLEM_SPRITE = '/sprites/emblem.png';
export const LOOT_CHEST_SPRITE = '/sprites/loot-chest.png';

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

/** Complete ordered list of all 36 sprites for Canvas preloading & validation. */
export const ALL_SPRITE_URLS: string[] = [
  EMBLEM_SPRITE,
  LOOT_CHEST_SPRITE,
  ...Object.values(UNIT_PORTRAITS),
  ...Object.values(UNIT_SPRITES).flatMap((u) => [u.idle, u.f0, u.f1]),
  ...Object.values(KEEP_SPRITES),
  ...Object.values(RIFT_SPRITES),
  ...Object.values(BIOME_PROPS),
  TRAP_ICONS[1]!,
  TRAP_ICONS[2]!,
  TRAP_ICONS[3]!,
  ...Object.values(RELIC_ICONS),
];
