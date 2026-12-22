// SEP-50 v0.2.0 compliant Non-Fungible Metadata JSON builders for HEX & DAGGER.
//
// Produces off-chain & on-chain (`data:application/json;base64,...`) metadata
// matching the Soroban `realm-assets` SEP-50 contract (`LandDeedMeta`, `RelicMeta`).

export const SEP50_VERSION = '0.2.0';
export const DEFAULT_IMAGE_BASE_URL = 'https://hexanddagger.game/assets/nft';
export const DEFAULT_EXTERNAL_BASE_URL = 'https://hexanddagger.game';

export type BiomeKey = 'meadow' | 'crags' | 'peaks' | 'marsh' | 'ashlands';
export type RelicKindKey = 'cloak_of_fog' | 'rift_dagger' | 'crown_of_shards' | 'siege_horn';

export interface Sep50Attribute {
  trait_type: string;
  value: string | number;
  display_type?: 'number' | 'boost_percentage' | 'boost_number' | 'date';
}

export interface Sep50Metadata {
  name: string;
  description: string;
  image: string;
  external_url: string;
  attributes: Sep50Attribute[];
}

export interface LandDeedMetadataInput {
  shardId: number;
  q: number;
  r: number;
  /** Biome name (`meadow`..`ashlands`) or on-chain numeric ID (`0..4`). */
  biome: BiomeKey | number;
  keepLevel: number;
  barracksLevel?: number;
  watchtowerLevel?: number;
  vaultLevel?: number;
  /** Optional explicit token ID (defaults to `RealmAssets::deed_token_id` formula). */
  tokenId?: number;
  /** Optional override for image URL. */
  image?: string;
  /** Base URL for default image assets. */
  imageBaseUrl?: string;
  /** Base URL for `external_url`. */
  externalBaseUrl?: string;
  /** Optional publicly proven ZK threat tier (0..3). */
  threatTier?: number;
}

export interface RelicMetadataInput {
  /** Relic kind key or on-chain numeric ID (`0..3`). */
  relicKind: RelicKindKey | number;
  /** Power bonus in basis points (e.g. `1500` = `+15%`). */
  powerBonusBps: number;
  /** Rift ID from which this relic was minted. */
  mintedFromRiftId: string;
  /** League of Entropy `drand` quicknet round that seeded this relic's Rift. */
  drandRound: number;
  /** Optional rarity tier (1..5 or label). */
  rarity?: number | string;
  /** Optional explicit SEP-50 token ID. */
  tokenId?: number;
  /** Optional custom display name. */
  name?: string;
  /** Optional custom description. */
  description?: string;
  /** Optional override for image URL. */
  image?: string;
  /** Base URL for default image assets. */
  imageBaseUrl?: string;
  /** Base URL for `external_url`. */
  externalBaseUrl?: string;
}

const BIOME_BY_INDEX: readonly BiomeKey[] = ['meadow', 'crags', 'peaks', 'marsh', 'ashlands'];

const BIOME_LABELS: Record<BiomeKey, { name: string; bonus: string }> = {
  meadow: { name: 'Emerald Meadow', bonus: '+25% Gold Yield' },
  crags: { name: 'Honey Crags', bonus: '+25% Recruit Speed' },
  peaks: { name: 'Cobalt Peaks', bonus: '+20% Keep Defense' },
  marsh: { name: 'Mint Marsh', bonus: '+25% Rift Essence' },
  ashlands: { name: 'Magenta Ashlands', bonus: '2x Rift Spawn Chance' },
};

const RELIC_BY_INDEX: readonly RelicKindKey[] = [
  'cloak_of_fog',
  'rift_dagger',
  'crown_of_shards',
  'siege_horn',
];

const RELIC_LABELS: Record<RelicKindKey, { name: string; desc: string; rarity: string }> = {
  cloak_of_fog: {
    name: 'Cloak of Goofy Fog',
    desc: 'A shimmering mist-cape that keeps rival scouts guessing and fortifies your Keep.',
    rarity: 'Rare',
  },
  rift_dagger: {
    name: 'Sparkly Rift Dagger',
    desc: 'Forged from cracked dimensional glass. Adds crisp ambush power to marching squads.',
    rarity: 'Epic',
  },
  crown_of_shards: {
    name: 'Crown of Shiny Shards',
    desc: 'A delightfully loud jewel-crown that boosts treasury tribute and Rift Essence harvest.',
    rarity: 'Legendary',
  },
  siege_horn: {
    name: 'Honk-o-Matic Siege Horn',
    desc: 'One mighty honk shakes dungeon walls and supercharges Rift assault squads.',
    rarity: 'Epic',
  },
};

function resolveBiome(biome: BiomeKey | number): BiomeKey {
  if (typeof biome === 'number') {
    const resolved = BIOME_BY_INDEX[biome];
    if (!resolved) {
      throw new Error(`Invalid numeric biome id: ${biome} (expected 0..${BIOME_BY_INDEX.length - 1})`);
    }
    return resolved;
  }
  if (!(biome in BIOME_LABELS)) {
    throw new Error(`Unknown biome key: "${biome}"`);
  }
  return biome;
}

function resolveRelicKind(kind: RelicKindKey | number): RelicKindKey {
  if (typeof kind === 'number') {
    const resolved = RELIC_BY_INDEX[kind];
    if (!resolved) {
      throw new Error(`Invalid numeric relic kind: ${kind} (expected 0..${RELIC_BY_INDEX.length - 1})`);
    }
    return resolved;
  }
  if (!(kind in RELIC_LABELS)) {
    throw new Error(`Unknown relic kind: "${kind}"`);
  }
  return kind;
}

function formatRarity(rarity: number | string | undefined, fallback: string): string | number {
  if (rarity === undefined) return fallback;
  if (typeof rarity === 'string') return rarity;
  switch (rarity) {
    case 1:
      return 'Common';
    case 2:
      return 'Uncommon';
    case 3:
      return 'Rare';
    case 4:
      return 'Epic';
    case 5:
      return 'Legendary';
    default:
      return rarity;
  }
}

/**
 * Computes the deterministic SEP-50 Land Deed token ID matching
 * `contracts/realm-assets/src/lib.rs::deed_token_id`:
 * `1 + realm_id * 10_000 + q * 100 + r`.
 */
export function computeLandDeedTokenId(shardId: number, q: number, r: number): number {
  return 1 + shardId * 10_000 + q * 100 + r;
}

/** Builds SEP-50 v0.2.0 compliant metadata JSON for a HEX & DAGGER Land Deed NFT. */
export function buildLandDeedMetadata(input: LandDeedMetadataInput): Sep50Metadata {
  const biomeKey = resolveBiome(input.biome);
  const biomeInfo = BIOME_LABELS[biomeKey];
  const barracksLevel = input.barracksLevel ?? 0;
  const watchtowerLevel = input.watchtowerLevel ?? 0;
  const vaultLevel = input.vaultLevel ?? 0;
  const tokenId = input.tokenId ?? computeLandDeedTokenId(input.shardId, input.q, input.r);
  const imageBaseUrl = (input.imageBaseUrl ?? DEFAULT_IMAGE_BASE_URL).replace(/\/+$/, '');
  const externalBaseUrl = (input.externalBaseUrl ?? DEFAULT_EXTERNAL_BASE_URL).replace(/\/+$/, '');

  const attributes: Sep50Attribute[] = [
    { trait_type: 'Asset Type', value: 'Land Deed' },
    { trait_type: 'Biome', value: biomeInfo.name },
    { trait_type: 'Biome Bonus', value: biomeInfo.bonus },
    { trait_type: 'Coordinates', value: `(${input.q}, ${input.r})` },
    { trait_type: 'Coordinate Q', value: input.q, display_type: 'number' },
    { trait_type: 'Coordinate R', value: input.r, display_type: 'number' },
    { trait_type: 'Shard ID', value: input.shardId, display_type: 'number' },
    { trait_type: 'Keep Level', value: input.keepLevel, display_type: 'number' },
    { trait_type: 'Barracks Level', value: barracksLevel, display_type: 'number' },
    { trait_type: 'Watchtower Level', value: watchtowerLevel, display_type: 'number' },
    { trait_type: 'Vault Level', value: vaultLevel, display_type: 'number' },
  ];

  if (input.threatTier !== undefined) {
    attributes.push({
      trait_type: 'ZK Threat Tier',
      value: input.threatTier,
      display_type: 'number',
    });
  }

  return {
    name: `Hex Deed #${tokenId} — ${biomeInfo.name} (${input.q}, ${input.r})`,
    description: `Ownable territory deed in HEX & DAGGER Shard ${input.shardId} at hex (${input.q}, ${input.r}). Biome: ${biomeInfo.name} (${biomeInfo.bonus}). Garrison composition stays shielded by BN254 Groth16 ZK proofs.`,
    image: input.image ?? `${imageBaseUrl}/deed-${biomeKey}-lv${Math.max(1, Math.min(3, input.keepLevel))}.png`,
    external_url: `${externalBaseUrl}/shard/${input.shardId}/hex/${input.q}/${input.r}`,
    attributes,
  };
}

/** Builds SEP-50 v0.2.0 compliant metadata JSON for a HEX & DAGGER Dungeon Relic NFT. */
export function buildRelicMetadata(input: RelicMetadataInput): Sep50Metadata {
  const kindKey = resolveRelicKind(input.relicKind);
  const info = RELIC_LABELS[kindKey];
  const bonusPct = Number((input.powerBonusBps / 100).toFixed(2));
  const imageBaseUrl = (input.imageBaseUrl ?? DEFAULT_IMAGE_BASE_URL).replace(/\/+$/, '');
  const externalBaseUrl = (input.externalBaseUrl ?? DEFAULT_EXTERNAL_BASE_URL).replace(/\/+$/, '');
  const label = input.name ?? (input.tokenId !== undefined ? `${info.name} #${input.tokenId}` : info.name);

  const attributes: Sep50Attribute[] = [
    { trait_type: 'Asset Type', value: 'Dungeon Relic' },
    { trait_type: 'Relic Kind', value: kindKey },
    { trait_type: 'Rarity', value: formatRarity(input.rarity, info.rarity) },
    { trait_type: 'Power Bonus', value: bonusPct, display_type: 'boost_percentage' },
    { trait_type: 'Power Bonus (BPS)', value: input.powerBonusBps, display_type: 'number' },
    { trait_type: 'Minted Rift ID', value: input.mintedFromRiftId },
    { trait_type: 'drand Round', value: input.drandRound, display_type: 'number' },
  ];

  const externalPath =
    input.tokenId !== undefined
      ? `${externalBaseUrl}/relics/${input.tokenId}`
      : `${externalBaseUrl}/rifts/${encodeURIComponent(input.mintedFromRiftId)}`;

  return {
    name: label,
    description:
      input.description ??
      `${info.desc} Forged from Rift "${input.mintedFromRiftId}", seeded by League of Entropy drand quicknet round #${input.drandRound}.`,
    image: input.image ?? `${imageBaseUrl}/relic-${kindKey}.png`,
    external_url: externalPath,
    attributes,
  };
}

/** Encodes UTF-8 JSON text as base64 safely in both Node.js and browsers. */
function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUtf8(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Converts SEP-50 metadata JSON into a fully on-chain `token_uri` data URI:
 * `data:application/json;base64,<base64-utf8-json>`.
 */
export function toDataUri(metadata: Sep50Metadata): string {
  const json = JSON.stringify(metadata);
  return `data:application/json;base64,${utf8ToBase64(json)}`;
}

/** Decodes a `data:application/json;base64,...` SEP-50 `token_uri` back into an object. */
export function fromDataUri(uri: string): Sep50Metadata {
  const prefix = 'data:application/json;base64,';
  if (!uri.startsWith(prefix)) {
    throw new Error(`Expected SEP-50 data URI starting with "${prefix}"`);
  }
  return JSON.parse(base64ToUtf8(uri.slice(prefix.length))) as Sep50Metadata;
}

export interface Sep50ValidationResult {
  valid: boolean;
  errors: string[];
}

/** Validates an object against the SEP-50 v0.2.0 Non-Fungible Metadata JSON schema. */
export function validateSep50Metadata(metadata: unknown): Sep50ValidationResult {
  const errors: string[] = [];
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
    return { valid: false, errors: ['Metadata must be a JSON object'] };
  }

  const m = metadata as Record<string, unknown>;
  for (const field of ['name', 'description', 'image', 'external_url'] as const) {
    if (typeof m[field] !== 'string' || (m[field] as string).trim().length === 0) {
      errors.push(`Field "${field}" must be a non-empty string`);
    }
  }

  if (typeof m.image === 'string' && !/^(https?:\/\/|ipfs:\/\/|data:image\/)/.test(m.image)) {
    errors.push('Field "image" must be an http(s), ipfs, or data:image URI');
  }
  if (typeof m.external_url === 'string' && !/^https?:\/\//.test(m.external_url)) {
    errors.push('Field "external_url" must be an http(s) URL');
  }

  if (!Array.isArray(m.attributes)) {
    errors.push('Field "attributes" must be an array');
  } else {
    m.attributes.forEach((attr, i) => {
      if (typeof attr !== 'object' || attr === null || Array.isArray(attr)) {
        errors.push(`attributes[${i}] must be an object`);
        return;
      }
      const a = attr as Record<string, unknown>;
      if (typeof a.trait_type !== 'string' || a.trait_type.trim().length === 0) {
        errors.push(`attributes[${i}].trait_type must be a non-empty string`);
      }
      if (typeof a.value !== 'string' && typeof a.value !== 'number') {
        errors.push(`attributes[${i}].value must be a string or number`);
      }
      if (
        a.display_type !== undefined &&
        !['number', 'boost_percentage', 'boost_number', 'date'].includes(String(a.display_type))
      ) {
        errors.push(`attributes[${i}].display_type is invalid: "${String(a.display_type)}"`);
      }
    });
  }

  return { valid: errors.length === 0, errors };
}
