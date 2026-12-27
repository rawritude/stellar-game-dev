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
  fogView?: boolean;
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
  fogView?: boolean;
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
  fogView?: boolean;
}

export interface ImportMapChartResponse {
  ok: true;
  importedCount: number;
  totalExplored: number;
  exportedByCallsign: string;
  snapshot?: RealmSnapshot;
}
