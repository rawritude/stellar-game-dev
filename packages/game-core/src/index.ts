// HEX & DAGGER — Canonical Shared Types, Hex Math, Monster Stats & Mechanical Rules
// Shared across Live World Node, Open Agent SDK, and Interactive Web Atlas

import type { TileVisibility } from './fog.js';

export type Biome =
  | 'meadow'     // Verdant Meadow: +25% Gold yield
  | 'crags'      // Honey Crags: +25% Recruitment speed
  | 'peaks'      // Cobalt Peaks: +25% Defense bonus
  | 'marsh'      // Mint Marsh: +25% Essence yield & stealth cover
  | 'ashlands';  // Magenta Ashlands: Higher Rift spawn weight

export type UnitKey = 'vanguard' | 'ranger' | 'arcanist' | 'raider';

export interface UnitSpec {
  key: UnitKey;
  name: string;
  title: string;
  tagline: string;
  cost: number;
  trainSeconds: number;
  power: number;
  speed: number; // hexes per minute baseline (scaled by realm speed)
  counters: UnitKey;
  weakTo: UnitKey;
  color: string;
  accent: string;
  avatar: string;
}

export const UNIT_SPECS: Record<UnitKey, UnitSpec> = {
  vanguard: {
    key: 'vanguard',
    name: 'Shellbasher',
    title: 'Armored Tank',
    tagline: 'Grumpy tortoise-goblin with an absurdly huge shield. Crushes Stabnibs & tanks traps.',
    cost: 12,
    trainSeconds: 8,
    power: 14,
    speed: 1.0,
    counters: 'raider',
    weakTo: 'ranger',
    color: '#2dd4bf',
    accent: '#0f766e',
    avatar: '/assets/unit-vanguard.jpg',
  },
  ranger: {
    key: 'ranger',
    name: 'Peepbow',
    title: 'Sneaky Archer',
    tagline: 'Wide-eyed leafy owl-gremlin lobbing glowing berry arrows. Melts Shellbashers & boosts recon.',
    cost: 14,
    trainSeconds: 9,
    power: 13,
    speed: 1.15,
    counters: 'vanguard',
    weakTo: 'raider',
    color: '#84cc16',
    accent: '#3f6212',
    avatar: '/assets/unit-ranger.jpg',
  },
  arcanist: {
    key: 'arcanist',
    name: 'Fizzlewiz',
    title: 'Chaos Siege Mage',
    tagline: 'Bubblegum puff-imp in an oversized hat. Blasts enemy Keeps & disarms traps.',
    cost: 18,
    trainSeconds: 12,
    power: 16,
    speed: 0.9,
    counters: 'vanguard',
    weakTo: 'raider',
    color: '#c084fc',
    accent: '#7e22ce',
    avatar: '/assets/unit-arcanist.jpg',
  },
  raider: {
    key: 'raider',
    name: 'Stabnib',
    title: 'Turbo Assassin',
    tagline: 'Cheeky fiery fox-goblin with twin sparkly daggers. Zooms fast & ambushes Peepbows/Fizzlewizzes.',
    cost: 15,
    trainSeconds: 7,
    power: 15,
    speed: 1.6,
    counters: 'ranger',
    weakTo: 'vanguard',
    color: '#fb923c',
    accent: '#c2410c',
    avatar: '/assets/unit-raider.jpg',
  },
};

export type TrapType = 0 | 1 | 2 | 3; // 0=None, 1=SpikePits, 2=ArcaneSnare, 3=DecoyBanner

export const TRAP_SPECS: Record<TrapType, { id: TrapType; name: string; cost: number; desc: string }> = {
  0: { id: 0, name: 'No Trap', cost: 0, desc: 'No hidden trap armed.' },
  1: { id: 1, name: 'Spiky Pit', cost: 25, desc: 'Shreds Stabnib raiders (-35% Raider power on impact).' },
  2: { id: 2, name: 'Fizzle Snare', cost: 30, desc: 'Zaps Fizzlewiz mages (-35% Arcanist power on impact).' },
  3: { id: 3, name: 'Goofy Decoy Banner', cost: 20, desc: 'Spoofs your ZK Threat Tier by +1 to bluff rivals!' },
};

export interface Squad {
  vanguard: number;
  ranger: number;
  arcanist: number;
  raider: number;
}

export type StructureKind = 'keep' | 'barracks' | 'watchtower' | 'vault';

export interface Structures {
  keep: number;       // Lv 1-3: +20% defense per level
  barracks: number;   // Lv 0-3: faster recruit queue & bigger cap
  watchtower: number; // Lv 0-3: detects stealth marches & extends scout reach
  vault: number;      // Lv 0-3: boosts gold yield & supply cap
}

export interface RecruitOrder {
  id: string;
  unit: UnitKey;
  count: number;
  startedAt: number;
  completesAt: number;
}

export interface TileState {
  q: number;
  r: number;
  biome: Biome;
  owner: string | null;       // Stellar G... public key
  deedTokenId: number | null; // SEP-50 Land Deed NFT ID
  isStronghold: boolean;
  structures: Structures;
  neutralGuards: Squad;       // Mechanical borderland defenders when unowned
  garrisonCommitment: string | null; // Poseidon(6) hash on-chain
  threatTier: number;         // 0..3 (publicly proven via Groth16; decoy boosts +1)
  reserveUnits: number;       // Public max recruited supply cap on this tile
  lastHarvestAt: number;
  recruitQueue: RecruitOrder[];
  equippedRelicId: number | null;
  visibility?: TileVisibility;
  spawnShieldUntil?: number;
}

export type RiftTier = 1 | 2 | 3;

export const CROWN_ESSENCE_TARGET = 280;
export const CROWN_DEEDS_TARGET = 9;
export const CROWN_DEEDS_ESSENCE_TARGET = 160;
export const SCOUT_COST = 5;
export const SCOUT_DEFENDER_REWARD = 5;
export const DEFENDER_REVEAL_WINDOW_MS = 14_000;
export const BROADCAST_LOCATION_COST = 15;
export const BROADCAST_LOCATION_TTL_MS = 180_000;
export const BROADCAST_LOCATION_COOLDOWN_MS = 60_000;
export const RIFT_ESSENCE_CAPS: Record<RiftTier, number> = {
  1: 45,
  2: 85,
  3: 140,
};

export interface ExposedHex {
  q: number;
  r: number;
  exposedBy: string;
  exposedByCallsign: string;
  exposedAt: number;
  expiresAt: number;
}

export interface CartographerChart {
  version: 1;
  realmId: number;
  seasonNumber: number;
  gridSize: number;
  exportedBy: string;
  exportedByCallsign: string;
  exportedAt: number;
  coords: Array<[number, number]>;
  signature: string;
}

export interface RiftDungeon {
  id: string;
  q: number;
  r: number;
  tier: RiftTier;
  name: string;
  drandRound: number;
  drandRandomness: string;
  spawnedAt: number;
  opensAt: number;          // Telegraph window ends here (prevents 50ms bot sniping!)
  claimedAt?: number;       // Timestamp when current claimer captured this Rift
  collapsesAt: number;      // Final collapse loot burst + SEP-50 Relic mint
  nextSurgeAt: number;      // Periodic mechanical guardian counter-wave
  surgeCount: number;
  guardians: Squad;         // Mechanical monsters guarding unclaimed Rift
  claimer: string | null;   // Lord currently holding the claimed Rift
  claimerCommitment: string | null;
  claimerThreatTier: number;
  accumulatedEssence: number;
  status: 'telegraph' | 'open' | 'claimed' | 'collapsed';
  delveChoice?: 'smash_boss' | 'sneak_vault' | null;
  delveOutcome?: string | null;
  relicBonusBps?: number;
}

export interface StealthMarch {
  id: string;
  attacker: string;
  fromQ: number;
  fromR: number;
  marchCommitment: string;   // Poseidon(7) commitment
  squadSize: number;         // Publicly proven squad total
  launchedAt: number;
  etaAt: number;             // Earliest impact time
  revealDeadlineAt: number | null;
  status: 'marching' | 'awaiting_defender_reveal' | 'resolved' | 'expired';
  // Populated on attacker reveal at impact:
  revealedTargetQ?: number;
  revealedTargetR?: number;
  revealedSquad?: Squad;
  zkProofVerified: boolean;
  outcomeSummary?: string;
}

export type ScoutQueryType = 0 | 1 | 2 | 3 | 4; // 0..3 units, 4=trapArmed

export interface ScoutRequest {
  id: string;
  attacker: string;
  defender: string;
  q: number;
  r: number;
  queryType: ScoutQueryType;
  threshold: number;
  fee: number;
  createdAt: number;
  deadlineAt: number;
  status: 'pending' | 'answered' | 'timed_out';
  meetsThreshold?: boolean;
  zkProofVerified?: boolean;
}

export interface RelicNFT {
  tokenId: number; // SEP-50 NFT ID
  owner: string;
  kind: 'cloak_of_fog' | 'rift_dagger' | 'crown_of_shards' | 'siege_horn';
  name: string;
  bonusText: string;
  powerBonusBps: number;
  mintedFromRiftId: string;
  mintedAt: number;
  onChainTxHash?: string;
  onChainTokenId?: number;
}

export interface Warband {
  id: string;
  name: string;
  leader: string;
  members: string[];
  warChestGold: number;
  createdAt: number;
}

export interface StakedTreaty {
  id: string;
  lordA: string;
  lordB: string;
  bondEach: number;
  signedAt: number;
  expiresAt: number;
  status: 'pending' | 'active' | 'declined' | 'broken' | 'expired';
  breaker?: string;
}

export interface Bounty {
  id: string;
  poster: string;
  kind: 'break_rift' | 'conquer_tile' | 'scout_tile';
  targetQ: number;
  targetR: number;
  rewardGold: number;
  createdAt: number;
  status: 'open' | 'claimed' | 'cancelled';
  claimedBy?: string;
}

export interface CataclysmEvent {
  id: string;
  kind: 'blood_moon' | 'eclipse_veil' | 'gilded_tide' | 'rift_tempest';
  name: string;
  desc: string;
  drandRound: number;
  startedAt: number;
  endsAt: number;
}

export interface PinnedZkIntel {
  id: string;
  q: number;
  r: number;
  defender: string;
  scoutedBy: string;
  warbandId: string | null;
  queryType: ScoutQueryType;
  threshold: number;
  meetsThreshold: boolean;
  commitmentAtScout: string;
  verifiedAt: number;
}

export interface OnChainTxReceipt {
  id: string;
  txHash: string;
  network: 'testnet';
  action: string;
  address: string;
  contractId?: string;
  ledger: number;
  explorerUrl: string;
  timestamp: number;
}

export interface LordProfile {
  address: string;      // Stellar G... public key
  callsign: string;     // Display label chosen by wallet/agent
  isAgent: boolean;     // Self-declared tag for UI badge (all wallets equal on-chain)
  color: string;        // Territory highlight color
  gold: number;         // SEP-41 RealmGold balance
  essence: number;      // Rift Essence score/currency
  bondedGold: number;   // Staked SEP-41 entry & treaty bonds
  oathbreaker: boolean;
  warbandId: string | null;
  victories: number;
  riftsClaimed: number;
  joinedAt: number;
  upkeepPerMin?: number;
  grossYieldPerMin?: number;
  netIncomePerMin?: number;
  scanEnergy?: number;
  maxScanEnergy?: number;
  scanEnergyUpdatedAt?: number;
}

export interface DrandPulse {
  round: number;
  randomness: string; // 64-char hex
  signature: string;
  source: 'drand-quicknet' | 'local-bls-beacon';
  timestamp: number;
}

export interface ProofReceipt {
  id: string;
  circuit: 'garrison_commit' | 'scout_response' | 'stealth_march';
  prover: string;
  publicSignals: string[];
  verified: boolean;
  provingMs?: number;
  timestamp: number;
  proof?: Record<string, unknown>;
}

export interface GameEvent {
  id: number;
  realmId?: number;
  type: string;
  timestamp: number;
  summary: string;
  payload: Record<string, unknown>;
}

export interface DeployedContractsInfo {
  network: string;
  explorerBase: string;
  deployedAt: string;
  contracts: {
    realm_gold: string;
    realm_assets: string;
    rift_oracle: string;
    zk_veil: string;
    realm_core: string;
  };
  verifications?: {
    vkeysUploaded?: string[];
    drandRound?: number;
    drandTxHash?: string;
    groth16VerifiedOnChain?: boolean;
    groth16TxHash?: string;
  };
}

export interface CrownWinner {
  address: string;
  callsign: string;
  essence: number;
  tiles: number;
  relics: number;
  victories: number;
  crownedAt: number;
  drandRound: number;
  reason: string;
  warbandName?: string | null;
}

export interface RealmSnapshot {
  realmId: number;
  name: string;
  gridSize: number;
  speedMultiplier: number;
  stakesLabel?: string;
  bondCost?: number;
  maxActiveRifts?: number;
  crownTargetEssence?: number;
  crownWinner?: CrownWinner | null;
  seasonNumber?: number;
  fogMode?: boolean;
  sparseMode?: boolean;
  exploredCount?: number;
  hiddenRiftCount?: number;
  totalLordCount?: number;
  serverTime: number;
  latestDrand: DrandPulse;
  activeCataclysm: CataclysmEvent | null;
  tiles: TileState[];
  rifts: RiftDungeon[];
  marches: StealthMarch[];
  scouts: ScoutRequest[];
  lords: Record<string, LordProfile>;
  relics: RelicNFT[];
  warbands: Warband[];
  treaties: StakedTreaty[];
  bounties: Bounty[];
  recentEvents: GameEvent[];
  recentProofs: ProofReceipt[];
  pinnedIntel?: PinnedZkIntel[];
  beacons?: TacticalBeacon[];
  exposedHexes?: ExposedHex[];
  recentOnChainTxs?: OnChainTxReceipt[];
  deployedContracts?: DeployedContractsInfo | null;
  futurenetContracts?: DeployedContractsInfo | null;
  standards: {
    network: string;
    tokenStandard: 'SEP-41';
    nftStandard: 'SEP-50 (OpenZeppelin stellar-tokens)';
    zkStack: 'Protocol 25 BN254 Groth16 + Poseidon (CAP-74/75)';
    randomnessStack: 'CAP-59 BLS12-381 drand quicknet';
  };
}

// ============================================================================
// Pure Mechanical Math & Helpers
// ============================================================================

export function oddRToAxial(q: number, r: number): { q: number; r: number } {
  return { q: q - (r >> 1), r };
}

export function hexDistance(q1: number, r1: number, q2: number, r2: number): number {
  const ax1 = q1 - (r1 >> 1);
  const ax2 = q2 - (r2 >> 1);
  const dq = ax1 - ax2;
  const dr = r1 - r2;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

const ODD_R_DIRS_EVEN: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [-1, 0],
  [0, -1], [-1, -1],
  [0, 1], [-1, 1],
];

const ODD_R_DIRS_ODD: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [-1, 0],
  [1, -1], [0, -1],
  [1, 1], [0, 1],
];

export function hexNeighbors(q: number, r: number, gridSize = 16): Array<{ q: number; r: number }> {
  const dirs = (r & 1) === 0 ? ODD_R_DIRS_EVEN : ODD_R_DIRS_ODD;
  return dirs
    .map(([dq, dr]) => ({ q: q + dq, r: r + dr }))
    .filter((c) => c.q >= 0 && c.q < gridSize && c.r >= 0 && c.r < gridSize);
}

export function getMaxMarchRange(gridSize: number): number {
  return gridSize >= 24 ? 5 : 4;
}

export function computeMarchLogistics(
  distance: number,
  originBarracksLevel: number,
): { multiplier: number; pct: number; penaltyPct: number; mitigatedPct: number } {
  if (!Number.isFinite(distance) || distance <= 2) {
    return { multiplier: 1, pct: 100, penaltyPct: 0, mitigatedPct: 0 };
  }
  const rawPenalty = Math.min(15, Math.max(0, distance - 2) * 5);
  const mitigatedPct = Math.min(rawPenalty, Math.max(0, Math.floor(originBarracksLevel)) * 5);
  const penaltyPct = rawPenalty - mitigatedPct;
  const pct = 100 - penaltyPct;
  return { multiplier: pct / 100, pct, penaltyPct, mitigatedPct };
}

export type SpaceZone = 'rim' | 'mid' | 'core';

export const SPACE_ZONE_META: Record<
  SpaceZone,
  { name: string; goldBonusPct: number; essencePerMin: number; accent: string; desc: string }
> = {
  rim: {
    name: 'Outer Rim',
    goldBonusPct: 0,
    essencePerMin: 0,
    accent: '#34d399',
    desc: 'Safe starter frontier with lighter neutral guards.',
  },
  mid: {
    name: 'Borderlands',
    goldBonusPct: 15,
    essencePerMin: 0,
    accent: '#38bdf8',
    desc: 'Contested mid-ring: +15% Gold harvest yield.',
  },
  core: {
    name: 'Abyssal Core',
    goldBonusPct: 30,
    essencePerMin: 2,
    accent: '#c084fc',
    desc: 'Rich center ring: +30% Gold yield & +2 Essence/min.',
  },
};

export function getSpaceZone(q: number, r: number, gridSize: number): SpaceZone {
  const center = Math.floor(gridSize / 2);
  const outerThresh = Math.max(3, Math.round(gridSize * 0.36));
  const midThresh = Math.max(2, Math.round(gridSize * 0.18));
  const dist = hexDistance(q, r, center, center);
  return dist < midThresh ? 'core' : dist < outerThresh ? 'mid' : 'rim';
}

export type BeaconKind = 'rally' | 'rift' | 'danger';

export interface TacticalBeacon {
  id: string;
  q: number;
  r: number;
  kind: BeaconKind;
  author: string;
  authorCallsign: string;
  warbandId: string | null;
  note?: string;
  createdAt: number;
  expiresAt: number;
}

export function totalSquadUnits(s: Squad): number {
  return s.vanguard + s.ranger + s.arcanist + s.raider;
}

export function computeThreatTier(squad: Squad, trap: TrapType): number {
  const total = totalSquadUnits(squad);
  let tier = 0;
  if (total > 25) tier = 3;
  else if (total > 10) tier = 2;
  else if (total >= 1) tier = 1;
  if (trap === 3 && tier < 3) tier += 1; // Goofy Decoy Banner bluff!
  return tier;
}

export function deterministicByte(hexSeed: string, index: number): number {
  const clean = hexSeed.replace(/^0x/, '') || 'deadbeef';
  const offset = (index * 2) % clean.length;
  const pair = clean.slice(offset, offset + 2).padEnd(2, '0');
  return parseInt(pair, 16) || 0;
}

function seededHash2D(seedHex: string, ix: number, iy: number, channel: number): number {
  const idx = (Math.abs(ix * 37 + iy * 17 + channel * 53) + 1) % 32;
  const b1 = deterministicByte(seedHex, idx);
  const b2 = deterministicByte(seedHex, idx + Math.abs(ix * 7 + iy * 13 + channel * 11));
  const mixed = (b1 * 31 + b2 * 17 + ix * 73 + iy * 151 + channel * 97) & 0xff;
  return mixed / 255;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoise2D(seedHex: string, x: number, y: number, channel: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep(x - ix);
  const fy = smoothstep(y - iy);
  const v00 = seededHash2D(seedHex, ix, iy, channel);
  const v10 = seededHash2D(seedHex, ix + 1, iy, channel);
  const v01 = seededHash2D(seedHex, ix, iy + 1, channel);
  const v11 = seededHash2D(seedHex, ix + 1, iy + 1, channel);
  const a = v00 + (v10 - v00) * fx;
  const b = v01 + (v11 - v01) * fx;
  return a + (b - a) * fy;
}

export function generateBiome(seedHex: string, q: number, r: number, gridSize = 16): Biome {
  // Odd-r visual coordinates keep the central Rift-Core and outer provinces balanced on the hex atlas
  const half = (gridSize - 1) / 2;
  const vx = q + (r % 2 === 1 ? 0.5 : 0) - (half + 0.25);
  const vy = (r - half) * 0.866;
  const maxRad = Math.max(1, half * 0.98);
  const distNorm = Math.hypot(vx, vy) / maxRad;

  // Smooth value noise for organic continent borders (zero single-tile confetti)
  const scale = Math.max(1, gridSize / 4.2);
  const nx = q / scale;
  const ny = r / scale;
  const nWarp = (valueNoise2D(seedHex, nx * 0.9, ny * 0.9, 1) - 0.5) * 0.22;
  const nDetail = (valueNoise2D(seedHex, nx * 1.65, ny * 1.65, 2) - 0.5) * 0.08;

  // Dramatic central Magenta Ashlands Rift-Core around (7..8, 7..8) on 16x16
  const coreRadius = gridSize >= 12 ? 0.31 : 0.32;
  if (distNorm + nWarp * 0.55 < coreRadius) {
    return 'ashlands';
  }

  // Rotate regional provinces per seed so each Shard feels like a distinct continent
  const rotRad = (deterministicByte(seedHex, 1) / 255) * Math.PI * 2;
  const angle = Math.atan2(vy, vx) + rotRad;

  // Coastal Mint Marsh wetlands along select outer shoreline coves
  const marshWave = Math.sin(angle * 2 + 0.6) * 0.5 + 0.5;
  if (distNorm > 0.95 && marshWave + nWarp * 1.4 > 0.6) {
    return 'marsh';
  }

  // Regional biome centers forming coherent Meadow heartlands, Crags mining belts,
  // Cobalt Peaks ridges, and Marsh wetland deltas
  const provinceScore = (
    centerAngle: number,
    targetDist: number,
    radiusWeight: number,
    noiseCh: number,
  ): number => {
    const dAng = Math.atan2(Math.sin(angle - centerAngle), Math.cos(angle - centerAngle));
    const angTerm = (dAng / Math.PI) * (dAng / Math.PI) * 1.55;
    const radTerm = (distNorm - targetDist) * (distNorm - targetDist) * radiusWeight;
    const nTerm = (valueNoise2D(seedHex, nx * 1.05, ny * 1.05, noiseCh) - 0.5) * 0.24;
    return -(angTerm + radTerm) + nTerm + nDetail * 0.3;
  };

  const meadowScore = Math.max(
    provinceScore(0.1, 0.56, 0.85, 3) + 0.16,
    provinceScore(Math.PI + 0.15, 0.54, 0.85, 4) + 0.13,
  );
  const cragsScore = provinceScore(-1.55, 0.62, 0.95, 5) + 0.11;
  const peaksScore = provinceScore(1.5, 0.64, 0.95, 6) + 0.1;
  const marshScore = provinceScore(2.55, 0.78, 1.05, 7) + 0.06;

  const best = Math.max(meadowScore, cragsScore, peaksScore, marshScore);
  if (best === peaksScore) return 'peaks';
  if (best === cragsScore) return 'crags';
  if (best === marshScore) return 'marsh';
  return 'meadow';
}

export interface BattleReport {
  attackerName: string;
  defenderName: string;
  targetQ: number;
  targetR: number;
  isRift: boolean;
  riftName?: string;
  attackerSquad: Squad;
  defenderSquad: Squad;
  attackerPower: number;
  defenderPower: number;
  attackerWins: boolean;
  trapTriggered: string | null;
  defenderRouted: boolean;
  critMultiplierBps: number;
  drandRound: number;
  deedTransferred?: number | null;
  riftClaimed?: boolean;
  rewardGold?: number;
  rewardEssence?: number;
  essenceSiphoned?: number;
  warbandRally?: boolean;
  scoutedIntelAdvantage?: boolean;
  marchLogisticsPct?: number;
  combatNote?: string | null;
  lootedRelicId?: number | null;
}

export interface CombatResult {
  attackerWins: boolean;
  attackerPower: number;
  defenderPower: number;
  attackerSurvivors: Squad;
  defenderSurvivors: Squad;
  trapTriggered: string | null;
  critMultiplierBps: number;
  warbandRallyApplied?: boolean;
  scoutedIntelAdvantage?: boolean;
  marchLogisticsPct?: number;
}

export function resolveCombat(params: {
  attacker: Squad;
  defender: Squad;
  defenderTrap: TrapType;
  defenderKeepLevel: number;
  defenderBiome: Biome;
  defenderRouted: boolean;
  drandHex: string;
  activeCataclysm: CataclysmEvent | null;
  attackerRelicBonusBps?: number;
  defenderRelicBonusBps?: number;
  defenderDomainLinks?: number;
  attackerWarbandRally?: boolean;
  scoutedIntelAdvantage?: boolean;
  attackerLogisticsMultiplier?: number;
}): CombatResult {
  const {
    attacker,
    defender,
    defenderTrap,
    defenderKeepLevel,
    defenderBiome,
    defenderRouted,
    drandHex,
    activeCataclysm,
    attackerRelicBonusBps = 0,
    defenderRelicBonusBps = 0,
    defenderDomainLinks = 0,
    attackerWarbandRally = false,
    scoutedIntelAdvantage = false,
    attackerLogisticsMultiplier = 1,
  } = params;

  let trapTriggered: string | null = null;
  let atkRaiderEff = attacker.raider;
  let atkArcanistEff = attacker.arcanist;
  const trapReduction = scoutedIntelAdvantage ? 0.175 : 0.35;

  if (!defenderRouted && defenderTrap === 1 && attacker.raider > 0) {
    trapTriggered = scoutedIntelAdvantage
      ? 'Spiky Pit shredded Stabnibs (50% negated by Scout Intel)!'
      : 'Spiky Pit shredded Stabnibs!';
    atkRaiderEff = attacker.raider * (1 - trapReduction);
  } else if (!defenderRouted && defenderTrap === 2 && attacker.arcanist > 0) {
    trapTriggered = scoutedIntelAdvantage
      ? 'Fizzle Snare zapped Fizzlewizzes (50% negated by Scout Intel)!'
      : 'Fizzle Snare zapped Fizzlewizzes!';
    atkArcanistEff = attacker.arcanist * (1 - trapReduction);
  }

  // Blood Moon cataclysm boosts Raiders
  const raiderBoost = activeCataclysm?.kind === 'blood_moon' ? 1.2 : 1.0;

  // Base power
  let atkPow =
    attacker.vanguard * UNIT_SPECS.vanguard.power +
    attacker.ranger * UNIT_SPECS.ranger.power +
    atkArcanistEff * UNIT_SPECS.arcanist.power +
    atkRaiderEff * UNIT_SPECS.raider.power * raiderBoost;

  let defPow =
    defender.vanguard * UNIT_SPECS.vanguard.power +
    defender.ranger * UNIT_SPECS.ranger.power +
    defender.arcanist * UNIT_SPECS.arcanist.power +
    defender.raider * UNIT_SPECS.raider.power * raiderBoost;

  // Tactical RPS Counter bonuses (+25% against countered class!)
  const defTotal = Math.max(1, totalSquadUnits(defender));
  const atkTotal = Math.max(1, totalSquadUnits(attacker));

  const atkCounterBonus =
    (attacker.vanguard * (defender.raider / defTotal) +
      attacker.ranger * (defender.vanguard / defTotal) +
      atkRaiderEff * ((defender.ranger + defender.arcanist) / defTotal)) *
    4.5;

  const defCounterBonus =
    (defender.vanguard * (attacker.raider / atkTotal) +
      defender.ranger * (attacker.vanguard / atkTotal) +
      defender.raider * ((attacker.ranger + attacker.arcanist) / atkTotal)) *
    4.5;

  atkPow += atkCounterBonus;
  defPow += defCounterBonus;

  // Fortification, Biome & Connected Domain bonuses (Arcanists melt forts!)
  const arcanistSiegeReduction = Math.min(0.6, atkArcanistEff * 0.04);
  const fortBonus = Math.max(0, defenderKeepLevel * 0.18 * (1 - arcanistSiegeReduction));
  const biomeDefBonus = defenderBiome === 'peaks' ? 0.2 : 0;
  const domainDefBonus = Math.min(3, Math.max(0, defenderDomainLinks)) * 0.08;
  const warbandRallyBps = attackerWarbandRally ? 2000 : 0;
  const scoutIntelBps = scoutedIntelAdvantage ? 1000 : 0;

  defPow *= 1 + fortBonus + biomeDefBonus + domainDefBonus + defenderRelicBonusBps / 10000;
  atkPow *= 1 + (attackerRelicBonusBps + warbandRallyBps + scoutIntelBps) / 10000;

  // Distance-scaled March Logistics penalty (offset by origin Barracks)
  const logisticsMult = Math.max(0.5, Math.min(1, attackerLogisticsMultiplier ?? 1));
  const marchLogisticsPct = Math.round(logisticsMult * 100);
  atkPow *= logisticsMult;

  // Offline / Failed-Reveal Anti-Griefing Penalty!
  if (defenderRouted) {
    defPow *= 0.35;
  }

  // Verifiable drand variance (±12%)
  const rollByte = deterministicByte(drandHex, 3);
  const critMultiplierBps = 8800 + Math.floor((rollByte / 255) * 2400); // 0.88x .. 1.12x
  atkPow = Math.round(atkPow * (critMultiplierBps / 10000));
  defPow = Math.round(defPow);

  const attackerWins = atkPow > defPow;
  const ratio = attackerWins
    ? Math.max(0.15, Math.min(0.9, 1 - defPow / Math.max(1, atkPow) * 0.72))
    : Math.max(0.15, Math.min(0.9, 1 - atkPow / Math.max(1, defPow) * 0.72));

  const scaleSquad = (s: Squad, keep: number): Squad => ({
    vanguard: Math.floor(s.vanguard * keep),
    ranger: Math.floor(s.ranger * keep),
    arcanist: Math.floor(s.arcanist * keep),
    raider: Math.floor(s.raider * keep),
  });

  const empty: Squad = { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };

  return {
    attackerWins,
    attackerPower: atkPow,
    defenderPower: defPow,
    attackerSurvivors: attackerWins ? scaleSquad(attacker, ratio) : empty,
    defenderSurvivors: attackerWins ? empty : scaleSquad(defender, ratio),
    trapTriggered,
    critMultiplierBps,
    ...(attackerWarbandRally ? { warbandRallyApplied: true } : {}),
    ...(scoutedIntelAdvantage ? { scoutedIntelAdvantage: true } : {}),
    ...(marchLogisticsPct < 100 ? { marchLogisticsPct } : {}),
  };
}

export const BIOME_META: Record<
  Biome,
  { name: string; bonus: string; fill: string; stroke: string; accent: string }
> = {
  meadow: {
    name: 'Emerald Meadow',
    bonus: '+25% Gold',
    fill: '#2f9e5b',
    stroke: '#1b6b3b',
    accent: '#86efac',
  },
  crags: {
    name: 'Honey Crags',
    bonus: '+25% Recruit Speed',
    fill: '#d98a2b',
    stroke: '#8a5212',
    accent: '#fde68a',
  },
  peaks: {
    name: 'Cobalt Peaks',
    bonus: '+20% Keep Defense',
    fill: '#4c6ef5',
    stroke: '#2c42a3',
    accent: '#a5b4fc',
  },
  marsh: {
    name: 'Mint Marsh',
    bonus: '+25% Rift Essence',
    fill: '#14b8a6',
    stroke: '#0f766e',
    accent: '#99f6e4',
  },
  ashlands: {
    name: 'Magenta Ashlands',
    bonus: '2× Rift Spawn Chance',
    fill: '#a855f7',
    stroke: '#6b21a8',
    accent: '#f0abfc',
  },
};

export const RIFT_NAMES: Record<RiftTier, string[]> = {
  1: ['Goblin Giggle-Warren', 'Slime Pantry', 'Cracked Coin-Hole', 'Bouncy Burrow'],
  2: ['Sunken Jello Crypt', 'Cursed Sock Vault', 'Sparkle-Fang Cavern', 'Wobbly Wizard Pit'],
  3: ['Abyssal Jelly Citadel', 'Mega-Mimic Sanctum', 'Astral Chaos Maw'],
};

export const RELIC_CATALOG: Array<{
  kind: RelicNFT['kind'];
  name: string;
  bonusText: string;
  powerBonusBps: number;
}> = [
  { kind: 'cloak_of_fog', name: 'Cloak of Goofy Fog', bonusText: '+12% Keep Defense & Stealth', powerBonusBps: 1200 },
  { kind: 'rift_dagger', name: 'Sparkly Rift Dagger', bonusText: '+15% Attack Power', powerBonusBps: 1500 },
  { kind: 'crown_of_shards', name: 'Crown of Shiny Shards', bonusText: '+20% Tile Gold & Essence', powerBonusBps: 1000 },
  { kind: 'siege_horn', name: 'Honk-o-Matic Siege Horn', bonusText: '+18% Rift Assault Power', powerBonusBps: 1800 },
];

export * from './fog.js';
export * from './protocol.js';
