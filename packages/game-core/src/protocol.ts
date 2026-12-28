// HEX & DAGGER — Canonical Shared HTTP / WebSocket Protocol DTOs
// Shared across World Node, Web Atlas, and Open Agent SDK.

import type { RiftEchoHint } from './fog.js';
import type {
  BeaconKind,
  CartographerChart,
  CrownWinner,
  ExposedHex,
  RealmSnapshot,
  SeasonPace,
  TacticalBeacon,
} from './index.js';

export interface RealmSummary {
  realmId: number;
  name: string;
  gridSize: number;
  speedMultiplier: number;
  stakesLabel: string;
  lordCount: number;
  /** Signed-in lords connected right now. */
  online?: number;
  /** Gold it takes to settle here. */
  bondCost?: number;
  softCap?: number;
  isCrowded?: boolean;
  ownedTileCount: number;
  totalTiles: number;
  activeRiftCount: number;
  pace?: SeasonPace;
  seasonEndsAt?: number | null;
  isCrowned?: boolean;
  crowned?: boolean;
  crownWinner?: CrownWinner | null;
}

/** Where a newcomer should start: not full or finished, standard stakes first, then where people are playing. */
export function pickNewcomerShard<T extends RealmSummary>(realms: readonly T[], pace: SeasonPace): T | null {
  const open = realms.filter((r) => (r.pace ?? 'blitz') === pace && !r.isCrowned && !r.crownWinner);
  const roomy = open.filter((r) => !r.isCrowded);
  return (
    [...(roomy.length > 0 ? roomy : open)].sort(
      (a, b) =>
        (a.bondCost ?? 0) - (b.bondCost ?? 0) ||
        (b.online ?? 0) - (a.online ?? 0) ||
        a.lordCount - b.lordCount ||
        a.realmId - b.realmId,
    )[0] ?? null
  );
}

export interface RealmsListResponse {
  realms: RealmSummary[];
  recommendedRealmId?: number;
}

export interface GrandLadderEntry {
  rank?: number;
  address: string;
  callsign: string;
  color?: string;
  isAgent?: boolean;
  essence: number;
  gold?: number;
  tiles: number;
  deeds?: number;
  relics: number;
  victories: number;
  riftsClaimed?: number;
  crownWins?: number;
  shardId?: number;
  realmId?: number;
  shardName?: string;
  realmName?: string;
  shardCount?: number;
  warbandId?: string | null;
  oathbreaker?: boolean;
  joinedAt?: number;
}

export interface GrandLadderResponse {
  ok?: boolean;
  entries: GrandLadderEntry[];
  ladder?: GrandLadderEntry[];
  total: number;
  limit: number;
  offset: number;
  shardCount?: number;
}

export interface ShardLordEntry {
  address: string;
  callsign: string;
  color?: string;
  isAgent?: boolean;
  essence?: number;
  gold?: number;
  deeds?: number;
  victories?: number;
  riftsClaimed?: number;
  warbandId?: string | null;
  oathbreaker?: boolean;
  joinedAt?: number;
}

export interface PaginatedLordsResponse {
  ok?: boolean;
  lords: ShardLordEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface ExploreTileDiscovery {
  biome: string;
  hasRift: boolean;
  riftName?: string | null;
  hasRivalKeep: boolean;
  rivalCallsign?: string | null;
  neutralUnits: number;
}

export interface ExploreTileResponse {
  ok?: boolean;
  newlyExplored?: boolean;
  alreadyExplored?: boolean;
  q: number;
  r: number;
  discovered?: ExploreTileDiscovery;
  bonusGold?: number;
  scanEnergy?: number;
  maxScanEnergy?: number;
  riftEcho?: RiftEchoHint | null;
  snapshot?: RealmSnapshot;
  error?: string;
  message?: string;
}

export interface PlaceBeaconRequest {
  q: number;
  r: number;
  kind: BeaconKind;
  note?: string;
}

export interface PlaceBeaconResponse {
  ok: true;
  beacon: TacticalBeacon;
  beacons: TacticalBeacon[];
  snapshot?: RealmSnapshot;
}

export interface BroadcastLocationRequest {
  q: number;
  r: number;
}

export interface BroadcastLocationResponse {
  ok: true;
  exposedHex: ExposedHex;
  exposedHexes: ExposedHex[];
  costGold: number;
  cooldownMs: number;
  snapshot?: RealmSnapshot;
}

export interface ImportMapChartRequest {
  chart: CartographerChart;
}

export interface ImportMapChartResponse {
  ok: true;
  importedCount: number;
  totalExplored: number;
  exportedByCallsign: string;
  snapshot?: RealmSnapshot;
}

export interface SessionApproval {
  address: string;
  sessionPublicKey: string;
  expiresAt: number;
}

/**
 * What an extension wallet shows its owner when they sign in. The wallet signs this text (SEP-53), so the
 * browser key can play for that lord until it expires. The server rebuilds the text and checks the signature.
 */
export function sessionApprovalMessage({ address, sessionPublicKey, expiresAt }: SessionApproval): string {
  return [
    'Sign in to HEX & DAGGER',
    '',
    'This lets this browser play as your lord. It cannot sign transactions or move your funds.',
    '',
    `Lord: ${address}`,
    `Browser key: ${sessionPublicKey}`,
    `Until: ${new Date(expiresAt).toISOString()}`,
  ].join('\n');
}
