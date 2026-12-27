import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BIOME_META,
  BROADCAST_LOCATION_COOLDOWN_MS,
  BROADCAST_LOCATION_COST,
  BROADCAST_LOCATION_TTL_MS,
  DELVE,
  RECRUIT_COST,
  RECRUIT_SECONDS,
  RELIC_CATALOG,
  RIFT_ESSENCE_CAPS,
  SCOUT_DEFENDER_REWARD,
  SURGE_REWARD,
  TRAP_SPECS,
  UNIT_SPECS,
  BASE_VISION_RADIUS,
  MAX_SCAN_ENERGY,
  computeActiveVisionSet,
  computeMarchLogistics,
  computeRiftEchoHint,
  computeThreatTier,
  coordKey,
  deterministicByte,
  getMaxMarchRange,
  getTileVisionRadius,
  formatDuration,
  getPaceRules,
  harvestStorageMs,
  hexDistance,
  hexNeighbors,
  pickBestSpawnHex,
  resolveCombat,
  scaleSquadToSize,
  totalSquadUnits,
  type BattleReport,
  type BeaconKind,
  type Bounty,
  type CartographerChart,
  type CataclysmEvent,
  type CombatResult,
  type CrownWinner,
  type DrandPulse,
  type ExposedHex,
  type GameEvent,
  type InboxEntry,
  type PaceRules,
  type LordProfile,
  type OnChainTxReceipt,
  type PinnedZkIntel,
  type ProofReceipt,
  type RealmSnapshot,
  type RealmSummary,
  type RecruitOrder,
  type RelicNFT,
  type RiftDungeon,
  type RiftTier,
  type ScoutQueryType,
  type ScoutRequest,
  type Squad,
  type StakedTreaty,
  type StealthMarch,
  type StructureKind,
  type TacticalBeacon,
  type TileState,
  type TrapType,
  type UnitKey,
  type Warband,
} from '@hex-and-dagger/game-core';
import { isValidStellarAddress, sanitizeDisplayText } from './auth.js';
import { loadDeployedContracts } from './deployments.js';
import { fetchLatestDrandPulse, getCachedDrandPulse } from './drand.js';
import {
  ActionError,
  CATACLYSM_CATALOG,
  CATACLYSM_ROTATE_MS,
  DEFAULT_GRID_SIZE,
  DEFAULT_MAX_ACTIVE_RIFTS,
  DEFAULT_REALM_ID,
  DEFAULT_REALM_NAME,
  DEFAULT_SPEED_MULTIPLIER,
  DEFAULT_STRONGHOLD_BOND_GOLD,
  EXPLORE_COOLDOWN_MS,
  HEARTBEAT_BROADCAST_MS,
  LORD_COLORS,
  MAX_PROOFS_WITH_BODY,
  MAX_RECENT_EVENTS,
  MAX_RECENT_ONCHAIN_TXS,
  MAX_RECENT_PROOFS,
  RIFT_SPAWN_INTERVAL_MS,
  RIFT_SURGE_INTERVAL_MS,
  SCOUT_FEE_GOLD,
  SCOUT_SLASH_COOLDOWN_MS,
  SHARD_SOFT_CAP,
  STARTER_GOLD,
  STRUCTURE_KINDS,
  STRUCTURE_MAX_LEVEL,
  ZERO_SQUAD,
  getStructureUpgradeCost,
  isValidCoord,
  makeId,
  parseSquad,
  parseTrap,
  realmSeedHex,
  type HexTile,
  type LadderEntry,
  type PaginatedLordsResult,
  type RiftTierBias,
  type WorldEngineOptions,
} from './engine/constants.js';
import {
  computeEffectiveScanEnergy,
  computeEnrichedLords,
  computeLordEconomy,
  computeTileEssencePerMin,
  computeTileGrossYieldPerMin,
  countDomainLinks,
  getActiveTreatyPartnerBonus,
  getLordRelicBonusBps,
  getScanEnergyRegenMs,
  getTileEquippedRelic,
  hasCrownOfShards,
} from '@hex-and-dagger/game-core';
import { createMechanicalRift, generateRealmTiles } from './engine/mapGen.js';
import {
  SPECTATOR,
  filterEventsForViewer,
  getWarbandMemberSet,
  projectSnapshotForViewer,
  redactRivalProfile,
} from './fog.js';
import type { PersistedRealmState } from './persistence.js';
import {
  preloadAllVkeys,
  verifyGarrisonPoseidon,
  verifyGroth16Proof,
  verifyMarchPoseidon,
} from './zk.js';

export {
  ActionError,
  SHARD_SOFT_CAP,
  type HexTile,
  type LadderEntry,
  type PaginatedLordsResult,
  type RiftTierBias,
  type WorldEngineOptions,
};

type EngineLordProfile = LordProfile;

/** Events worth telling a lord about when they come back. Routine own actions are left out. */
const INBOX_EVENTS = new Set([
  'siege_arrived',
  'pvp_battle_resolved',
  'rift_battle_resolved',
  'neutral_battle_resolved',
  'march_recalled',
  'spawn_veil_deflected',
  'scout_requested',
  'scout_answered',
  'scout_timed_out',
  'recruit_completed',
  'rift_surge',
  'rift_collapse_ready',
  'rift_collapsed',
  'relic_looted',
  'bounty_claimed',
  'treaty_proposed',
  'treaty_signed',
  'treaty_declined',
  'treaty_broken',
  'treaty_expired',
  'location_exposed',
]);

const RANDOM_MAP_CHART_SECRET = randomBytes(32).toString('hex');

export class WorldEngine {
  readonly realmId: number;
  readonly name: string;
  readonly gridSize: number;
  readonly speedMultiplier: number;
  readonly bondCost: number;
  readonly riftTierBias: RiftTierBias;
  readonly stakesLabel: string;
  readonly maxActiveRifts: number;
  readonly yieldMultiplier: number;
  readonly crownTargetEssence: number;
  /** Essence needed on the Deeds path. Follows this shard's own target, so it never exceeds it. */
  readonly crownDeedsEssence: number;
  readonly rules: PaceRules;

  private crownWinner: CrownWinner | null = null;
  private pastWinners: Array<CrownWinner & { seasonNumber: number }> = [];
  private seasonNumber = 1;
  private seasonStartedAt = Date.now();
  private seasonEndsAt: number | null = null;
  /** Recent events that involved each lord, so they can catch up after time away. */
  private inboxes = new Map<string, InboxEntry[]>();
  private latestDrand: DrandPulse = getCachedDrandPulse();
  private activeCataclysm: CataclysmEvent | null = null;
  private tiles: HexTile[] = [];
  private rifts: RiftDungeon[] = [];
  private marches: StealthMarch[] = [];
  private scouts: ScoutRequest[] = [];
  private lords: Record<string, EngineLordProfile> = {};
  private relics: RelicNFT[] = [];
  private warbands: Warband[] = [];
  private treaties: StakedTreaty[] = [];
  private bounties: Bounty[] = [];
  private beacons: TacticalBeacon[] = [];
  private exposedHexes: ExposedHex[] = [];
  private lastBroadcastByLord: Record<string, number> = {};
  private events: GameEvent[] = [];
  private proofs: ProofReceipt[] = [];
  private pinnedIntel: PinnedZkIntel[] = [];
  private onChainTxs: OnChainTxReceipt[] = [];

  private nextEventId = 1;
  private nextDeedTokenId = 1001;
  private nextRelicTokenId = 5001;
  private nextRiftSeedCounter = 1;
  private lastRiftSpawnAt = 0;
  private lastManualRiftSpawnAt = 0;
  private lastDrandRefreshAt = 0;
  private collapseNotified = new Set<string>();
  private usedMarchCommitments = new Set<string>();
  private riftEssenceRemainder = new Map<string, number>();
  private tileEssenceRemainder = new Map<string, number>();
  /** Fractional Gold each lord has earned but not yet been paid. */
  private goldRemainder = new Map<string, number>();
  private lastScoutSlashAt = new Map<string, number>();
  /** Secrets behind each march/Rift roll; only their hash is public until the roll is used. */
  private rollSecrets = new Map<string, string>();
  private lastRebirthAt = new Map<string, number>();
  private lastWarbandSwitchAt = new Map<string, number>();
  private exploredByLord = new Map<string, Set<string>>();
  private lastExploreAt = new Map<string, number>();
  private tickHandle: ReturnType<typeof setInterval> | null = null;
  private stateVersion = 1;
  private cachedSnapshotVersion = 0;
  private cachedBaseSnapshot: RealmSnapshot | null = null;
  private tickInFlight = false;
  private lastHeartbeatBroadcastAt = 0;
  private onStateChange?: (realmId: number) => void;

  constructor(opts: WorldEngineOptions = {}) {
    this.realmId = opts.realmId ?? DEFAULT_REALM_ID;
    this.name = opts.name ?? DEFAULT_REALM_NAME;
    this.gridSize = opts.gridSize ?? DEFAULT_GRID_SIZE;
    this.speedMultiplier = opts.speedMultiplier ?? DEFAULT_SPEED_MULTIPLIER;
    this.bondCost = opts.bondCost ?? DEFAULT_STRONGHOLD_BOND_GOLD;
    this.rules = getPaceRules(opts.pace);
    this.riftTierBias = opts.riftTierBias ?? 'balanced';
    this.stakesLabel =
      opts.stakesLabel ??
      (this.riftTierBias === 'high_stakes'
        ? `High-Stakes (${this.bondCost}g Bond)`
        : `${this.rules.label} (${this.bondCost}g Bond)`);
    this.maxActiveRifts = opts.maxActiveRifts ?? DEFAULT_MAX_ACTIVE_RIFTS;
    this.crownTargetEssence = opts.crownTargetEssence ?? this.rules.crown.essence;
    // A season saved before a balance change keeps the target its players started with
    const { essence, deedsEssence } = this.rules.crown;
    const scaled = Math.ceil((this.crownTargetEssence * deedsEssence) / essence / 50) * 50;
    this.crownDeedsEssence = Math.min(deedsEssence, scaled, this.crownTargetEssence);
    this.yieldMultiplier = this.riftTierBias === 'high_stakes' ? 1.35 : 1.0;
    this.nextDeedTokenId = this.realmId * 1000 + 1;
    this.nextRelicTokenId = this.realmId * 5000 + 1;
    this.onStateChange = opts.onStateChange;
  }

  /** Converts game time to the real time it takes at this shard's pace. */
  private t(gameMs: number): number {
    return gameMs * this.rules.timeScale;
  }

  private startSeasonClock(now = Date.now()): void {
    this.seasonStartedAt = now;
    this.seasonEndsAt = this.rules.seasonMs === null ? null : now + this.rules.seasonMs;
  }

  private spawnStarterRifts(): void {
    // Every fresh shard (balanced or high-stakes) spawns 2 immediate OPEN Rifts
    // (1 Tier-1 + 1 Tier-2) plus 1 telegraphed Rift so players/agents have live targets immediately.
    this.spawnMechanicalRift({
      pulse: this.latestDrand,
      tierOverride: 1,
      immediateOpen: true,
    });
    this.spawnMechanicalRift({
      pulse: this.latestDrand,
      tierOverride: 2,
      immediateOpen: true,
    });
    this.spawnMechanicalRift({
      pulse: this.latestDrand,
      tierOverride: this.riftTierBias === 'high_stakes' ? 3 : 2,
      immediateOpen: false,
      telegraphMs: this.t(18_000),
    });
    this.lastRiftSpawnAt = Date.now();
  }

  async init(): Promise<void> {
    preloadAllVkeys();
    this.latestDrand = await fetchLatestDrandPulse(true);
    this.lastDrandRefreshAt = Date.now();
    this.startSeasonClock();
    this.generateRealm();
    this.rotateCataclysm(this.latestDrand);
    this.spawnStarterRifts();

    this.emit(
      'realm_booted',
      `${this.name} (${this.gridSize}×${this.gridSize}, ${this.stakesLabel}) initialized via ${this.latestDrand.source} round #${this.latestDrand.round}`,
      {
        realmId: this.realmId,
        gridSize: this.gridSize,
        stakesLabel: this.stakesLabel,
        drandRound: this.latestDrand.round,
        drandSource: this.latestDrand.source,
        activeRifts: this.rifts.length,
        seasonNumber: this.seasonNumber,
      },
    );

    this.startTicker();
  }

  stop(): void {
    if (this.tickHandle) {
      clearInterval(this.tickHandle);
      this.tickHandle = null;
    }
  }

  private startTicker(): void {
    if (this.tickHandle) return;
    this.tickHandle = setInterval(() => {
      void this.tick();
    }, 2000);
  }

  private realmSeedHex(baseHex: string, suffix = ''): string {
    return realmSeedHex(baseHex, this.realmId, this.seasonNumber, suffix);
  }

  private generateRealm(): void {
    this.tiles = generateRealmTiles({
      seedHex: this.realmSeedHex(this.latestDrand.randomness),
      gridSize: this.gridSize,
    });
  }

  private notify(mutated = true): void {
    if (mutated) {
      this.stateVersion += 1;
    }
    this.lastHeartbeatBroadcastAt = Date.now();
    if (this.onStateChange) {
      this.onStateChange(this.realmId);
    }
  }

  private getEffectiveMaxActiveRifts(): number {
    let activeKeepCount = 0;
    for (const tile of this.tiles) {
      if (tile.owner !== null && tile.isStronghold) {
        activeKeepCount += 1;
      }
    }
    return Math.min(14, Math.max(this.maxActiveRifts, Math.ceil(activeKeepCount / 4)));
  }

  private getLordMaxWatchtowerLevel(address: string): number {
    let maxLv = 0;
    for (const tile of this.tiles) {
      if (tile.owner === address && tile.structures.watchtower > maxLv) {
        maxLv = tile.structures.watchtower;
      }
    }
    return maxLv;
  }

  private getScanEnergyRegenMs(maxWatchtowerLv: number): number {
    return getScanEnergyRegenMs(maxWatchtowerLv, this.rules.scanRegenScale);
  }

  private computeEffectiveScanEnergy(
    lord: EngineLordProfile,
    maxWatchtowerLv: number,
    now = Date.now(),
  ): { scanEnergy: number; maxScanEnergy: number; scanEnergyUpdatedAt: number; regenMs: number } {
    return computeEffectiveScanEnergy(lord, maxWatchtowerLv, now, this.rules.scanRegenScale);
  }

  private syncScanEnergy(
    lord: EngineLordProfile,
    now = Date.now(),
  ): { scanEnergy: number; maxScanEnergy: number; regenMs: number; changed: boolean } {
    const maxWatchtowerLv = this.getLordMaxWatchtowerLevel(lord.address);
    const prevEnergy = lord.scanEnergy;
    const eff = this.computeEffectiveScanEnergy(lord, maxWatchtowerLv, now);
    const changed = prevEnergy !== eff.scanEnergy || lord.maxScanEnergy !== eff.maxScanEnergy;
    lord.scanEnergy = eff.scanEnergy;
    lord.maxScanEnergy = eff.maxScanEnergy;
    lord.scanEnergyUpdatedAt = eff.scanEnergyUpdatedAt;
    return {
      scanEnergy: eff.scanEnergy,
      maxScanEnergy: eff.maxScanEnergy,
      regenMs: eff.regenMs,
      changed,
    };
  }

  private getMaxMarchRange(): number {
    return getMaxMarchRange(this.gridSize);
  }

  private clearOwnerSpawnShield(address: string): void {
    for (const tile of this.tiles) {
      if (tile.owner === address && tile.spawnShieldUntil) {
        delete tile.spawnShieldUntil;
      }
    }
  }

  private hasActiveSpawnShield(tile: HexTile, now = Date.now()): boolean {
    return Boolean(tile.isStronghold && typeof tile.spawnShieldUntil === 'number' && tile.spawnShieldUntil > now);
  }

  /**
   * Provably fair rolls. drand alone is public, so a player could wait for a pulse they like.
   * Each roll also mixes in a secret whose hash is published up front and which is revealed
   * with the result: players cannot predict it and the server cannot change it.
   */
  private commitRoll(id: string): string {
    let secret = this.rollSecrets.get(id);
    if (!secret) {
      secret = randomBytes(32).toString('hex');
      this.rollSecrets.set(id, secret);
    }
    return createHash('sha256').update(secret).digest('hex');
  }

  private rollFor(id: string): { hex: string; commit: string; secret: string } {
    const commit = this.commitRoll(id);
    const secret = this.rollSecrets.get(id)!;
    const hex = createHash('sha256').update(`${secret}:${this.latestDrand.randomness}:${id}`).digest('hex');
    return { hex, commit, secret };
  }

  /** Sends units back to the hex they left, or to any hex the lord still holds. */
  private returnUnitsHome(march: StealthMarch, units: number): number {
    const originTile = this.tiles[march.fromR * this.gridSize + march.fromQ] ?? null;
    const home =
      originTile?.owner === march.attacker
        ? originTile
        : this.tiles.find((t) => t.owner === march.attacker);
    if (!home) return 0;
    home.reserveUnits += units;
    return units;
  }

  /** Turns around marches whose owner never revealed them (closed tab, lost secret, bluff). */
  private recallStaleMarches(now: number): boolean {
    let recalled = false;
    for (const march of this.marches) {
      if (march.status !== 'marching' || now < march.etaAt + this.rules.recallMs) continue;
      const returned = this.returnUnitsHome(march, march.squadSize);
      march.status = 'expired';
      march.outcomeSummary = `March recalled: ${returned} critters returned home`;
      this.emit(
        'march_recalled',
        `${this.lords[march.attacker]?.callsign ?? march.attacker.slice(0, 6)}'s unrevealed march turned back (${returned} critters home).`,
        { marchId: march.id, attacker: march.attacker, q: march.fromQ, r: march.fromR, returnedUnits: returned },
      );
      recalled = true;
    }
    return recalled;
  }

  private bounceMarchToOrigin(march: StealthMarch, targetTile: HexTile, squadTotal: number): number {
    this.returnUnitsHome(march, squadTotal);
    march.status = 'resolved';
    march.revealDeadlineAt = null;
    march.outcomeSummary = `Spawn Grace Veil deflected raid on (${targetTile.q},${targetTile.r})!`;
    this.emit(
      'spawn_veil_deflected',
      `Spawn Grace Veil deflected raid on (${targetTile.q},${targetTile.r})! Attacking squad (${squadTotal} units) returned intact.`,
      {
        marchId: march.id,
        attacker: march.attacker,
        defender: targetTile.owner,
        fromQ: march.fromQ,
        fromR: march.fromR,
        q: targetTile.q,
        r: targetTile.r,
        returnedUnits: squadTotal,
      },
    );
    return squadTotal;
  }

  private getExploredKeysWithWarband(address: string): Set<string> {
    const merged = new Set<string>(this.exploredByLord.get(address) ?? []);
    const warbandMembers = getWarbandMemberSet(
      { lords: this.lords, warbands: this.warbands },
      address,
    );
    for (const member of warbandMembers) {
      if (member === address) continue;
      const memberKeys = this.exploredByLord.get(member);
      if (memberKeys) {
        for (const k of memberKeys) {
          merged.add(k);
        }
      }
    }
    return merged;
  }

  private emit(type: string, summary: string, payload: Record<string, unknown> = {}): GameEvent {
    const evt: GameEvent = {
      id: this.nextEventId++,
      realmId: this.realmId,
      type,
      timestamp: Date.now(),
      summary,
      payload,
    };
    this.events.push(evt);
    if (this.events.length > MAX_RECENT_EVENTS) {
      this.events.splice(0, this.events.length - MAX_RECENT_EVENTS);
    }
    if (INBOX_EVENTS.has(type)) {
      const { q, r } = payload as { q?: number; r?: number };
      const entry: InboxEntry = { id: evt.id, type, timestamp: evt.timestamp, summary, q, r };
      const parties = new Set(Object.values(payload).filter((v): v is string => typeof v === 'string' && v in this.lords));
      for (const address of parties) {
        this.inboxes.set(address, [entry, ...(this.inboxes.get(address) ?? [])].slice(0, 30));
      }
    }
    return evt;
  }

  private recordProof(
    circuit: ProofReceipt['circuit'],
    prover: string,
    publicSignals: string[],
    verified: boolean,
    provingMs?: number,
    proof?: unknown,
  ): ProofReceipt {
    const receipt: ProofReceipt = {
      id: makeId('zk'),
      circuit,
      prover,
      publicSignals,
      verified,
      provingMs,
      timestamp: Date.now(),
      ...(verified && proof && typeof proof === 'object' && !Array.isArray(proof)
        ? { proof: proof as Record<string, unknown> }
        : {}),
    };
    this.proofs.push(receipt);
    if (this.proofs.length > MAX_RECENT_PROOFS) {
      this.proofs.splice(0, this.proofs.length - MAX_RECENT_PROOFS);
    }
    const stripBefore = this.proofs.length - MAX_PROOFS_WITH_BODY;
    for (let i = 0; i < stripBefore; i++) {
      if (this.proofs[i].proof) {
        delete this.proofs[i].proof;
      }
    }
    return receipt;
  }

  private getTile(q: number, r: number): HexTile {
    if (!isValidCoord(q, r, this.gridSize)) {
      throw new ActionError(`Coordinates (${q}, ${r}) out of bounds [0..${this.gridSize - 1}]`);
    }
    const tile = this.tiles[r * this.gridSize + q];
    if (!tile) {
      throw new ActionError(`Tile (${q}, ${r}) not found`, 404);
    }
    return tile;
  }

  private getLord(address: string): LordProfile {
    if (!isValidStellarAddress(address)) {
      throw new ActionError('Invalid Stellar G... public key address');
    }
    const lord = this.lords[address];
    if (!lord) {
      throw new ActionError('Lord wallet not registered yet. Call /api/action/register first.', 404);
    }
    return lord;
  }

  private getActiveRiftAt(q: number, r: number): RiftDungeon | undefined {
    return this.rifts.find((rf) => rf.q === q && rf.r === r && rf.status !== 'collapsed');
  }

  private countDomainLinks(tile: TileState): number {
    return countDomainLinks(tile, this.tiles, this.gridSize);
  }

  private getTileEquippedRelic(tile: TileState | null | undefined): RelicNFT | null {
    return getTileEquippedRelic(tile, this.relics);
  }

  private getLordRelicBonusBps(
    address: string,
    mode: 'attack' | 'defense' | 'rift_attack',
    tile?: TileState | null,
  ): number {
    return getLordRelicBonusBps(address, mode, this.relics, tile);
  }

  private hasCrownOfShards(address: string, tile?: TileState | null): boolean {
    return hasCrownOfShards(address, this.relics, tile);
  }

  private getActiveTreatyPartnerBonus(lordAddress: string): number {
    return getActiveTreatyPartnerBonus(lordAddress, this.treaties);
  }

  private computeTileEssencePerMin(tile: TileState, lordAddress: string): number {
    return computeTileEssencePerMin({
      tile,
      hasCrown: this.hasCrownOfShards(lordAddress, tile),
      domainLinks: this.countDomainLinks(tile),
      gridSize: this.gridSize,
    });
  }

  private computeTileGrossYieldPerMin(tile: TileState, lordAddress: string): number {
    return computeTileGrossYieldPerMin({
      tile,
      yieldMultiplier: this.yieldMultiplier,
      activeCataclysm: this.activeCataclysm,
      domainLinks: this.countDomainLinks(tile),
      treatyBonus: this.getActiveTreatyPartnerBonus(lordAddress),
      hasCrown: this.hasCrownOfShards(lordAddress, tile),
      gridSize: this.gridSize,
    });
  }

  private computeLordEconomy(address: string): {
    ownedTileCount: number;
    totalReserveUnits: number;
    grossYieldPerMin: number;
    upkeepPerMin: number;
    netIncomePerMin: number;
  } {
    return computeLordEconomy({
      address,
      tiles: this.tiles,
      gridSize: this.gridSize,
      yieldMultiplier: this.yieldMultiplier,
      activeCataclysm: this.activeCataclysm,
      relics: this.relics,
      treaties: this.treaties,
    });
  }

  private pruneStalePinnedIntel(q: number, r: number, newCommitment: string | null): number {
    const before = this.pinnedIntel.length;
    this.pinnedIntel = this.pinnedIntel.filter((entry) => {
      if (entry.q !== q || entry.r !== r) return true;
      if (!newCommitment) return false;
      return entry.commitmentAtScout === newCommitment;
    });
    return before - this.pinnedIntel.length;
  }

  private hasFreshScoutIntel(
    attackerAddress: string,
    q: number,
    r: number,
    commitment: string | null,
  ): boolean {
    if (!commitment) return false;
    const attacker = this.lords[attackerAddress];
    const attackerWarband = attacker?.warbandId ?? null;
    return this.pinnedIntel.some((entry) => {
      if (entry.q !== q || entry.r !== r) return false;
      if (entry.commitmentAtScout !== commitment) return false;
      if (entry.scoutedBy === attackerAddress) return true;
      if (attackerWarband && entry.warbandId === attackerWarband) return true;
      return false;
    });
  }

  private hasWarbandRallySupport(attackerAddress: string, targetQ: number, targetR: number): boolean {
    const attacker = this.lords[attackerAddress];
    if (!attacker?.warbandId) return false;
    return this.tiles.some((t) => {
      if (!t.owner || t.owner === attackerAddress) return false;
      const ownerLord = this.lords[t.owner];
      if (!ownerLord || ownerLord.warbandId !== attacker.warbandId) return false;
      return hexDistance(t.q, t.r, targetQ, targetR) <= 1;
    });
  }

  getLatestDrand(): DrandPulse {
    return this.latestDrand;
  }

  getEventsSince(sinceId: number): GameEvent[] {
    return this.events.filter((e) => e.id > sinceId);
  }

  getProofById(proofId: string): ProofReceipt | undefined {
    return this.proofs.find((p) => p.id === proofId);
  }

  getRelicById(tokenId: number): RelicNFT | undefined {
    return this.relics.find((r) => r.tokenId === tokenId);
  }

  markRelicMintedOnChain(tokenId: number, txHash: string, onChainTokenId: number): RelicNFT | null {
    const relic = this.relics.find((r) => r.tokenId === tokenId);
    if (!relic) return null;
    relic.onChainTxHash = txHash;
    relic.onChainTokenId = onChainTokenId;
    this.notify();
    return relic;
  }

  private recordUsedMarchCommitment(commitment: string): void {
    this.usedMarchCommitments.add(commitment);
    while (this.usedMarchCommitments.size > 500) {
      const oldest = this.usedMarchCommitments.values().next().value;
      if (oldest === undefined) break;
      this.usedMarchCommitments.delete(oldest);
    }
  }

  recordOnChainTx(params: {
    txHash: string;
    action: string;
    address: string;
    contractId?: string;
    ledger: number;
    explorerUrl: string;
    network?: 'testnet';
    timestamp?: number;
  }): OnChainTxReceipt {
    const receipt: OnChainTxReceipt = {
      id: makeId('tx'),
      txHash: params.txHash,
      network: params.network ?? 'testnet',
      action: params.action,
      address: params.address,
      ...(params.contractId ? { contractId: params.contractId } : {}),
      ledger: params.ledger,
      explorerUrl: params.explorerUrl,
      timestamp: params.timestamp ?? Date.now(),
    };
    this.onChainTxs.push(receipt);
    if (this.onChainTxs.length > MAX_RECENT_ONCHAIN_TXS) {
      this.onChainTxs.splice(0, this.onChainTxs.length - MAX_RECENT_ONCHAIN_TXS);
    }

    const lord = this.lords[params.address];
    const actor = lord?.callsign ?? `${params.address.slice(0, 6)}…`;
    this.emit(
      'onchain_tx_confirmed',
      `${actor} confirmed "${params.action}" on Stellar Testnet (Ledger #${params.ledger}, ${params.txHash.slice(0, 8)}…)`,
      { receipt },
    );
    this.notify();
    return receipt;
  }

  start(): void {
    this.startTicker();
  }

  exportState(): PersistedRealmState {
    return {
      version: 1,
      realmId: this.realmId,
      name: this.name,
      gridSize: this.gridSize,
      speedMultiplier: this.speedMultiplier,
      bondCost: this.bondCost,
      riftTierBias: this.riftTierBias,
      stakesLabel: this.stakesLabel,
      maxActiveRifts: this.maxActiveRifts,
      crownTargetEssence: this.crownTargetEssence,
      crownWinner: this.crownWinner,
      seasonNumber: this.seasonNumber,
      pace: this.rules.id,
      seasonStartedAt: this.seasonStartedAt,
      seasonEndsAt: this.seasonEndsAt,
      pastWinners: this.pastWinners,
      inboxes: Object.fromEntries(this.inboxes),
      cooldowns: {
        gold: Object.fromEntries(this.goldRemainder),
        scoutSlash: Object.fromEntries(this.lastScoutSlashAt),
        rebirth: Object.fromEntries(this.lastRebirthAt),
        warband: Object.fromEntries(this.lastWarbandSwitchAt),
        broadcast: this.lastBroadcastByLord,
      },
      latestDrand: this.latestDrand,
      activeCataclysm: this.activeCataclysm,
      tiles: this.tiles,
      rifts: this.rifts,
      marches: this.marches,
      scouts: this.scouts,
      lords: this.lords,
      relics: this.relics,
      warbands: this.warbands,
      treaties: this.treaties,
      bounties: this.bounties,
      pinnedIntel: this.pinnedIntel,
      ...({
        beacons: this.beacons.filter((b) => b.expiresAt > Date.now()),
        exposedHexes: this.exposedHexes.filter((e) => e.expiresAt > Date.now()),
      } as object),
      recentEvents: this.events,
      recentProofs: this.proofs,
      recentOnChainTxs: this.onChainTxs,
      nextEventId: this.nextEventId,
      nextDeedTokenId: this.nextDeedTokenId,
      nextRelicTokenId: this.nextRelicTokenId,
      nextRiftSeedCounter: this.nextRiftSeedCounter,
      lastRiftSpawnAt: this.lastRiftSpawnAt,
      lastDrandRefreshAt: this.lastDrandRefreshAt,
      collapseNotified: Array.from(this.collapseNotified),
      usedMarchCommitments: Array.from(this.usedMarchCommitments).slice(-500),
      riftEssenceRemainder: Object.fromEntries(this.riftEssenceRemainder),
      tileEssenceRemainder: Object.fromEntries(this.tileEssenceRemainder),
      rollSecrets: Object.fromEntries(this.rollSecrets),
      exploredByLord: Object.fromEntries(
        Array.from(this.exploredByLord.entries()).map(([addr, keys]) => [addr, Array.from(keys)]),
      ),
    };
  }

  importState(saved: PersistedRealmState): void {
    preloadAllVkeys();
    const clone = <T>(val: T): T => JSON.parse(JSON.stringify(val)) as T;

    this.crownWinner = saved.crownWinner ? clone(saved.crownWinner) : null;
    this.seasonNumber = typeof saved.seasonNumber === 'number' ? saved.seasonNumber : 1;
    this.startSeasonClock(saved.seasonStartedAt);
    if (saved.seasonEndsAt !== undefined) this.seasonEndsAt = saved.seasonEndsAt;
    this.pastWinners = clone(saved.pastWinners ?? []);
    this.inboxes = new Map(Object.entries(clone(saved.inboxes ?? {})));
    this.goldRemainder = new Map(Object.entries(saved.cooldowns?.gold ?? {}));
    this.lastScoutSlashAt = new Map(Object.entries(saved.cooldowns?.scoutSlash ?? {}));
    this.lastRebirthAt = new Map(Object.entries(saved.cooldowns?.rebirth ?? {}));
    this.lastWarbandSwitchAt = new Map(Object.entries(saved.cooldowns?.warband ?? {}));
    this.lastBroadcastByLord = { ...(saved.cooldowns?.broadcast ?? {}) };
    if (saved.latestDrand) {
      this.latestDrand = clone(saved.latestDrand);
    }
    this.activeCataclysm = saved.activeCataclysm ? clone(saved.activeCataclysm) : null;
    this.tiles = Array.isArray(saved.tiles) ? clone(saved.tiles) : [];
    const rawRifts = Array.isArray(saved.rifts) ? clone(saved.rifts) : [];
    const activeLoaded = rawRifts.filter((rf) => rf.status !== 'collapsed');
    const collapsedLoaded = rawRifts.filter((rf) => rf.status === 'collapsed').slice(-6);
    this.rifts = [...activeLoaded, ...collapsedLoaded];
    this.marches = Array.isArray(saved.marches) ? clone(saved.marches) : [];
    this.scouts = Array.isArray(saved.scouts) ? clone(saved.scouts) : [];
    this.lords = saved.lords ? clone(saved.lords) : {};
    this.relics = Array.isArray(saved.relics) ? clone(saved.relics) : [];
    this.warbands = Array.isArray(saved.warbands) ? clone(saved.warbands) : [];
    this.treaties = Array.isArray(saved.treaties) ? clone(saved.treaties) : [];
    this.bounties = Array.isArray(saved.bounties) ? clone(saved.bounties) : [];
    const savedExtra = saved as PersistedRealmState & {
      beacons?: TacticalBeacon[];
      exposedHexes?: ExposedHex[];
    };
    const now = Date.now();
    this.beacons = Array.isArray(savedExtra.beacons)
      ? clone(savedExtra.beacons).filter(
          (b) => b && typeof b.expiresAt === 'number' && b.expiresAt > now,
        )
      : [];
    this.exposedHexes = Array.isArray(savedExtra.exposedHexes)
      ? clone(savedExtra.exposedHexes).filter(
          (e) => e && typeof e.expiresAt === 'number' && e.expiresAt > now,
        )
      : [];
    this.pinnedIntel = Array.isArray(saved.pinnedIntel) ? clone(saved.pinnedIntel) : [];
    this.events = Array.isArray(saved.recentEvents) ? clone(saved.recentEvents) : [];
    this.proofs = Array.isArray(saved.recentProofs) ? clone(saved.recentProofs) : [];
    this.onChainTxs = Array.isArray(saved.recentOnChainTxs) ? clone(saved.recentOnChainTxs) : [];

    this.nextEventId = typeof saved.nextEventId === 'number' ? saved.nextEventId : this.events.length + 1;
    this.nextDeedTokenId =
      typeof saved.nextDeedTokenId === 'number' ? saved.nextDeedTokenId : this.realmId * 1000 + 1;
    this.nextRelicTokenId =
      typeof saved.nextRelicTokenId === 'number' ? saved.nextRelicTokenId : this.realmId * 5000 + 1;
    this.nextRiftSeedCounter =
      typeof saved.nextRiftSeedCounter === 'number' ? saved.nextRiftSeedCounter : 1;
    this.lastRiftSpawnAt = typeof saved.lastRiftSpawnAt === 'number' ? saved.lastRiftSpawnAt : Date.now();
    this.lastDrandRefreshAt =
      typeof saved.lastDrandRefreshAt === 'number' ? saved.lastDrandRefreshAt : Date.now();
    this.collapseNotified = new Set(Array.isArray(saved.collapseNotified) ? saved.collapseNotified : []);
    this.usedMarchCommitments = new Set(
      Array.isArray(saved.usedMarchCommitments) ? saved.usedMarchCommitments.slice(-500) : [],
    );
    this.riftEssenceRemainder = new Map(
      saved.riftEssenceRemainder && typeof saved.riftEssenceRemainder === 'object'
        ? Object.entries(saved.riftEssenceRemainder).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
        : [],
    );
    this.tileEssenceRemainder = new Map(
      saved.tileEssenceRemainder && typeof saved.tileEssenceRemainder === 'object'
        ? Object.entries(saved.tileEssenceRemainder).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
        : [],
    );
    this.rollSecrets = new Map(
      saved.rollSecrets && typeof saved.rollSecrets === 'object' ? Object.entries(saved.rollSecrets) : [],
    );
    for (const march of this.marches) {
      if (march.marchCommitment) {
        this.recordUsedMarchCommitment(march.marchCommitment);
      }
    }
    this.exploredByLord = new Map();
    if (saved.exploredByLord && typeof saved.exploredByLord === 'object') {
      for (const [addr, keys] of Object.entries(saved.exploredByLord)) {
        if (Array.isArray(keys)) {
          this.exploredByLord.set(
            addr,
            new Set(keys.filter((k): k is string => typeof k === 'string')),
          );
        }
      }
    }
    this.lastExploreAt.clear();
    for (const tile of this.tiles) {
      if (tile.owner) {
        this.revealVisionAround(tile.owner, tile.q, tile.r, getTileVisionRadius(tile));
      }
    }
    this.stateVersion += 1;
    this.cachedBaseSnapshot = null;
  }

  private checkCrownVictory(address: string): CrownWinner | null {
    if (this.crownWinner) return null;
    const lord = this.lords[address];
    if (!lord) return null;

    const ownedTiles = this.tiles.filter((t) => t.owner === address).length;

    let reason: string | null = null;
    if (lord.essence >= this.crownTargetEssence) {
      reason = `Reached ${lord.essence} Rift Essence (target: ${this.crownTargetEssence})`;
    } else if (ownedTiles >= this.rules.crown.deeds && lord.essence >= this.crownDeedsEssence) {
      reason = `Controlled ${ownedTiles} tiles with ${lord.essence} Rift Essence (${this.rules.crown.deeds}+ tiles & ${this.crownDeedsEssence}+ Essence)`;
    }

    return reason ? this.crown(lord, reason) : null;
  }

  /** The clock ran out: the lord with the most Essence wins, then Deeds, then victories. */
  private endSeasonOnPoints(now: number): boolean {
    if (this.crownWinner || this.seasonEndsAt === null || now < this.seasonEndsAt) return false;
    const deeds = (l: LordProfile) => this.tiles.filter((t) => t.owner === l.address).length;
    const best = Object.values(this.lords).sort(
      (a, b) => b.essence - a.essence || deeds(b) - deeds(a) || b.victories - a.victories,
    )[0];
    if (!best) {
      this.startSeasonClock(now); // nobody played: keep the shard open
    } else {
      this.crown(best, `Led with ${best.essence} Rift Essence when the season ended`);
    }
    return true;
  }

  private crown(lord: LordProfile, reason: string): CrownWinner {
    const address = lord.address;
    const ownedTiles = this.tiles.filter((t) => t.owner === address).length;
    const relicCount = this.relics.filter((r) => r.owner === address).length;

    const winner: CrownWinner = {
      address,
      callsign: lord.callsign,
      essence: lord.essence,
      tiles: ownedTiles,
      relics: relicCount,
      victories: lord.victories,
      crownedAt: Date.now(),
      drandRound: this.latestDrand.round,
      reason,
    };
    this.crownWinner = winner;
    this.emit(
      'shard_crowned',
      `${lord.callsign} claimed the Shard Crown in Season ${this.seasonNumber}! (${reason})`,
      { winner, seasonNumber: this.seasonNumber },
    );
    return winner;
  }

  async resetSeason() {
    if (!this.crownWinner) {
      throw new ActionError('Season can only be reset after a Lord claims the Shard Crown', 403);
    }
    this.latestDrand = await fetchLatestDrandPulse(true);
    this.lastDrandRefreshAt = Date.now();
    this.pastWinners = [{ ...this.crownWinner, seasonNumber: this.seasonNumber }, ...this.pastWinners].slice(0, 20);
    this.seasonNumber += 1;
    this.crownWinner = null;
    this.inboxes.clear();
    this.rifts = [];
    this.marches = [];
    this.scouts = [];
    this.lords = {};
    this.relics = [];
    this.warbands = [];
    this.treaties = [];
    this.bounties = [];
    this.beacons = [];
    this.exposedHexes = [];
    this.lastBroadcastByLord = {};
    this.pinnedIntel = [];
    this.proofs = [];
    this.collapseNotified.clear();
    this.usedMarchCommitments.clear();
    this.riftEssenceRemainder.clear();
    this.tileEssenceRemainder.clear();
    this.goldRemainder.clear();
    this.lastScoutSlashAt.clear();
    this.rollSecrets.clear();
    this.lastRebirthAt.clear();
    this.lastWarbandSwitchAt.clear();
    this.exploredByLord.clear();
    this.lastExploreAt.clear();
    this.lastManualRiftSpawnAt = 0;
    this.nextRiftSeedCounter = 1;

    this.startSeasonClock();
    this.generateRealm();
    this.rotateCataclysm(this.latestDrand);
    this.spawnStarterRifts();

    this.emit(
      'season_reset',
      `Season ${this.seasonNumber} began on ${this.name}! Fresh terrain & starter Rifts seeded from ${this.latestDrand.source} round #${this.latestDrand.round}.`,
      {
        realmId: this.realmId,
        seasonNumber: this.seasonNumber,
        drandRound: this.latestDrand.round,
        drandSource: this.latestDrand.source,
        activeRifts: this.rifts.length,
      },
    );
    this.notify();

    return {
      ok: true,
      seasonNumber: this.seasonNumber,
      drandRound: this.latestDrand.round,
      snapshot: this.getSnapshot(),
    };
  }

  getSummary(): RealmSummary & { softCap: number; isCrowded: boolean } {
    const lordCount = Object.keys(this.lords).length;
    return {
      realmId: this.realmId,
      name: this.name,
      gridSize: this.gridSize,
      speedMultiplier: this.speedMultiplier,
      stakesLabel: this.stakesLabel,
      lordCount,
      softCap: SHARD_SOFT_CAP,
      isCrowded: lordCount >= SHARD_SOFT_CAP,
      ownedTileCount: this.tiles.filter((t) => t.owner !== null).length,
      totalTiles: this.tiles.length,
      activeRiftCount: this.rifts.filter((rf) => rf.status !== 'collapsed').length,
      pace: this.rules.id,
      seasonEndsAt: this.seasonEndsAt,
    };
  }

  getSnapshot(): RealmSnapshot {
    const now = Date.now();
    const hasExpiredBeacon = this.beacons.some((b) => b.expiresAt <= now);
    const hasExpiredExposed = this.exposedHexes.some((e) => e.expiresAt <= now);
    if (
      this.cachedBaseSnapshot &&
      this.cachedSnapshotVersion === this.stateVersion &&
      !hasExpiredBeacon &&
      !hasExpiredExposed
    ) {
      return this.cachedBaseSnapshot;
    }
    if (hasExpiredBeacon) {
      this.beacons = this.beacons.filter((b) => b.expiresAt > now);
    }
    if (hasExpiredExposed) {
      this.exposedHexes = this.exposedHexes.filter((e) => e.expiresAt > now);
    }

    const enrichedLords = computeEnrichedLords({
      lords: this.lords,
      tiles: this.tiles,
      gridSize: this.gridSize,
      yieldMultiplier: this.yieldMultiplier,
      activeCataclysm: this.activeCataclysm,
      relics: this.relics,
      treaties: this.treaties,
      now,
      scanRegenScale: this.rules.scanRegenScale,
    });

    const snapshot: RealmSnapshot = {
      realmId: this.realmId,
      name: this.name,
      gridSize: this.gridSize,
      speedMultiplier: this.speedMultiplier,
      stakesLabel: this.stakesLabel,
      bondCost: this.bondCost,
      maxActiveRifts: this.getEffectiveMaxActiveRifts(),
      crownTargetEssence: this.crownTargetEssence,
      crownDeedsTarget: this.rules.crown.deeds,
      crownDeedsEssenceTarget: this.crownDeedsEssence,
      crownWinner: this.crownWinner,
      pastWinners: this.pastWinners,
      seasonNumber: this.seasonNumber,
      pace: this.rules.id,
      yieldMultiplier: this.yieldMultiplier,
      seasonStartedAt: this.seasonStartedAt,
      seasonEndsAt: this.seasonEndsAt,
      serverTime: now,
      latestDrand: this.latestDrand,
      activeCataclysm: this.activeCataclysm,
      tiles: this.tiles,
      rifts: this.rifts,
      marches: this.marches,
      scouts: this.scouts,
      lords: enrichedLords,
      relics: this.relics,
      warbands: this.warbands,
      treaties: this.treaties,
      bounties: this.bounties,
      recentEvents: this.events.slice(-40),
      recentProofs: this.proofs.slice(-25),
      pinnedIntel: this.pinnedIntel,
      beacons: this.beacons.slice(),
      exposedHexes: this.exposedHexes.slice(),
      recentOnChainTxs: this.onChainTxs.slice(-30),
      deployedContracts: loadDeployedContracts('testnet'),
      futurenetContracts: loadDeployedContracts('futurenet'),
      standards: {
        network: 'Stellar Protocol 25 / Soroban',
        tokenStandard: 'SEP-41',
        nftStandard: 'SEP-50 (OpenZeppelin stellar-tokens)',
        zkStack: 'Protocol 25 BN254 Groth16 + Poseidon (CAP-74/75)',
        randomnessStack: 'CAP-59 BLS12-381 drand quicknet',
      },
    };

    this.cachedBaseSnapshot = snapshot;
    this.cachedSnapshotVersion = this.stateVersion;
    return snapshot;
  }

  hasCrownWinner(): boolean {
    return this.crownWinner !== null;
  }

  getExploredKeys(address: string): Set<string> {
    return this.exploredByLord.get(address) ?? new Set<string>();
  }

  private revealVisionAround(address: string, q: number, r: number, radius: number): void {
    if (!address) return;
    let set = this.exploredByLord.get(address);
    if (!set) {
      set = new Set<string>();
      this.exploredByLord.set(address, set);
    }
    for (const tile of this.tiles) {
      if (hexDistance(tile.q, tile.r, q, r) <= radius) {
        set.add(coordKey(tile.q, tile.r));
      }
    }
  }

  /** What one lord may see. Without an address this is the spectator view, never the whole map. */
  getSnapshotForViewer(
    viewerAddress?: string | null,
    options?: { sparse?: boolean; maxPublicLords?: number },
  ): RealmSnapshot {
    const snapshot = this.getSnapshot();
    return {
      ...projectSnapshotForViewer(snapshot, viewerAddress, this.exploredByLord, options),
      inbox: (viewerAddress && this.inboxes.get(viewerAddress)) || [],
    };
  }

  getEventsForViewer(sinceId: number, viewer?: string | null): GameEvent[] {
    const recent = this.getEventsSince(sinceId);
    const viewerAddress = viewer || SPECTATOR;
    const snapshot = this.getSnapshot();
    const warbandMembers = getWarbandMemberSet(snapshot, viewerAddress);
    const activeVision = computeActiveVisionSet(snapshot.tiles, viewerAddress, warbandMembers);
    const exploredWithWarband = this.getExploredKeysWithWarband(viewerAddress);
    return filterEventsForViewer(
      recent,
      viewerAddress,
      activeVision,
      exploredWithWarband,
      warbandMembers,
    );
  }

  getLadderEntries(): LadderEntry[] {
    const ownedCountByLord = new Map<string, number>();
    for (const tile of this.tiles) {
      if (tile.owner) {
        ownedCountByLord.set(tile.owner, (ownedCountByLord.get(tile.owner) ?? 0) + 1);
      }
    }
    const relicCountByLord = new Map<string, number>();
    for (const relic of this.relics) {
      relicCountByLord.set(relic.owner, (relicCountByLord.get(relic.owner) ?? 0) + 1);
    }
    const crownAddr = this.crownWinner?.address ?? null;
    const entries: LadderEntry[] = [];
    for (const lord of Object.values(this.lords)) {
      entries.push({
        address: lord.address,
        callsign: lord.callsign,
        isAgent: lord.isAgent,
        color: lord.color,
        essence: lord.essence,
        tiles: ownedCountByLord.get(lord.address) ?? 0,
        relics: relicCountByLord.get(lord.address) ?? 0,
        victories: lord.victories,
        riftsClaimed: lord.riftsClaimed,
        oathbreaker: lord.oathbreaker,
        crownWins:
          this.pastWinners.filter((w) => w.address === lord.address).length + (crownAddr === lord.address ? 1 : 0),
        realmId: this.realmId,
        realmName: this.name,
        joinedAt: lord.joinedAt,
      });
    }
    return entries;
  }

  getPaginatedLords(search = '', limit = 25, offset = 0, viewer: string | null = null): PaginatedLordsResult {
    const safeLimit = Math.max(1, Math.min(100, Number.isFinite(limit) ? Math.floor(limit) : 25));
    const safeOffset = Math.max(0, Number.isFinite(offset) ? Math.floor(offset) : 0);
    const needle = search.trim().toLowerCase();
    const base = this.getSnapshot();
    const tilesByLord = new Map<string, number>();
    for (const tile of this.tiles) {
      if (tile.owner) {
        tilesByLord.set(tile.owner, (tilesByLord.get(tile.owner) ?? 0) + 1);
      }
    }
    const allies = viewer ? getWarbandMemberSet(base, viewer) : new Set<string>();
    const all = Object.values(base.lords).map((l) => ({
      ...(allies.has(l.address) ? l : redactRivalProfile(l)),
      tiles: tilesByLord.get(l.address) ?? 0,
    }));
    const filtered = needle
      ? all.filter(
          (l) =>
            l.callsign.toLowerCase().includes(needle) ||
            l.address.toLowerCase().includes(needle),
        )
      : all;
    filtered.sort((a, b) => {
      if (b.essence !== a.essence) return b.essence - a.essence;
      return b.victories - a.victories;
    });
    return {
      lords: filtered.slice(safeOffset, safeOffset + safeLimit),
      total: filtered.length,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  // ==========================================================================
  // Mechanical World Ticker (Runs every 2 seconds — Zero fake NPC Lords)
  // ==========================================================================

  private async tick(): Promise<void> {
    if (this.tickInFlight) return;
    this.tickInFlight = true;
    try {
      const now = Date.now();
      let mutated = false;

      // Periodically refresh real drand pulse (every ~12s without stalling ticks)
      if (now - this.lastDrandRefreshAt >= 12_000) {
        this.lastDrandRefreshAt = now;
        const nextDrand = await fetchLatestDrandPulse(true);
        if (nextDrand.round !== this.latestDrand.round || nextDrand.randomness !== this.latestDrand.randomness) {
          this.latestDrand = nextDrand;
          mutated = true;
        }
      }

      if (this.endSeasonOnPoints(now)) mutated = true;

      // 0. Regenerate Dark Forest Scan Energy for lords below max
      for (const lord of Object.values(this.lords)) {
        const maxEnergy = lord.maxScanEnergy ?? MAX_SCAN_ENERGY;
        if (typeof lord.scanEnergy !== 'number' || lord.scanEnergy < maxEnergy) {
          const synced = this.syncScanEnergy(lord, now);
          if (synced.changed) {
            mutated = true;
          }
        }
      }

      // 0b. Prune expired realm-wide exposed hexes
      if (this.exposedHexes.length > 0) {
        const prevExposedCount = this.exposedHexes.length;
        this.exposedHexes = this.exposedHexes.filter((e) => e.expiresAt > now);
        if (this.exposedHexes.length !== prevExposedCount) {
          mutated = true;
        }
      }

      // 1. Complete finished recruitQueue orders
      for (const tile of this.tiles) {
        if (tile.recruitQueue.length === 0) continue;
        const remaining: RecruitOrder[] = [];
        for (const order of tile.recruitQueue) {
          if (order.completesAt <= now) {
            tile.reserveUnits += order.count;
            mutated = true;
            this.emit(
              'recruit_completed',
              `${order.count} recruit${order.count === 1 ? '' : 's'} finished training at (${tile.q},${tile.r})`,
              { q: tile.q, r: tile.r, owner: tile.owner, unit: order.unit, count: order.count, reserveUnits: tile.reserveUnits },
            );
          } else {
            remaining.push(order);
          }
        }
        tile.recruitQueue = remaining;
      }

      // 2. Rift transitions, Essence accrual, Mechanical Rift Guardian Surges & Collapse
      for (const rift of this.rifts) {
        if (rift.status === 'collapsed') continue;

        if (rift.status === 'telegraph' && now >= rift.opensAt) {
          rift.status = 'open';
          mutated = true;
          this.emit(
            'rift_opened',
            `Rift Dungeon "${rift.name}" (Tier ${rift.tier}) tore open at (${rift.q},${rift.r})!`,
            { riftId: rift.id, q: rift.q, r: rift.r, tier: rift.tier },
          );
        }

        if (rift.status === 'open' && now >= rift.collapsesAt) {
          rift.status = 'collapsed';
          this.riftEssenceRemainder.delete(rift.id);
          this.refundBreakRiftBounties(rift, 'rift_expired');
          mutated = true;
          this.emit(
            'rift_expired',
            `Unclaimed Rift "${rift.name}" at (${rift.q},${rift.r}) collapsed into the void.`,
            { riftId: rift.id, q: rift.q, r: rift.r },
          );
          continue;
        }

        if (rift.status === 'claimed' && rift.claimer) {
          const tile = this.getTile(rift.q, rift.r);

          if (!this.crownWinner) {
            // 15 Essence per tier per game minute, measured by the clock so a slow tick loses nothing.
            const until = Math.min(now, rift.collapsesAt);
            const gameMinutes = Math.max(0, until - (rift.accruedAt ?? rift.claimedAt ?? now)) / this.t(60_000);
            rift.accruedAt = until;
            let essenceGain = 15 * gameMinutes * rift.tier * this.yieldMultiplier;
            if (tile.biome === 'marsh') essenceGain *= 1.25;
            if (this.activeCataclysm?.kind === 'rift_tempest') essenceGain *= 1.3;
            const cap = RIFT_ESSENCE_CAPS[rift.tier];
            if (rift.accumulatedEssence < cap) {
              const prevRem = this.riftEssenceRemainder.get(rift.id) ?? 0;
              const totalAcc = prevRem + essenceGain;
              const whole = Math.floor(totalAcc);
              const rem = totalAcc - whole;
              const add = Math.min(whole, cap - rift.accumulatedEssence);
              if (add > 0) {
                rift.accumulatedEssence += add;
                mutated = true;
              }
              this.riftEssenceRemainder.set(rift.id, rift.accumulatedEssence >= cap ? 0 : rem);
            } else {
              this.riftEssenceRemainder.set(rift.id, 0);
            }

            // Periodic mechanical Rift Guardian Surge testing the claimer's stationed defense!
            if (now >= rift.nextSurgeAt && now < rift.collapsesAt) {
              rift.surgeCount += 1;
              rift.nextSurgeAt = now + this.t(RIFT_SURGE_INTERVAL_MS);
              mutated = true;
              const claimerLord = this.lords[rift.claimer];
              const requiredReserve = rift.tier * 3;
              const defended =
                (tile.owner === rift.claimer && tile.reserveUnits >= requiredReserve) ||
                rift.claimerThreatTier >= rift.tier;

              if (defended) {
                const rewardGold = Math.round(SURGE_REWARD.gold * rift.tier * this.yieldMultiplier);
                const rewardEssence = Math.round(SURGE_REWARD.essence * rift.tier * this.yieldMultiplier);
                if (claimerLord) {
                  claimerLord.gold += rewardGold;
                  claimerLord.essence += rewardEssence;
                }
                this.emit(
                  'rift_surge',
                  `Rift Surge #${rift.surgeCount} repelled at "${rift.name}" (${rift.q},${rift.r})! ${claimerLord?.callsign ?? rift.claimer.slice(0, 6)} earned +${rewardGold} Gold & +${rewardEssence} Essence.`,
                  {
                    riftId: rift.id,
                    q: rift.q,
                    r: rift.r,
                    claimer: rift.claimer,
                    tier: rift.tier,
                    surgeCount: rift.surgeCount,
                    repelled: true,
                    rewardGold,
                    rewardEssence,
                    essencePenalty: 0,
                    unitLoss: 0,
                    reserveUnits: tile.reserveUnits,
                    claimerThreatTier: rift.claimerThreatTier,
                  },
                );
                if (claimerLord) {
                  this.checkCrownVictory(claimerLord.address);
                }
              } else {
                const essencePenalty = Math.min(15, rift.accumulatedEssence);
                rift.accumulatedEssence = Math.max(0, rift.accumulatedEssence - 15);
                const rawUnitLoss = Math.min(2, Math.max(1, rift.tier - 1));
                const newReserve = Math.max(1, tile.reserveUnits - rawUnitLoss);
                const unitLoss = Math.max(0, tile.reserveUnits - newReserve);
                tile.reserveUnits = newReserve;
                this.emit(
                  'rift_surge',
                  `Warning: Rift Surge #${rift.surgeCount} breached undefended "${rift.name}" at (${rift.q},${rift.r})! -${essencePenalty} accumulated Essence & -${unitLoss} unit${unitLoss === 1 ? '' : 's'} (need ${requiredReserve}+ reserve or Threat Tier ${rift.tier}+).`,
                  {
                    riftId: rift.id,
                    q: rift.q,
                    r: rift.r,
                    claimer: rift.claimer,
                    tier: rift.tier,
                    surgeCount: rift.surgeCount,
                    repelled: false,
                    rewardGold: 0,
                    rewardEssence: 0,
                    essencePenalty,
                    unitLoss,
                    reserveUnits: tile.reserveUnits,
                    claimerThreatTier: rift.claimerThreatTier,
                  },
                );
              }
            }
          }

          // Flag collapse readiness when collapsesAt is reached
          if (now >= rift.collapsesAt) {
            if (!this.collapseNotified.has(rift.id)) {
              this.collapseNotified.add(rift.id);
              mutated = true;
              this.emit(
                'rift_collapse_ready',
                `Rift "${rift.name}" at (${rift.q},${rift.r}) reached critical collapse! Claimer can extract full Relic NFT & Essence burst.`,
                { riftId: rift.id, q: rift.q, r: rift.r, claimer: rift.claimer },
              );
            } else if (now >= rift.collapsesAt + this.t(30_000)) {
              // Auto-settle after 30s grace so collapsed rifts free up map slots
              this.settleRiftCollapseInternal(rift, rift.claimer, false);
              mutated = true;
            }
          }
        }
      }

      // Keep all active Rifts plus at most the 6 most recent collapsed Rifts so snapshots stay bounded
      const activeRiftsList = this.rifts.filter((rf) => rf.status !== 'collapsed');
      if (this.rifts.length - activeRiftsList.length > 6) {
        const recentCollapsed = this.rifts.filter((rf) => rf.status === 'collapsed').slice(-6);
        this.rifts = [...activeRiftsList, ...recentCollapsed];
        mutated = true;
      }

      // 3. Mechanical Rift Spawner (~45s, dynamically scaled with active Keep count)
      const effectiveMaxRifts = this.getEffectiveMaxActiveRifts();
      const activeRiftsCount = activeRiftsList.length;
      if (activeRiftsCount < effectiveMaxRifts && now - this.lastRiftSpawnAt >= this.t(RIFT_SPAWN_INTERVAL_MS)) {
        this.lastRiftSpawnAt = now;
        const spawned = this.spawnMechanicalRift({
          pulse: this.latestDrand,
          immediateOpen: false,
          telegraphMs: this.t(15_000),
        });
        if (spawned) {
          mutated = true;
        }
      }

      // 4. Mechanical World Cataclysm rotation (~90s)
      if (!this.activeCataclysm || now >= this.activeCataclysm.endsAt) {
        this.rotateCataclysm(this.latestDrand);
        mutated = true;
      }

      // 5. Auto-expire overdue ScoutRequests
      for (const scout of this.scouts) {
        if (scout.status === 'pending' && now >= scout.deadlineAt) {
          scout.status = 'timed_out';
          mutated = true;
          const attacker = this.lords[scout.attacker];
          const defender = this.lords[scout.defender];
          if (attacker) {
            attacker.gold += scout.fee;
          }
          let penalty = 0;
          const lastSlash = this.lastScoutSlashAt.get(scout.defender) ?? 0;
          if (defender && defender.gold > 0 && now - lastSlash >= this.t(SCOUT_SLASH_COOLDOWN_MS)) {
            this.lastScoutSlashAt.set(scout.defender, now);
            penalty = Math.min(10, defender.gold);
            defender.gold -= penalty;
            if (attacker) attacker.gold += penalty;
          }
          this.emit(
            'scout_timed_out',
            `Scout request #${scout.id} on (${scout.q},${scout.r}) timed out! Defender slashed ${penalty} Gold & attacker refunded ${scout.fee} Gold.`,
            { requestId: scout.id, q: scout.q, r: scout.r, penalty },
          );
        }
      }

      // 6. Auto-resolve overdue awaiting_defender_reveal marches (anti-griefing timeout slash)
      for (const march of this.marches) {
        if (
          march.status === 'awaiting_defender_reveal' &&
          march.revealDeadlineAt !== null &&
          now >= march.revealDeadlineAt
        ) {
          try {
            await this.resolveBattle({
              address: march.attacker,
              marchId: march.id,
            });
            mutated = true;
          } catch {
            // Ignore if already settled concurrently
          }
        }
      }

      if (this.recallStaleMarches(now)) mutated = true;

      // 7. Auto-expire overdue StakedTreaties
      for (const treaty of this.treaties) {
        if (treaty.status === 'pending' && now >= treaty.expiresAt) {
          treaty.status = 'expired';
          mutated = true;
          const a = this.lords[treaty.lordA];
          if (a) {
            const ret = Math.min(a.bondedGold, treaty.bondEach);
            a.bondedGold -= ret;
            a.gold += ret;
          }
          this.emit('treaty_expired', `Pending Staked Treaty ${treaty.id} expired; proposer bond returned.`, {
            treatyId: treaty.id,
          });
        } else if (treaty.status === 'active' && now >= treaty.expiresAt) {
          treaty.status = 'expired';
          mutated = true;
          const a = this.lords[treaty.lordA];
          const b = this.lords[treaty.lordB];
          if (a) {
            const ret = Math.min(a.bondedGold, treaty.bondEach);
            a.bondedGold -= ret;
            a.gold += ret;
          }
          if (b) {
            const ret = Math.min(b.bondedGold, treaty.bondEach);
            b.bondedGold -= ret;
            b.gold += ret;
          }
          this.emit('treaty_expired', `Staked Treaty ${treaty.id} expired peacefully; bonds returned.`, {
            treatyId: treaty.id,
          });
        }
      }

      // 8. Prune resolved/expired history records older than 5 minutes to keep snapshots lean
      const prevMarchLen = this.marches.length;
      this.marches = this.marches.filter(
        (m) =>
          m.status === 'marching' ||
          m.status === 'awaiting_defender_reveal' ||
          now - (m.revealDeadlineAt ?? m.etaAt ?? m.launchedAt) < this.rules.historyMs,
      );
      if (this.marches.length !== prevMarchLen) mutated = true;

      if (this.rollSecrets.size > 0) {
        const live = new Set<string>();
        for (const m of this.marches) {
          if (m.status === 'marching' || m.status === 'awaiting_defender_reveal') live.add(m.id);
        }
        for (const rf of this.rifts) {
          if (rf.status === 'claimed') live.add(`delve:${rf.id}`).add(`relic:${rf.id}`);
        }
        for (const id of this.rollSecrets.keys()) {
          if (!live.has(id)) this.rollSecrets.delete(id);
        }
      }

      const prevScoutLen = this.scouts.length;
      this.scouts = this.scouts.filter(
        (s) => s.status === 'pending' || now - s.deadlineAt < this.rules.historyMs,
      );
      if (this.scouts.length !== prevScoutLen) mutated = true;

      const prevTreatyLen = this.treaties.length;
      this.treaties = this.treaties.filter(
        (t) =>
          t.status === 'pending' ||
          t.status === 'active' ||
          now - t.expiresAt < this.rules.historyMs,
      );
      if (this.treaties.length !== prevTreatyLen) mutated = true;

      const prevBountyLen = this.bounties.length;
      this.bounties = this.bounties.filter(
        (b) => b.status === 'open' || now - b.createdAt < this.rules.historyMs,
      );
      if (this.bounties.length !== prevBountyLen) mutated = true;

      const prevBeaconLen = this.beacons.length;
      this.beacons = this.beacons.filter((b) => b.expiresAt > now);
      if (this.beacons.length !== prevBeaconLen) mutated = true;

      if (mutated) {
        this.notify(true);
      } else if (now - this.lastHeartbeatBroadcastAt >= HEARTBEAT_BROADCAST_MS) {
        this.notify(false);
      }
    } finally {
      this.tickInFlight = false;
    }
  }

  private rotateCataclysm(pulse: DrandPulse): void {
    const now = Date.now();
    const idx = deterministicByte(pulse.randomness, Math.floor(now / 1000) % 24) % CATACLYSM_CATALOG.length;
    const picked = CATACLYSM_CATALOG[idx];
    this.activeCataclysm = {
      id: makeId('cata'),
      kind: picked.kind,
      name: picked.name,
      desc: picked.desc,
      drandRound: pulse.round,
      startedAt: now,
      endsAt: now + this.t(CATACLYSM_ROTATE_MS),
    };
    this.emit('cataclysm_rotated', `World Cataclysm: ${picked.name} — ${picked.desc}`, {
      cataclysm: this.activeCataclysm,
    });
  }

  private spawnMechanicalRift(opts: {
    pulse: DrandPulse;
    tierOverride?: RiftTier;
    immediateOpen?: boolean;
    telegraphMs?: number;
  }): RiftDungeon | null {
    const seedCounter = this.nextRiftSeedCounter++;
    const rift = createMechanicalRift({
      tiles: this.tiles,
      rifts: this.rifts,
      lords: this.lords,
      gridSize: this.gridSize,
      realmId: this.realmId,
      seasonNumber: this.seasonNumber,
      riftTierBias: this.riftTierBias,
      seedCounter,
      pulse: opts.pulse,
      tierOverride: opts.tierOverride,
      immediateOpen: opts.immediateOpen,
      telegraphMs: opts.telegraphMs,
      timeScale: this.rules.timeScale,
    });
    if (!rift) {
      return null;
    }

    this.rifts.push(rift);
    this.emit(
      'rift_spawned',
      `${Boolean(opts.immediateOpen) ? 'Open' : 'Telegraphed'} Tier ${rift.tier} Rift "${rift.name}" spawned at (${rift.q},${rift.r}) [drand #${opts.pulse.round}]`,
      {
        riftId: rift.id,
        q: rift.q,
        r: rift.r,
        tier: rift.tier,
        status: rift.status,
        drandRound: opts.pulse.round,
      },
    );
    return rift;
  }

  private autoClaimMatchingBounties(
    claimer: string,
    kind: Bounty['kind'],
    q: number,
    r: number,
  ): Bounty[] {
    const claimed: Bounty[] = [];
    const claimerLord = this.lords[claimer];
    if (!claimerLord) return claimed;

    for (const bounty of this.bounties) {
      if (
        bounty.status === 'open' &&
        bounty.poster !== claimer &&
        bounty.kind === kind &&
        bounty.targetQ === q &&
        bounty.targetR === r
      ) {
        const posterLord = this.lords[bounty.poster];
        if (posterLord) {
          posterLord.bondedGold = Math.max(0, posterLord.bondedGold - bounty.rewardGold);
        }
        claimerLord.gold += bounty.rewardGold;
        bounty.status = 'claimed';
        bounty.claimedBy = claimer;
        claimed.push(bounty);

        this.emit(
          'bounty_claimed',
          `${claimerLord.callsign} collected ${bounty.rewardGold} Gold bounty (${kind}) at (${q},${r})!`,
          { bountyId: bounty.id, claimer, kind, q, r, rewardGold: bounty.rewardGold },
        );
      }
    }
    return claimed;
  }

  private refundBreakRiftBounties(rift: RiftDungeon, reason: string): number {
    let refundedCount = 0;
    for (const bounty of this.bounties) {
      if (
        bounty.status === 'open' &&
        bounty.kind === 'break_rift' &&
        bounty.targetQ === rift.q &&
        bounty.targetR === rift.r
      ) {
        bounty.status = 'cancelled';
        const poster = this.lords[bounty.poster];
        const refund = poster ? Math.min(poster.bondedGold, bounty.rewardGold) : 0;
        if (poster) {
          poster.bondedGold -= refund;
          poster.gold += refund;
        }
        this.emit(
          'bounty_refunded',
          poster
            ? `Bounty ${bounty.id} (${bounty.rewardGold}g break_rift at (${rift.q},${rift.r})) refunded to ${poster.callsign} (${reason}).`
            : `Bounty ${bounty.id} (${bounty.rewardGold}g break_rift at (${rift.q},${rift.r})) cancelled (${reason}).`,
          {
            bountyId: bounty.id,
            poster: bounty.poster,
            kind: bounty.kind,
            q: rift.q,
            r: rift.r,
            refundGold: refund,
            reason,
          },
        );
        refundedCount += 1;
      }
    }
    return refundedCount;
  }

  private settleRiftCollapseInternal(
    rift: RiftDungeon,
    claimerAddress: string,
    earlyExtract: boolean,
  ): { relic: RelicNFT | null; goldBurst: number; essenceBurst: number } {
    const claimer = this.getLord(claimerAddress);
    const frozen = this.crownWinner !== null;
    const mult = (earlyExtract ? 0.5 : 1.0) * this.yieldMultiplier;
    const goldBurst = frozen ? 0 : Math.round(60 * rift.tier * mult);
    const tierCap = RIFT_ESSENCE_CAPS[rift.tier] ?? 85;
    const rawEssence = Math.round((rift.accumulatedEssence + 20 * rift.tier) * mult);
    const maxCollapseEssence = Math.round(tierCap * (earlyExtract ? 0.5 : 1.0));
    const essenceBurst = frozen ? 0 : Math.min(maxCollapseEssence, rawEssence);

    rift.status = 'collapsed';
    rift.accumulatedEssence = 0;
    this.riftEssenceRemainder.delete(rift.id);

    if (!frozen) {
      claimer.gold += goldBurst;
      claimer.essence += essenceBurst;
    }

    // Early extraction yields 50% Gold & Essence and NO SEP-50 Relic.
    let relic: RelicNFT | null = null;
    if (!earlyExtract) {
      const relicTokenId = this.nextRelicTokenId++;
      const rollIdx = deterministicByte(this.rollFor(`relic:${rift.id}`).hex, 7) % RELIC_CATALOG.length;
      const spec = RELIC_CATALOG[rollIdx];

      const relicBonusBps = rift.relicBonusBps ?? 0;
      relic = {
        tokenId: relicTokenId,
        owner: claimerAddress,
        kind: spec.kind,
        name: spec.name,
        bonusText:
          relicBonusBps > 0
            ? `${spec.bonusText} (+${(relicBonusBps / 100).toFixed(1)}% Empowered)`
            : spec.bonusText,
        powerBonusBps: spec.powerBonusBps + relicBonusBps,
        mintedFromRiftId: rift.id,
        mintedAt: Date.now(),
      };
      this.relics.push(relic);
    }

    this.rollSecrets.delete(`relic:${rift.id}`);
    this.rollSecrets.delete(`delve:${rift.id}`);

    this.refundBreakRiftBounties(rift, 'rift_collapsed');

    const rewardSummary = frozen
      ? 'scores frozen post-Crown'
      : relic
        ? `+${goldBurst} Gold, +${essenceBurst} Essence & SEP-50 Relic "${relic.name}" (#${relic.tokenId})`
        : `+${goldBurst} Gold & +${essenceBurst} Essence (no Relic on early extraction)`;
    this.emit(
      'rift_collapsed',
      `${claimer.callsign} ${earlyExtract ? 'early-extracted' : 'claimed collapse of'} "${rift.name}" (${rewardSummary})!`,
      {
        riftId: rift.id,
        claimer: claimerAddress,
        goldBurst,
        essenceBurst,
        earlyExtract,
        relicTokenId: relic?.tokenId ?? null,
        relicKind: relic?.kind ?? null,
        frozen,
      },
    );

    if (!frozen) {
      this.checkCrownVictory(claimerAddress);
    }
    return { relic, goldBurst, essenceBurst };
  }

  // ==========================================================================
  // Authoritative Action Handlers
  // ==========================================================================

  register(body: {
    address: string;
    callsign?: string;
    isAgent?: boolean;
    color?: string;
  }) {
    const { address } = body;
    if (!isValidStellarAddress(address)) {
      throw new ActionError('address must be a valid Stellar Ed25519 G... public key');
    }

    const existing = this.lords[address];
    if (existing) {
      if (typeof body.callsign === 'string' && body.callsign.trim()) {
        existing.callsign = body.callsign.trim().slice(0, 28);
      }
      if (typeof body.color === 'string' && body.color.trim()) {
        existing.color = body.color.trim();
      }
      if (typeof body.isAgent === 'boolean') {
        existing.isAgent = body.isAgent;
      }
      this.notify();
      return { ok: true, lord: existing, snapshot: this.getSnapshot() };
    }

    const lordIndex = Object.keys(this.lords).length;
    const callsign =
      typeof body.callsign === 'string' && body.callsign.trim()
        ? body.callsign.trim().slice(0, 28)
        : `Lord-${address.slice(0, 6)}`;
    const color =
      typeof body.color === 'string' && body.color.trim()
        ? body.color.trim()
        : LORD_COLORS[lordIndex % LORD_COLORS.length];

    const now = Date.now();
    const lord: EngineLordProfile = {
      address,
      callsign,
      isAgent: Boolean(body.isAgent),
      color,
      gold: STARTER_GOLD,
      essence: 0,
      bondedGold: 0,
      oathbreaker: false,
      warbandId: null,
      victories: 0,
      riftsClaimed: 0,
      joinedAt: now,
      scanEnergy: MAX_SCAN_ENERGY,
      maxScanEnergy: MAX_SCAN_ENERGY,
      scanEnergyUpdatedAt: now,
    };
    this.lords[address] = lord;

    this.emit(
      'lord_registered',
      `${lord.callsign} (${lord.isAgent ? 'External Agent' : 'Human Lord'}) joined with ${STARTER_GOLD} SEP-41 Gold.`,
      { address, callsign: lord.callsign, isAgent: lord.isAgent },
    );
    this.notify();
    return { ok: true, lord, snapshot: this.getSnapshot() };
  }

  async claimStronghold(body: {
    address: string;
    q: number;
    r: number;
    commitment: string;
    threatTier: number;
    proof: unknown;
    publicSignals: unknown;
    provingMs?: number;
  }) {
    const lord = this.getLord(body.address);
    const tile = this.getTile(body.q, body.r);

    // Re-run after proof verification: another request may have landed while it was in flight.
    const assertClaimable = () => {
      if (tile.owner !== null) {
        throw new ActionError(`Tile (${body.q},${body.r}) is already owned`, 409);
      }
      if (this.getActiveRiftAt(body.q, body.r)) {
        throw new ActionError(`Cannot claim a Stronghold on an active Rift tile (${body.q},${body.r})`, 409);
      }
      if (this.tiles.some((t) => t.owner === lord.address && t.isStronghold)) {
        throw new ActionError('Lord already controls a Stronghold', 409);
      }
    };
    assertClaimable();
    const ownsAnyTile = this.tiles.some((t) => t.owner === lord.address);
    let eligibleForRebirthRelief = false;
    if (lord.gold < this.bondCost) {
      if (!ownsAnyTile) {
        const now = Date.now();
        const prevRebirth = this.lastRebirthAt.get(lord.address) ?? 0;
        const rebirthMs = Math.min(this.t(60_000), 60 * 60_000);
        if (now - prevRebirth < rebirthMs) {
          const waitSec = Math.ceil((rebirthMs - (now - prevRebirth)) / 1000);
          throw new ActionError(
            `Insufficient Gold: need ${this.bondCost} Gold bond (Rebirth Relief available in ${formatDuration(waitSec * 1000)})`,
            400,
          );
        }
        eligibleForRebirthRelief = true;
      } else {
        throw new ActionError(`Insufficient Gold: need ${this.bondCost} Gold bond`, 400);
      }
    }

    const { verified, signals } = await verifyGroth16Proof(
      'garrison_commit',
      body.proof,
      body.publicSignals,
    );
    if (!verified || signals.length < 3) {
      throw new ActionError('Invalid BN254 Groth16 garrison_commit proof', 400);
    }

    const provenCommitment = signals[0];
    const provenThreatTier = Number(signals[1]);
    const provenMaxUnits = Number(signals[2]);

    if (provenCommitment !== String(body.commitment)) {
      throw new ActionError('Commitment does not match Groth16 publicSignals[0]', 400);
    }
    if (body.threatTier !== undefined && Number(body.threatTier) !== provenThreatTier) {
      throw new ActionError('threatTier does not match Groth16 publicSignals[1]', 400);
    }
    if (provenMaxUnits > 10) {
      throw new ActionError(`Stronghold starter reserve is 10 units; proof maxTotalUnits=${provenMaxUnits} exceeds cap`, 400);
    }
    assertClaimable();
    if (lord.gold < this.bondCost && !eligibleForRebirthRelief) {
      throw new ActionError(`Insufficient Gold: need ${this.bondCost} Gold bond`, 400);
    }

    const proofReceipt = this.recordProof(
      'garrison_commit',
      lord.address,
      signals,
      true,
      body.provingMs,
      body.proof,
    );

    if (eligibleForRebirthRelief && lord.gold < this.bondCost) {
      this.lastRebirthAt.set(lord.address, Date.now());
      lord.gold = this.bondCost;
      this.emit(
        'rebirth_relief',
        `${lord.callsign} received Rebirth Relief (${this.bondCost}g Stronghold bond grant) to return to the shard!`,
        { address: lord.address, grantedGold: this.bondCost, q: tile.q, r: tile.r },
      );
    }

    lord.gold -= this.bondCost;
    lord.bondedGold += this.bondCost;

    const now = Date.now();
    tile.owner = lord.address;
    tile.deedTokenId = this.nextDeedTokenId++;
    tile.isStronghold = true;
    tile.structures = { keep: 1, barracks: 1, watchtower: 0, vault: 1 };
    tile.neutralGuards = { ...ZERO_SQUAD };
    tile.reserveUnits = 10;
    tile.garrisonCommitment = provenCommitment;
    tile.threatTier = provenThreatTier;
    tile.lastHarvestAt = now;
    tile.spawnShieldUntil = now + this.rules.spawnShieldMs;
    this.pruneStalePinnedIntel(tile.q, tile.r, provenCommitment);
    this.revealVisionAround(lord.address, tile.q, tile.r, getTileVisionRadius(tile));

    this.emit(
      'stronghold_claimed',
      `${lord.callsign} claimed Stronghold at (${tile.q},${tile.r}) [SEP-50 Deed #${tile.deedTokenId}, Threat Tier ${provenThreatTier}, Groth16 verified]`,
      {
        address: lord.address,
        q: tile.q,
        r: tile.r,
        deedTokenId: tile.deedTokenId,
        threatTier: provenThreatTier,
        proofId: proofReceipt.id,
      },
    );
    this.notify();

    return { ok: true, tile, proofReceipt, snapshot: this.getSnapshot() };
  }

  upgradeStructure(body: {
    address: string;
    q: number;
    r: number;
    structure: StructureKind;
  }) {
    const lord = this.getLord(body.address);
    const tile = this.getTile(body.q, body.r);
    if (tile.owner !== lord.address) {
      throw new ActionError('You do not own this tile', 403);
    }

    if (!STRUCTURE_KINDS.includes(body.structure)) {
      throw new ActionError(`Invalid structure: ${String(body.structure)}`);
    }

    const currentLevel = tile.structures[body.structure];
    if (currentLevel >= STRUCTURE_MAX_LEVEL) {
      throw new ActionError(`${body.structure} is already at max level ${STRUCTURE_MAX_LEVEL}`, 400);
    }

    const nextLevel = currentLevel + 1;
    const cost = getStructureUpgradeCost(nextLevel);
    if (lord.gold < cost) {
      throw new ActionError(`Insufficient Gold: need ${cost}, have ${lord.gold}`, 400);
    }

    lord.gold -= cost;
    tile.structures[body.structure] = nextLevel;
    if (body.structure === 'watchtower') {
      this.revealVisionAround(lord.address, tile.q, tile.r, getTileVisionRadius(tile));
    }

    this.emit(
      'structure_upgraded',
      `${lord.callsign} upgraded ${body.structure} to Lv.${nextLevel} at (${tile.q},${tile.r}) for ${cost} Gold.`,
      { address: lord.address, q: tile.q, r: tile.r, structure: body.structure, level: nextLevel, cost },
    );
    this.notify();

    return { ok: true, tile, cost, snapshot: this.getSnapshot() };
  }

  exploreTile(body: { address: string; q: number; r: number; scanHash?: string; sparse?: boolean }) {
    const lord = this.getLord(body.address) as EngineLordProfile;
    const tile = this.getTile(body.q, body.r);

    const now = Date.now();
    const prevScanAt = this.lastExploreAt.get(lord.address) ?? 0;
    if (now - prevScanAt < EXPLORE_COOLDOWN_MS) {
      const waitMs = EXPLORE_COOLDOWN_MS - (now - prevScanAt);
      throw new ActionError(`Scan pacing active: wait ${waitMs}ms before exploring again`, 429, {
        retryAfterMs: waitMs,
      });
    }

    const energyInfo = this.syncScanEnergy(lord, now);
    const warbandMembers = getWarbandMemberSet(
      { lords: this.lords, warbands: this.warbands },
      lord.address,
    );
    const exploredSet = this.getExploredKeysWithWarband(lord.address);
    const activeVision = computeActiveVisionSet(this.tiles, lord.address, warbandMembers);
    const key = coordKey(tile.q, tile.r);
    const viewerOpts = body.sparse ? { sparse: true } : undefined;

    const hiddenRifts = this.rifts.filter((rf) => {
      if (rf.status === 'collapsed') return false;
      const rk = coordKey(rf.q, rf.r);
      return rk !== key && !exploredSet.has(rk) && !activeVision.has(rk);
    });

    if (exploredSet.has(key)) {
      this.lastExploreAt.set(lord.address, now);
      const riftEcho = computeRiftEchoHint(tile.q, tile.r, hiddenRifts);
      return {
        ok: true,
        alreadyExplored: true,
        q: tile.q,
        r: tile.r,
        bonusGold: 0,
        scanEnergy: energyInfo.scanEnergy,
        maxScanEnergy: energyInfo.maxScanEnergy,
        riftEcho,
        snapshot: this.getSnapshotForViewer(lord.address, viewerOpts),
      };
    }

    const isAdjacentToKnown = hexNeighbors(tile.q, tile.r, this.gridSize).some((n) => {
      const nKey = coordKey(n.q, n.r);
      return exploredSet.has(nKey) || activeVision.has(nKey);
    });
    const withinOwnedRange = this.tiles.some(
      (owned) =>
        owned.owner !== null &&
        (owned.owner === lord.address || warbandMembers.has(owned.owner)) &&
        hexDistance(tile.q, tile.r, owned.q, owned.r) <= 4,
    );
    const ownsAnyTile = this.tiles.some((t) => t.owner === lord.address);
    let withinLandingRange = false;
    if (!ownsAnyTile) {
      const landing = pickBestSpawnHex(this.tiles, this.rifts, this.gridSize, lord.address);
      if (landing && hexDistance(tile.q, tile.r, landing.q, landing.r) <= 3) {
        withinLandingRange = true;
      }
    }

    if (!activeVision.has(key) && !isAdjacentToKnown && !withinOwnedRange && !withinLandingRange) {
      throw new ActionError(
        `Tile (${tile.q},${tile.r}) is beyond scouting range — explore adjacent to known territory or within 4 hexes of an owned tile`,
        400,
      );
    }

    if (energyInfo.scanEnergy < 1) {
      throw new ActionError(
        'Scan energy recharging — wait a few seconds or upgrade Watchtower',
        429,
        {
          scanEnergy: energyInfo.scanEnergy,
          maxScanEnergy: energyInfo.maxScanEnergy,
          regenMs: energyInfo.regenMs,
        },
      );
    }

    const wasFull = energyInfo.scanEnergy >= energyInfo.maxScanEnergy;
    lord.scanEnergy = Math.max(0, energyInfo.scanEnergy - 1);
    lord.maxScanEnergy = energyInfo.maxScanEnergy;
    if (wasFull) {
      lord.scanEnergyUpdatedAt = now;
    }

    this.lastExploreAt.set(lord.address, now);
    let set = this.exploredByLord.get(lord.address);
    if (!set) {
      set = new Set<string>();
      this.exploredByLord.set(lord.address, set);
    }
    set.add(key);

    const rift = this.getActiveRiftAt(tile.q, tile.r);
    const hasRift = Boolean(rift);
    const hasRivalKeep = Boolean(tile.owner && tile.owner !== lord.address);
    const rivalCallsign =
      hasRivalKeep && tile.owner
        ? (this.lords[tile.owner]?.callsign ?? tile.owner.slice(0, 6))
        : null;
    const neutralUnits = tile.owner === null ? totalSquadUnits(tile.neutralGuards) : 0;
    const bonusGold = hasRift ? 6 : 3;
    lord.gold += bonusGold;
    const riftEcho = computeRiftEchoHint(tile.q, tile.r, hiddenRifts);

    this.emit(
      'tile_explored',
      hasRift
        ? `${lord.callsign} discovered Rift "${rift!.name}" at (${tile.q},${tile.r}) (+${bonusGold}g)!`
        : `${lord.callsign} explored ${BIOME_META[tile.biome].name} at (${tile.q},${tile.r}) (+${bonusGold}g).`,
      {
        address: lord.address,
        q: tile.q,
        r: tile.r,
        biome: tile.biome,
        hasRift,
        hasRivalKeep,
        bonusGold,
      },
    );
    this.notify();

    return {
      ok: true,
      newlyExplored: true,
      q: tile.q,
      r: tile.r,
      discovered: {
        biome: tile.biome,
        hasRift,
        riftName: rift?.name ?? null,
        hasRivalKeep,
        rivalCallsign,
        neutralUnits,
      },
      bonusGold,
      scanEnergy: lord.scanEnergy,
      maxScanEnergy: lord.maxScanEnergy,
      riftEcho,
      snapshot: this.getSnapshotForViewer(lord.address, viewerOpts),
    };
  }

  recruit(body: {
    address: string;
    q: number;
    r: number;
    unit: UnitKey;
    count: number;
  }) {
    const lord = this.getLord(body.address);
    const tile = this.getTile(body.q, body.r);
    if (tile.owner !== lord.address) {
      throw new ActionError('You do not own this tile', 403);
    }

    const spec = UNIT_SPECS[body.unit];
    if (!spec) {
      throw new ActionError(`Unknown unit type: ${String(body.unit)}`);
    }
    const count = Number(body.count);
    if (!Number.isInteger(count) || count < 1 || count > 50) {
      throw new ActionError('count must be an integer between 1 and 50');
    }

    const cost = RECRUIT_COST * count;
    if (lord.gold < cost) {
      throw new ActionError(`Insufficient Gold: need ${cost}, have ${lord.gold}`, 400);
    }

    const queuedTotal = tile.recruitQueue.reduce((sum, o) => sum + o.count, 0);
    const maxReserve = 30 + tile.structures.barracks * 15 + tile.structures.vault * 10;
    if (tile.reserveUnits + queuedTotal + count > maxReserve) {
      throw new ActionError(
        `Tile supply cap exceeded (${tile.reserveUnits + queuedTotal + count} > ${maxReserve}). Upgrade Barracks or Vault.`,
        400,
      );
    }

    const biomeSpeed = tile.biome === 'crags' ? 1.25 : 1.0;
    const rawSec = (RECRUIT_SECONDS * count) / ((1 + tile.structures.barracks * 0.35) * biomeSpeed);
    // Blitz speed (~4–12s) so real-time training is snappy and responsive
    const blitzSec = Math.max(4, Math.min(12, Math.round(rawSec * 0.35)));
    const now = Date.now();

    const order: RecruitOrder = {
      id: makeId('rec'),
      unit: body.unit,
      count,
      startedAt: now,
      completesAt: now + this.t(blitzSec * 1000),
    };

    lord.gold -= cost;
    tile.recruitQueue.push(order);

    this.emit(
      'recruit_started',
      `${lord.callsign} is training ${count} recruit${count === 1 ? '' : 's'} at (${tile.q},${tile.r}), ready in ${formatDuration(order.completesAt - now)}.`,
      { address: lord.address, q: tile.q, r: tile.r, order, cost },
    );
    this.notify();

    return { ok: true, order, tile, snapshot: this.getSnapshot() };
  }

  /**
   * Drains what a hex has accrued since its last harvest. Accrual stops once storage is full
   * (Vaults extend it), and Essence fractions carry over so frequent harvests lose nothing.
   */
  private collectTile(
    tile: HexTile,
    address: string,
    econ: { upkeepPerMin: number; ownedTileCount: number },
    now: number,
  ): { gross: number; upkeep: number; essence: number } {
    const storedMs = Math.min(
      harvestStorageMs(tile.structures.vault, this.rules),
      Math.max(0, now - tile.lastHarvestAt),
    );
    const minutes = storedMs / this.t(60_000);
    tile.lastHarvestAt = now;
    let essence = 0;
    if (!this.crownWinner) {
      const key = `${tile.q},${tile.r}`;
      const total =
        (this.tileEssenceRemainder.get(key) ?? 0) + this.computeTileEssencePerMin(tile, address) * minutes;
      essence = Math.floor(total);
      this.tileEssenceRemainder.set(key, total - essence);
    }
    return {
      gross: this.computeTileGrossYieldPerMin(tile, address) * minutes,
      upkeep: (econ.upkeepPerMin / Math.max(1, econ.ownedTileCount)) * minutes,
      essence,
    };
  }

  /** Pays whole Gold and carries the fraction, so harvest timing never creates or destroys any. */
  private payGold(lord: LordProfile, amount: number): number {
    const total = (this.goldRemainder.get(lord.address) ?? 0) + Math.max(0, amount);
    const whole = Math.floor(total + 1e-9);
    this.goldRemainder.set(lord.address, Math.max(0, total - whole));
    lord.gold += whole;
    return whole;
  }

  harvest(body: { address: string; q: number; r: number }) {
    const lord = this.getLord(body.address);
    const tile = this.getTile(body.q, body.r);
    const rift = this.getActiveRiftAt(body.q, body.r);
    const ownsTile = tile.owner === lord.address;
    const holdsRift = rift?.status === 'claimed' && rift.claimer === lord.address;

    if (!ownsTile && !holdsRift) {
      throw new ActionError('You do not control this tile or Rift', 403);
    }

    const now = Date.now();
    const domainLinks = ownsTile ? this.countDomainLinks(tile) : 0;
    const effectiveDomainLinks = Math.min(3, domainLinks);

    let harvestedGold = 0;
    let harvestedEssence = 0;
    let upkeepDeducted = 0;
    if (ownsTile) {
      const accrued = this.collectTile(tile, lord.address, this.computeLordEconomy(lord.address), now);
      harvestedGold = this.payGold(lord, accrued.gross - accrued.upkeep);
      harvestedEssence = accrued.essence;
      lord.essence += harvestedEssence;
      upkeepDeducted = Math.round(Math.min(accrued.gross, accrued.upkeep));
    }

    const domainSuffix = effectiveDomainLinks > 0 ? ` [${effectiveDomainLinks * 10}% domain synergy]` : '';
    const upkeepSuffix = upkeepDeducted > 0 ? ` (-${upkeepDeducted}g upkeep)` : '';
    if (harvestedGold > 0 || harvestedEssence > 0) this.emit(
      'tile_harvested',
      `${lord.callsign} harvested (${tile.q},${tile.r}): +${harvestedGold} Gold${harvestedEssence > 0 ? `, +${harvestedEssence} Essence` : ''}${upkeepSuffix}${domainSuffix}.`,
      {
        address: lord.address,
        q: tile.q,
        r: tile.r,
        harvestedGold,
        harvestedEssence,
        upkeepDeducted,
        domainLinks,
      },
    );
    if (harvestedEssence > 0 && !this.crownWinner) {
      this.checkCrownVictory(lord.address);
    }
    this.notify();

    return {
      ok: true,
      harvestedGold,
      harvestedEssence,
      upkeepDeducted,
      domainLinks,
      lord,
      snapshot: this.getSnapshot(),
    };
  }

  harvestAll(body: { address: string }) {
    const lord = this.getLord(body.address);
    const now = Date.now();
    const econ = this.computeLordEconomy(lord.address);
    let totalGross = 0;
    let totalUpkeep = 0;
    let totalEssence = 0;
    const tilesHarvested: Array<{
      q: number;
      r: number;
      gold: number;
      essence: number;
      domainLinks: number;
    }> = [];
    const grossByTile: number[] = [];

    for (const tile of this.tiles) {
      if (tile.owner !== lord.address) continue;
      const accrued = this.collectTile(tile, lord.address, econ, now);
      totalGross += accrued.gross;
      totalUpkeep += accrued.upkeep;
      totalEssence += accrued.essence;
      grossByTile.push(accrued.gross);
      tilesHarvested.push({
        q: tile.q,
        r: tile.r,
        gold: 0,
        essence: accrued.essence,
        domainLinks: this.countDomainLinks(tile),
      });
    }

    if (tilesHarvested.length === 0) {
      throw new ActionError('You do not control any tiles to harvest', 400);
    }

    const totalGold = this.payGold(lord, totalGross - totalUpkeep);
    lord.essence += totalEssence;
    const upkeepDeducted = Math.round(Math.min(totalGross, totalUpkeep));

    // Split the paid Gold across tiles by yield so the per-tile entries add up to totalGold.
    let paidGross = 0;
    let paidGold = 0;
    tilesHarvested.forEach((entry, i) => {
      paidGross += grossByTile[i]!;
      const upTo = totalGross > 0 ? Math.round((totalGold * paidGross) / totalGross) : 0;
      entry.gold = upTo - paidGold;
      paidGold = upTo;
    });

    const upkeepSuffix = upkeepDeducted > 0 ? ` (-${upkeepDeducted}g empire upkeep)` : '';
    if (totalGold > 0 || totalEssence > 0) this.emit(
      'domain_harvested',
      `${lord.callsign} harvested ${tilesHarvested.length} tile${tilesHarvested.length === 1 ? '' : 's'}: +${totalGold} Gold${totalEssence > 0 ? `, +${totalEssence} Essence` : ''}${upkeepSuffix}.`,
      {
        lord: lord.address,
        totalGold,
        totalEssence,
        upkeepDeducted,
        tiles: tilesHarvested,
      },
    );
    if (totalEssence > 0 && !this.crownWinner) {
      this.checkCrownVictory(lord.address);
    }
    this.notify();

    const snap = this.getSnapshot();
    return {
      ok: true,
      totalGold,
      totalEssence,
      upkeepDeducted,
      tilesHarvested,
      lord: snap.lords[lord.address] ?? lord,
      snapshot: snap,
    };
  }

  equipRelic(body: { address: string; q: number; r: number; tokenId: number }) {
    const lord = this.getLord(body.address);
    const tile = this.getTile(body.q, body.r);
    if (tile.owner !== lord.address) {
      throw new ActionError('You do not own this tile', 403);
    }

    const tokenId = Number(body.tokenId);
    if (!Number.isInteger(tokenId) || tokenId <= 0) {
      throw new ActionError('Invalid SEP-50 relic tokenId');
    }

    const relic = this.relics.find((item) => item.tokenId === tokenId);
    if (!relic) {
      throw new ActionError(`SEP-50 Relic #${tokenId} not found`, 404);
    }
    if (relic.owner !== lord.address) {
      throw new ActionError(`You do not own SEP-50 Relic #${tokenId}`, 403);
    }

    // Unequip this relic from any prior tile
    for (const t of this.tiles) {
      if (t.equippedRelicId === tokenId) {
        t.equippedRelicId = null;
      }
    }

    tile.equippedRelicId = tokenId;

    this.emit(
      'relic_equipped',
      `${lord.callsign} equipped SEP-50 Relic "${relic.name}" (#${relic.tokenId}) on (${tile.q},${tile.r}) [${relic.bonusText}].`,
      {
        address: lord.address,
        q: tile.q,
        r: tile.r,
        tokenId: relic.tokenId,
        relicKind: relic.kind,
        powerBonusBps: relic.powerBonusBps,
      },
    );
    this.notify();

    return { ok: true, tile, relic, snapshot: this.getSnapshot() };
  }

  async commitGarrison(body: {
    address: string;
    q: number;
    r: number;
    commitment: string;
    threatTier: number;
    proof: unknown;
    publicSignals: unknown;
    provingMs?: number;
  }) {
    const lord = this.getLord(body.address);
    const tile = this.getTile(body.q, body.r);
    const rift = this.getActiveRiftAt(body.q, body.r);
    const controls = () => ({
      ownsTile: tile.owner === lord.address,
      holdsRift: rift?.status === 'claimed' && rift.claimer === lord.address,
    });
    const assertControls = () => {
      const c = controls();
      if (!c.ownsTile && !c.holdsRift) {
        throw new ActionError('You must own this tile or hold the claimed Rift here', 403);
      }
      const besieged = this.marches.some(
        (m) =>
          m.status === 'awaiting_defender_reveal' &&
          m.revealedTargetQ === tile.q &&
          m.revealedTargetR === tile.r,
      );
      if (besieged) {
        throw new ActionError('This hex is under siege: its garrison is locked until the battle resolves', 409);
      }
      return c;
    };
    assertControls();

    const { verified, signals } = await verifyGroth16Proof(
      'garrison_commit',
      body.proof,
      body.publicSignals,
    );
    if (!verified || signals.length < 3) {
      throw new ActionError('Invalid BN254 Groth16 garrison_commit proof', 400);
    }

    const provenCommitment = signals[0];
    const provenThreatTier = Number(signals[1]);
    const provenMaxUnits = Number(signals[2]);

    if (provenCommitment !== String(body.commitment)) {
      throw new ActionError('Commitment does not match Groth16 publicSignals[0]', 400);
    }
    if (body.threatTier !== undefined && Number(body.threatTier) !== provenThreatTier) {
      throw new ActionError('threatTier does not match Groth16 publicSignals[1]', 400);
    }

    // The hex may have been conquered while the proof was being verified.
    const { ownsTile, holdsRift } = assertControls();
    const maxAllowed = tile.reserveUnits;
    if (provenMaxUnits > maxAllowed) {
      throw new ActionError(
        `Proof maxTotalUnits (${provenMaxUnits}) exceeds tile reserveUnits (${maxAllowed})`,
        400,
      );
    }

    const proofReceipt = this.recordProof(
      'garrison_commit',
      lord.address,
      signals,
      true,
      body.provingMs,
      body.proof,
    );

    if (ownsTile) {
      tile.garrisonCommitment = provenCommitment;
      tile.threatTier = provenThreatTier;
    }
    if (holdsRift && rift) {
      rift.claimerCommitment = provenCommitment;
      rift.claimerThreatTier = provenThreatTier;
    }
    const prunedIntelCount = this.pruneStalePinnedIntel(tile.q, tile.r, provenCommitment);

    this.emit(
      'garrison_committed',
      `${lord.callsign} sealed hidden ZK garrison at (${tile.q},${tile.r}) [Threat Tier ${provenThreatTier}, Groth16 verified]`,
      {
        address: lord.address,
        q: tile.q,
        r: tile.r,
        threatTier: provenThreatTier,
        proofId: proofReceipt.id,
        ...(prunedIntelCount > 0 ? { prunedIntelCount } : {}),
      },
    );
    this.notify();

    return { ok: true, tile, rift: holdsRift ? rift : null, proofReceipt, snapshot: this.getSnapshot() };
  }

  requestScout(body: {
    address: string;
    q: number;
    r: number;
    queryType: ScoutQueryType;
    threshold: number;
    fogView?: boolean;
  }) {
    const attacker = this.getLord(body.address);
    const tile = this.getTile(body.q, body.r);
    const warbandMembers = getWarbandMemberSet(
      { lords: this.lords, warbands: this.warbands },
      attacker.address,
    );
    const exploredSet = this.getExploredKeysWithWarband(attacker.address);
    const activeVision = computeActiveVisionSet(this.tiles, attacker.address, warbandMembers);
    const targetKey = coordKey(tile.q, tile.r);
    const isKnown = activeVision.has(targetKey) || exploredSet.has(targetKey);
    const inWatchtowerScoutReach =
      !body.fogView &&
      this.tiles.some(
        (owned) =>
          owned.owner !== null &&
          (owned.owner === attacker.address || warbandMembers.has(owned.owner)) &&
          owned.structures.watchtower >= 1 &&
          hexDistance(tile.q, tile.r, owned.q, owned.r) <= getTileVisionRadius(owned) + 1,
      );
    if (!isKnown && !inWatchtowerScoutReach) {
      throw new ActionError('Explore this hex through the mist before scouting it', 400);
    }

    const rift = this.getActiveRiftAt(body.q, body.r);

    const defenderAddress =
      rift && rift.status === 'claimed' && rift.claimer && rift.claimerCommitment
        ? rift.claimer
        : tile.owner;
    const commitment =
      rift && rift.status === 'claimed' && rift.claimerCommitment
        ? rift.claimerCommitment
        : tile.garrisonCommitment;

    if (!defenderAddress || defenderAddress === attacker.address) {
      throw new ActionError('Target tile must be controlled by a rival Lord', 400);
    }
    if (!commitment) {
      return {
        ok: true,
        unsealed: true,
        q: tile.q,
        r: tile.r,
        reserveUnits: tile.reserveUnits,
        message: 'Target tile is unsealed (no hidden ZK trap) — 0g scout fee!',
        snapshot: this.getSnapshot(),
      };
    }

    const queryType = Number(body.queryType) as ScoutQueryType;
    if (![0, 1, 2, 3, 4].includes(queryType)) {
      throw new ActionError('queryType must be 0 (Vanguard), 1 (Ranger), 2 (Arcanist), 3 (Raider), or 4 (TrapArmed)');
    }
    const threshold = Number(body.threshold);
    if (!Number.isInteger(threshold) || threshold < 0 || threshold > 511) {
      throw new ActionError('threshold must be an integer in [0, 511]');
    }

    if (
      this.scouts.some(
        (s) => s.status === 'pending' && s.attacker === attacker.address && s.q === tile.q && s.r === tile.r,
      )
    ) {
      throw new ActionError('Your last scout on this hex is still waiting for an answer', 409);
    }
    if (attacker.gold < SCOUT_FEE_GOLD) {
      throw new ActionError(`Insufficient Gold: scouting costs ${SCOUT_FEE_GOLD} Gold`, 400);
    }

    attacker.gold -= SCOUT_FEE_GOLD;
    const now = Date.now();
    const scoutRequest: ScoutRequest = {
      id: makeId('scout'),
      attacker: attacker.address,
      defender: defenderAddress,
      q: tile.q,
      r: tile.r,
      queryType,
      threshold,
      fee: SCOUT_FEE_GOLD,
      createdAt: now,
      deadlineAt: now + this.rules.scoutWindowMs,
      status: 'pending',
    };
    this.scouts.push(scoutRequest);

    const defender = this.lords[defenderAddress];
    this.emit(
      'scout_requested',
      `${attacker.callsign} sent ZK Scout query (type=${queryType}, >=${threshold}) to ${defender?.callsign ?? defenderAddress.slice(0, 6)} at (${tile.q},${tile.r}).`,
      { requestId: scoutRequest.id, q: tile.q, r: tile.r, queryType, threshold },
    );
    this.notify();

    return { ok: true, scoutRequest, snapshot: this.getSnapshot() };
  }

  async respondScout(body: {
    address: string;
    requestId: string;
    meetsThreshold: boolean;
    proof: unknown;
    publicSignals: unknown;
    provingMs?: number;
  }) {
    const defender = this.getLord(body.address);
    const scout = this.scouts.find((s) => s.id === body.requestId);
    if (!scout) {
      throw new ActionError(`Scout request ${body.requestId} not found`, 404);
    }
    const assertPending = () => {
      if (scout.status !== 'pending') {
        throw new ActionError(`Scout request ${body.requestId} is already ${scout.status}`, 409);
      }
    };
    assertPending();
    if (scout.defender !== defender.address) {
      throw new ActionError('Only the target defender may respond to this scout request', 403);
    }

    const tile = this.getTile(scout.q, scout.r);
    const rift = this.getActiveRiftAt(scout.q, scout.r);
    const expectedCommitment =
      rift && rift.status === 'claimed' && rift.claimer === defender.address && rift.claimerCommitment
        ? rift.claimerCommitment
        : tile.garrisonCommitment;

    if (!expectedCommitment) {
      throw new ActionError('Tile no longer has a garrison commitment', 400);
    }

    const { verified, signals } = await verifyGroth16Proof(
      'scout_response',
      body.proof,
      body.publicSignals,
    );
    if (!verified || signals.length < 4) {
      throw new ActionError('Invalid BN254 Groth16 scout_response proof', 400);
    }

    const provenMeets = signals[0] === '1';
    const provenCommitment = signals[1];
    const provenQueryType = Number(signals[2]);
    const provenThreshold = Number(signals[3]);

    if (provenCommitment !== expectedCommitment) {
      throw new ActionError('Scout proof commitment does not match tile garrison commitment', 400);
    }
    if (provenQueryType !== scout.queryType || provenThreshold !== scout.threshold) {
      throw new ActionError('Scout proof queryType/threshold does not match request', 400);
    }
    if (body.meetsThreshold !== undefined && Boolean(body.meetsThreshold) !== provenMeets) {
      throw new ActionError('meetsThreshold does not match Groth16 publicSignals[0]', 400);
    }
    assertPending();

    const proofReceipt = this.recordProof(
      'scout_response',
      defender.address,
      signals,
      true,
      body.provingMs,
      body.proof,
    );

    scout.status = 'answered';
    scout.meetsThreshold = provenMeets;
    scout.zkProofVerified = true;
    defender.gold += SCOUT_DEFENDER_REWARD;

    const attackerLord = this.lords[scout.attacker];
    const intelEntry: PinnedZkIntel = {
      id: makeId('intel'),
      q: scout.q,
      r: scout.r,
      defender: defender.address,
      scoutedBy: scout.attacker,
      warbandId: attackerLord?.warbandId ?? null,
      queryType: scout.queryType,
      threshold: scout.threshold,
      meetsThreshold: provenMeets,
      commitmentAtScout: expectedCommitment,
      verifiedAt: Date.now(),
    };
    this.pinnedIntel = this.pinnedIntel.filter(
      (item) =>
        !(
          item.q === scout.q &&
          item.r === scout.r &&
          item.scoutedBy === scout.attacker &&
          item.queryType === scout.queryType
        ),
    );
    this.pinnedIntel.push(intelEntry);

    this.autoClaimMatchingBounties(scout.attacker, 'scout_tile', scout.q, scout.r);

    this.emit(
      'scout_answered',
      `${defender.callsign} answered ZK Scout #${scout.id} at (${scout.q},${scout.r}): meetsThreshold=${provenMeets} [Groth16 verified, +${SCOUT_DEFENDER_REWARD} Gold]`,
      {
        requestId: scout.id,
        q: scout.q,
        r: scout.r,
        meetsThreshold: provenMeets,
        proofId: proofReceipt.id,
        intelId: intelEntry.id,
      },
    );
    this.notify();

    return { ok: true, scoutRequest: scout, proofReceipt, pinnedIntel: intelEntry, snapshot: this.getSnapshot() };
  }

  async launchStealthMarch(body: {
    address: string;
    fromQ: number;
    fromR: number;
    marchCommitment: string;
    squadSize: number;
    proof: unknown;
    publicSignals: unknown;
    provingMs?: number;
  }) {
    const attacker = this.getLord(body.address);
    const originTile = this.getTile(body.fromQ, body.fromR);

    if (originTile.owner !== attacker.address) {
      throw new ActionError('You do not own the march origin tile', 403);
    }

    const { verified, signals } = await verifyGroth16Proof(
      'stealth_march',
      body.proof,
      body.publicSignals,
    );
    if (!verified || signals.length < 6) {
      throw new ActionError('Invalid BN254 Groth16 stealth_march proof', 400);
    }

    // publicSignals: [marchCommitment, squadSize, originQ, originR, maxRange, maxSquadUnits]
    const provenCommitment = signals[0];
    const provenSquadSize = Number(signals[1]);
    const provenOriginQ = Number(signals[2]);
    const provenOriginR = Number(signals[3]);
    const provenMaxRange = Number(signals[4]);

    if (provenCommitment !== String(body.marchCommitment)) {
      throw new ActionError('marchCommitment does not match Groth16 publicSignals[0]', 400);
    }
    if (provenOriginQ !== body.fromQ || provenOriginR !== body.fromR) {
      throw new ActionError('Proof origin coordinates do not match fromQ/fromR', 400);
    }
    const maxMarchRange = this.getMaxMarchRange();
    if (provenMaxRange < 1 || provenMaxRange > maxMarchRange) {
      throw new ActionError(`Proof maxRange (${provenMaxRange}) must be between 1 and ${maxMarchRange}`, 400);
    }
    if (originTile.owner !== attacker.address) {
      throw new ActionError('You no longer own the march origin tile', 409);
    }
    if (this.usedMarchCommitments.has(provenCommitment)) {
      throw new ActionError('Replay detected: stealth march commitment already used', 409);
    }
    if (body.squadSize !== undefined && Number(body.squadSize) !== provenSquadSize) {
      throw new ActionError('squadSize does not match Groth16 publicSignals[1]', 400);
    }
    if (provenSquadSize < 1 || provenSquadSize > originTile.reserveUnits) {
      throw new ActionError(
        `Proven squadSize (${provenSquadSize}) exceeds origin reserveUnits (${originTile.reserveUnits})`,
        400,
      );
    }

    const proofReceipt = this.recordProof(
      'stealth_march',
      attacker.address,
      signals,
      true,
      body.provingMs,
      body.proof,
    );

    this.recordUsedMarchCommitment(provenCommitment);
    originTile.reserveUnits -= provenSquadSize;

    const now = Date.now();
    // Blitz travel time: ~6–10 seconds
    const travelMs = this.t(6_000 + Math.min(4_000, provenSquadSize * 200));
    const march: StealthMarch = {
      id: makeId('march'),
      attacker: attacker.address,
      fromQ: body.fromQ,
      fromR: body.fromR,
      marchCommitment: provenCommitment,
      squadSize: provenSquadSize,
      launchedAt: now,
      etaAt: now + travelMs,
      revealDeadlineAt: null,
      status: 'marching',
      zkProofVerified: true,
    };
    march.rollCommit = this.commitRoll(march.id);
    this.marches.push(march);

    this.emit(
      'stealth_march_launched',
      `${attacker.callsign} launched Stealth March #${march.id} (${provenSquadSize} units, hidden destination) from (${originTile.q},${originTile.r}) [Groth16 verified, ETA ${Math.round(travelMs / 1000)}s]`,
      {
        marchId: march.id,
        attacker: attacker.address,
        fromQ: originTile.q,
        fromR: originTile.r,
        squadSize: provenSquadSize,
        etaAt: march.etaAt,
        proofId: proofReceipt.id,
      },
    );
    this.notify();

    return { ok: true, march, proofReceipt, snapshot: this.getSnapshot() };
  }

  async revealMarch(body: {
    address: string;
    marchId: string;
    targetQ: number;
    targetR: number;
    squad: Squad;
    salt: string | number;
  }) {
    const attacker = this.getLord(body.address);
    const march = this.marches.find((m) => m.id === body.marchId);
    if (!march) {
      throw new ActionError(`March ${body.marchId} not found`, 404);
    }
    if (march.attacker !== attacker.address) {
      throw new ActionError('Only the march attacker can reveal this march', 403);
    }
    const assertMarching = () => {
      if (march.status !== 'marching') {
        throw new ActionError(`March ${march.id} is already ${march.status}`, 409);
      }
    };
    assertMarching();

    const now = Date.now();
    if (now < march.etaAt) {
      throw new ActionError(
        `March is still in transit (${march.etaAt - now}ms remaining)`,
        400,
        { etaRemainingMs: march.etaAt - now },
      );
    }

    const targetTile = this.getTile(body.targetQ, body.targetR);
    const maxMarchRange = this.getMaxMarchRange();
    if (hexDistance(march.fromQ, march.fromR, body.targetQ, body.targetR) > maxMarchRange) {
      throw new ActionError(`Target exceeds maximum march range of ${maxMarchRange} hexes`, 400);
    }
    const squad = parseSquad(body.squad);
    if (totalSquadUnits(squad) !== march.squadSize) {
      throw new ActionError(
        `Revealed squad total (${totalSquadUnits(squad)}) does not match committed squadSize (${march.squadSize})`,
        400,
      );
    }

    const { ok: poseidonOk } = await verifyMarchPoseidon({
      targetQ: body.targetQ,
      targetR: body.targetR,
      squad,
      salt: body.salt,
      expectedCommitment: march.marchCommitment,
    });
    if (!poseidonOk) {
      throw new ActionError('Poseidon(7) march commitment verification failed', 400);
    }
    assertMarching();

    const rift = this.getActiveRiftAt(body.targetQ, body.targetR);
    if (rift?.status === 'telegraph' && targetTile.owner !== attacker.address) {
      // Camp at the portal instead of grabbing the hex and leaving a Rift under someone's feet.
      const retryAfterMs = Math.max(1_000, rift.opensAt - now);
      throw new ActionError(
        `"${rift.name}" is still sealed. Your squad is camped outside; reveal again in ${formatDuration(retryAfterMs)}`,
        409,
        { retryAfterMs, riftOpensAt: rift.opensAt },
      );
    }

    march.revealedTargetQ = body.targetQ;
    march.revealedTargetR = body.targetR;
    march.revealedSquad = squad;
    const roll = this.rollFor(march.id);
    const rollProof = { rollCommit: roll.commit, rollSecret: roll.secret };

    // Case 1: Target has an OPEN unclaimed Rift Dungeon -> resolve immediately vs Rift guardians!
    if (rift && rift.status === 'open') {
      this.clearOwnerSpawnShield(attacker.address);
      const originTile = this.tiles[march.fromR * this.gridSize + march.fromQ] ?? null;
      const marchDist = hexDistance(march.fromQ, march.fromR, targetTile.q, targetTile.r);
      const logistics = computeMarchLogistics(marchDist, originTile?.structures.barracks ?? 0);
      const defenderSquadSnapshot: Squad = { ...rift.guardians };
      const warbandRally =
        rift.tier >= 1 &&
        this.hasWarbandRallySupport(attacker.address, targetTile.q, targetTile.r);
      const combat = resolveCombat({
        attacker: squad,
        defender: defenderSquadSnapshot,
        defenderTrap: 0,
        defenderKeepLevel: 0,
        defenderBiome: targetTile.biome,
        defenderRouted: false,
        drandHex: roll.hex,
        activeCataclysm: this.activeCataclysm,
        attackerRelicBonusBps: this.getLordRelicBonusBps(attacker.address, 'rift_attack', originTile),
        attackerWarbandRally: warbandRally,
        attackerLogisticsMultiplier: logistics.multiplier,
      });

      march.status = 'resolved';
      let claimBonusGold = 0;
      let claimBonusEssence = 0;
      let deedTransferred: number | null = null;
      const rallySuffix = warbandRally ? ' | Warband Rally +20%!' : '';
      const logisticsSuffix = logistics.pct < 100 ? ` | Long March -${logistics.penaltyPct}%` : '';

      if (combat.attackerWins) {
        rift.status = 'claimed';
        rift.claimer = attacker.address;
        rift.claimedAt = now;
        rift.claimerCommitment = null;
        rift.claimerThreatTier = computeThreatTier(combat.attackerSurvivors, 0);
        rift.nextSurgeAt = now + this.t(RIFT_SURGE_INTERVAL_MS);

        if (!this.crownWinner) {
          claimBonusGold = Math.round(25 * rift.tier * this.yieldMultiplier);
          claimBonusEssence = Math.round(10 * rift.tier * this.yieldMultiplier);
          attacker.gold += claimBonusGold;
          attacker.essence += claimBonusEssence;
        }
        attacker.victories += 1;
        attacker.riftsClaimed += 1;

        rift.delveCommit = this.commitRoll(`delve:${rift.id}`);
        const survivorsCount = Math.max(1, totalSquadUnits(combat.attackerSurvivors));
        if (targetTile.owner === null) {
          targetTile.owner = attacker.address;
          targetTile.deedTokenId = this.nextDeedTokenId++;
          deedTransferred = targetTile.deedTokenId;
          targetTile.neutralGuards = { ...ZERO_SQUAD };
          targetTile.reserveUnits = survivorsCount;
          targetTile.lastHarvestAt = now;
          this.tileEssenceRemainder.delete(`${targetTile.q},${targetTile.r}`);
          this.pruneStalePinnedIntel(targetTile.q, targetTile.r, null);
        } else if (targetTile.owner === attacker.address) {
          targetTile.reserveUnits += survivorsCount;
        } else {
          this.returnUnitsHome(march, survivorsCount);
        }
        this.revealVisionAround(attacker.address, targetTile.q, targetTile.r, getTileVisionRadius(targetTile));

        march.outcomeSummary = `Claimed Rift "${rift.name}" (${combat.attackerPower} vs ${combat.defenderPower} PWR, +${claimBonusGold}g/+${claimBonusEssence}e)${rallySuffix}${logisticsSuffix}`;
        this.autoClaimMatchingBounties(attacker.address, 'break_rift', targetTile.q, targetTile.r);
        this.autoClaimMatchingBounties(attacker.address, 'conquer_tile', targetTile.q, targetTile.r);
        if (!this.crownWinner) {
          this.checkCrownVictory(attacker.address);
        }
      } else {
        rift.guardians = combat.defenderSurvivors;
        march.outcomeSummary = `Repelled by Rift "${rift.name}" guardians (${combat.attackerPower} vs ${combat.defenderPower} PWR)${rallySuffix}${logisticsSuffix}`;
      }

      const battleReport: BattleReport = {
        attackerName: attacker.callsign,
        defenderName: `${rift.name} Guardians`,
        targetQ: targetTile.q,
        targetR: targetTile.r,
        isRift: true,
        riftName: rift.name,
        attackerSquad: { ...squad },
        defenderSquad: defenderSquadSnapshot,
        attackerPower: combat.attackerPower,
        defenderPower: combat.defenderPower,
        attackerWins: combat.attackerWins,
        trapTriggered: combat.trapTriggered,
        defenderRouted: false,
        critMultiplierBps: combat.critMultiplierBps,
        ...rollProof,
        drandRound: this.latestDrand.round,
        deedTransferred,
        riftClaimed: combat.attackerWins,
        rewardGold: claimBonusGold,
        rewardEssence: claimBonusEssence,
        ...(warbandRally ? { warbandRally: true } : {}),
        ...(logistics.pct < 100 ? { marchLogisticsPct: logistics.pct } : {}),
      };

      const eventPayload = {
        marchId: march.id,
        riftId: rift.id,
        q: targetTile.q,
        r: targetTile.r,
        attacker: attacker.address,
        warbandRally,
        ...(logistics.pct < 100 ? { marchLogisticsPct: logistics.pct } : {}),
        combat,
        claimBonusGold,
        claimBonusEssence,
        drandRound: this.latestDrand.round,
        battleReport,
      };
      this.emit('rift_battle_resolved', `${attacker.callsign}: ${march.outcomeSummary}`, eventPayload);
      this.emit('battle_resolved', `${attacker.callsign}: ${march.outcomeSummary}`, eventPayload);
      this.notify();

      return {
        ok: true,
        march,
        combat,
        battleReport,
        warbandRally,
        rift,
        tile: targetTile,
        claimBonusGold,
        claimBonusEssence,
        snapshot: this.getSnapshot(),
      };
    }

    // Case 2: Friendly troop reinforcement / relocation (NO self-combat!)
    // Triggers when target is owned by attacker, owned by a Warband ally, or hosts a claimed Rift held by attacker.
    const targetOwnerLord = targetTile.owner ? this.lords[targetTile.owner] : null;
    const sameWarband =
      Boolean(attacker.warbandId) &&
      Boolean(targetOwnerLord?.warbandId) &&
      targetOwnerLord?.warbandId === attacker.warbandId;
    const holdsClaimedRiftHere = Boolean(
      rift && rift.status === 'claimed' && rift.claimer === attacker.address,
    );
    const isRivalClaimedRift = Boolean(
      rift && rift.status === 'claimed' && rift.claimer && rift.claimer !== attacker.address,
    );

    if (
      holdsClaimedRiftHere ||
      ((targetTile.owner === attacker.address || sameWarband) && !isRivalClaimedRift)
    ) {
      const addedUnits = totalSquadUnits(squad);
      targetTile.reserveUnits += addedUnits;
      this.revealVisionAround(
        attacker.address,
        targetTile.q,
        targetTile.r,
        Math.max(BASE_VISION_RADIUS, getTileVisionRadius(targetTile)),
      );
      march.status = 'resolved';
      march.outcomeSummary = `Reinforced (${targetTile.q},${targetTile.r}) with +${addedUnits} critters!`;
      this.emit(
        'troops_reinforced',
        `${attacker.callsign} reinforced (${targetTile.q},${targetTile.r}) with +${addedUnits} critters!`,
        {
          marchId: march.id,
          q: targetTile.q,
          r: targetTile.r,
          fromQ: march.fromQ,
          fromR: march.fromR,
          targetQ: targetTile.q,
          targetR: targetTile.r,
          attacker: attacker.address,
          addedUnits,
          newReserve: targetTile.reserveUnits,
        },
      );
      this.notify();
      return {
        ok: true,
        march,
        reinforced: true,
        addedUnits,
        newReserve: targetTile.reserveUnits,
        tile: targetTile,
        snapshot: this.getSnapshot(),
      };
    }

    // Case 3: Target is owned by a rival Lord OR is a rival-claimed Rift -> PvP siege!
    const rivalAddress =
      rift && rift.status === 'claimed' && rift.claimer && rift.claimer !== attacker.address
        ? rift.claimer
        : targetTile.owner && targetTile.owner !== attacker.address
          ? targetTile.owner
          : null;

    if (rivalAddress) {
      // Launching a hostile raid against a rival breaks the attacker's own Spawn Grace Veil.
      this.clearOwnerSpawnShield(attacker.address);

      // Spawn Grace Veil deflects hostile raids on newcomer Strongholds cleanly without breaking treaties.
      if (this.hasActiveSpawnShield(targetTile, now)) {
        const returnedUnits = this.bounceMarchToOrigin(march, targetTile, totalSquadUnits(squad));
        this.notify();
        return {
          ok: true,
          march,
          deflectedBySpawnVeil: true,
          returnedUnits,
          tile: targetTile,
          snapshot: this.getSnapshot(),
        };
      }

      // Check & break any active StakedTreaty -> atomic bond slash + oathbreaker!
      const brokenTreaties: StakedTreaty[] = [];
      for (const treaty of this.treaties) {
        if (
          treaty.status === 'active' &&
          ((treaty.lordA === attacker.address && treaty.lordB === rivalAddress) ||
            (treaty.lordB === attacker.address && treaty.lordA === rivalAddress))
        ) {
          treaty.status = 'broken';
          treaty.breaker = attacker.address;
          attacker.oathbreaker = true;

          const victim = this.lords[rivalAddress];
          const slashAmt = Math.min(attacker.bondedGold, treaty.bondEach);
          attacker.bondedGold -= slashAmt;
          if (victim) {
            const victimReturn = Math.min(victim.bondedGold, treaty.bondEach);
            victim.bondedGold -= victimReturn;
            victim.gold += victimReturn + slashAmt;
          }
          brokenTreaties.push(treaty);

          this.emit(
            'treaty_broken',
            `OATHBREAKER! ${attacker.callsign} betrayed Staked Treaty ${treaty.id}! ${slashAmt} Gold bond slashed to ${victim?.callsign ?? rivalAddress.slice(0, 6)}.`,
            { treatyId: treaty.id, breaker: attacker.address, victim: rivalAddress, slashedGold: slashAmt },
          );
        }
      }

      march.status = 'awaiting_defender_reveal';
      march.revealDeadlineAt = now + this.rules.siegeWindowMs;
      march.outcomeSummary = `Siege arrived at (${targetTile.q},${targetTile.r}); awaiting defender Poseidon(6) reveal`;

      const defender = this.lords[rivalAddress];
      const revealWindow = formatDuration(this.rules.siegeWindowMs);
      this.emit(
        'siege_arrived',
        `${attacker.callsign}'s Stealth March (${march.squadSize} units) struck ${defender?.callsign ?? rivalAddress.slice(0, 6)} at (${targetTile.q},${targetTile.r})! Defender has ${revealWindow} to reveal garrison.`,
        {
          marchId: march.id,
          attacker: attacker.address,
          defender: rivalAddress,
          q: targetTile.q,
          r: targetTile.r,
          revealDeadlineAt: march.revealDeadlineAt,
          brokenTreaties: brokenTreaties.map((t) => t.id),
        },
      );
      this.notify();

      return {
        ok: true,
        march,
        awaitingDefenderReveal: true,
        brokenTreaties,
        snapshot: this.getSnapshot(),
      };
    }

    // Case 4: Unowned neutral tile -> resolve immediately against neutralGuards!
    const originTile = this.tiles[march.fromR * this.gridSize + march.fromQ] ?? null;
    const marchDist = hexDistance(march.fromQ, march.fromR, targetTile.q, targetTile.r);
    const logistics = computeMarchLogistics(marchDist, originTile?.structures.barracks ?? 0);
    const defenderSquadSnapshot: Squad = { ...targetTile.neutralGuards };
    const combat = resolveCombat({
      attacker: squad,
      defender: defenderSquadSnapshot,
      defenderTrap: 0,
      defenderKeepLevel: 0,
      defenderBiome: targetTile.biome,
      defenderRouted: false,
      drandHex: roll.hex,
      activeCataclysm: this.activeCataclysm,
      attackerRelicBonusBps: this.getLordRelicBonusBps(attacker.address, 'attack', originTile),
      attackerLogisticsMultiplier: logistics.multiplier,
    });

    march.status = 'resolved';
    let rewardGold = 0;
    let deedTransferred: number | null = null;
    const logisticsSuffix = logistics.pct < 100 ? ` | Long March -${logistics.penaltyPct}%` : '';
    if (combat.attackerWins) {
      targetTile.owner = attacker.address;
      targetTile.deedTokenId = this.nextDeedTokenId++;
      deedTransferred = targetTile.deedTokenId;
      targetTile.neutralGuards = { ...ZERO_SQUAD };
      targetTile.reserveUnits = Math.max(1, totalSquadUnits(combat.attackerSurvivors));
      targetTile.garrisonCommitment = null;
      targetTile.threatTier = 0;
      targetTile.lastHarvestAt = now;
      this.tileEssenceRemainder.delete(`${targetTile.q},${targetTile.r}`);
      this.pruneStalePinnedIntel(targetTile.q, targetTile.r, null);
      this.revealVisionAround(attacker.address, targetTile.q, targetTile.r, getTileVisionRadius(targetTile));
      attacker.victories += 1;
      rewardGold = Math.round(15 * this.yieldMultiplier);
      attacker.gold += rewardGold;
      march.outcomeSummary = `Captured ${BIOME_META[targetTile.biome].name} (${targetTile.q},${targetTile.r}) [SEP-50 Deed #${targetTile.deedTokenId}]${logisticsSuffix}`;
      this.autoClaimMatchingBounties(attacker.address, 'conquer_tile', targetTile.q, targetTile.r);
      if (!this.crownWinner) {
        this.checkCrownVictory(attacker.address);
      }
    } else {
      targetTile.neutralGuards = combat.defenderSurvivors;
      march.outcomeSummary = `Repelled by borderland guards at (${targetTile.q},${targetTile.r}) (${combat.attackerPower} vs ${combat.defenderPower} PWR)${logisticsSuffix}`;
    }

    const battleReport: BattleReport = {
      attackerName: attacker.callsign,
      defenderName: `${BIOME_META[targetTile.biome].name} Guards`,
      targetQ: targetTile.q,
      targetR: targetTile.r,
      isRift: false,
      attackerSquad: { ...squad },
      defenderSquad: defenderSquadSnapshot,
      attackerPower: combat.attackerPower,
      defenderPower: combat.defenderPower,
      attackerWins: combat.attackerWins,
      trapTriggered: combat.trapTriggered,
      defenderRouted: false,
      critMultiplierBps: combat.critMultiplierBps,
      ...rollProof,
      drandRound: this.latestDrand.round,
      deedTransferred,
      riftClaimed: false,
      rewardGold,
      rewardEssence: 0,
      ...(logistics.pct < 100 ? { marchLogisticsPct: logistics.pct } : {}),
    };

    const eventPayload = {
      marchId: march.id,
      q: targetTile.q,
      r: targetTile.r,
      attacker: attacker.address,
      ...(logistics.pct < 100 ? { marchLogisticsPct: logistics.pct } : {}),
      combat,
      deedTokenId: targetTile.deedTokenId,
      drandRound: this.latestDrand.round,
      battleReport,
    };
    this.emit('neutral_battle_resolved', `${attacker.callsign}: ${march.outcomeSummary}`, eventPayload);
    this.emit('battle_resolved', `${attacker.callsign}: ${march.outcomeSummary}`, eventPayload);
    this.notify();

    return { ok: true, march, combat, battleReport, tile: targetTile, snapshot: this.getSnapshot() };
  }

  async resolveBattle(body: {
    address: string;
    marchId: string;
    defenderSquad?: Squad;
    defenderTrap?: TrapType;
    defenderSalt?: string | number;
  }) {
    this.getLord(body.address);
    const march = this.marches.find((m) => m.id === body.marchId);
    if (!march) {
      throw new ActionError(`March ${body.marchId} not found`, 404);
    }
    const assertAwaiting = () => {
      if (march.status !== 'awaiting_defender_reveal') {
        throw new ActionError(`March ${march.id} is not awaiting defender reveal (status=${march.status})`, 409);
      }
    };
    assertAwaiting();
    if (
      march.revealedTargetQ === undefined ||
      march.revealedTargetR === undefined ||
      !march.revealedSquad
    ) {
      throw new ActionError('March has not been revealed yet', 400);
    }

    const targetTile = this.getTile(march.revealedTargetQ, march.revealedTargetR);
    const rift = this.getActiveRiftAt(targetTile.q, targetTile.r);
    const defenderAddress =
      rift && rift.status === 'claimed' && rift.claimer && rift.claimer !== march.attacker
        ? rift.claimer
        : targetTile.owner;

    const now = Date.now();
    const attackerLordPre = this.lords[march.attacker];
    const targetOwnerLordPre = targetTile.owner ? this.lords[targetTile.owner] : null;
    const isHostileRift = Boolean(
      rift && rift.status === 'claimed' && rift.claimer && rift.claimer !== march.attacker,
    );
    const sameWarbandAlly = Boolean(
      attackerLordPre?.warbandId &&
        targetOwnerLordPre?.warbandId &&
        attackerLordPre.warbandId === targetOwnerLordPre.warbandId,
    );

    // Fix simultaneous siege self-battle bug: if the attacker already captured this tile
    // (or a Warband ally holds it without a hostile Rift), convert cleanly to friendly reinforcement!
    if (
      !isHostileRift &&
      (targetTile.owner === march.attacker || defenderAddress === march.attacker || sameWarbandAlly)
    ) {
      const addedUnits = totalSquadUnits(march.revealedSquad);
      targetTile.reserveUnits += addedUnits;
      march.status = 'resolved';
      march.revealDeadlineAt = null;
      march.outcomeSummary = `Reinforced (${targetTile.q},${targetTile.r}) with +${addedUnits} critters!`;
      this.emit(
        'troops_reinforced',
        `${attackerLordPre?.callsign ?? march.attacker.slice(0, 6)} reinforced (${targetTile.q},${targetTile.r}) with +${addedUnits} critters!`,
        {
          marchId: march.id,
          q: targetTile.q,
          r: targetTile.r,
          fromQ: march.fromQ,
          fromR: march.fromR,
          targetQ: targetTile.q,
          targetR: targetTile.r,
          attacker: march.attacker,
          addedUnits,
          newReserve: targetTile.reserveUnits,
        },
      );
      this.notify();
      return {
        ok: true,
        march,
        reinforced: true,
        addedUnits,
        newReserve: targetTile.reserveUnits,
        tile: targetTile,
        snapshot: this.getSnapshot(),
      };
    }

    if (!defenderAddress) {
      throw new ActionError('Target has no defender', 400);
    }

    if (this.hasActiveSpawnShield(targetTile, now)) {
      const returnedUnits = this.bounceMarchToOrigin(
        march,
        targetTile,
        totalSquadUnits(march.revealedSquad),
      );
      this.notify();
      return {
        ok: true,
        march,
        deflectedBySpawnVeil: true,
        returnedUnits,
        tile: targetTile,
        snapshot: this.getSnapshot(),
      };
    }

    const expectedCommitment =
      rift && rift.status === 'claimed' && rift.claimer === defenderAddress && rift.claimerCommitment
        ? rift.claimerCommitment
        : targetTile.garrisonCommitment;

    const isPastDeadline = march.revealDeadlineAt !== null && now >= march.revealDeadlineAt;
    const isDefenderCaller = body.address === defenderAddress;

    let defenderSquad: Squad;
    let defenderTrap: TrapType = 0;
    let defenderRouted = false;
    const defenderUnsealed = !expectedCommitment;
    let combatNote: string | null = null;

    // Only a squad sealed before the siege counts; anything else could be picked to counter it.
    if (expectedCommitment && body.defenderSquad && body.defenderSalt !== undefined && isDefenderCaller) {
      defenderSquad = parseSquad(body.defenderSquad);
      defenderTrap = parseTrap(body.defenderTrap ?? 0);

      const { ok } = await verifyGarrisonPoseidon({
        squad: defenderSquad,
        trap: defenderTrap,
        salt: body.defenderSalt,
        expectedCommitment,
      });
      if (!ok) {
        throw new ActionError('Poseidon(6) defender garrison reveal does not match commitment', 400);
      }
      assertAwaiting();
      if (totalSquadUnits(defenderSquad) > targetTile.reserveUnits) {
        const activeReserve = Math.max(0, Math.floor(targetTile.reserveUnits));
        defenderSquad = scaleSquadToSize(defenderSquad, activeReserve);
        combatNote = `Garrison scaled to active reserve (${activeReserve} units)`;
      }
      defenderRouted = false;
    } else if (!expectedCommitment && (isDefenderCaller || isPastDeadline)) {
      const half = Math.floor(targetTile.reserveUnits / 2);
      defenderSquad = {
        vanguard: half,
        ranger: targetTile.reserveUnits - half,
        arcanist: 0,
        raider: 0,
      };
      defenderTrap = 0;
      defenderRouted = false;
    } else if (isPastDeadline || (isDefenderCaller && !body.defenderSquad)) {
      const half = Math.floor(targetTile.reserveUnits / 2);
      defenderSquad = {
        vanguard: half,
        ranger: targetTile.reserveUnits - half,
        arcanist: 0,
        raider: 0,
      };
      defenderTrap = 0;
      defenderRouted = true;
    } else {
      throw new ActionError(
        `Waiting for defender reveal (${Math.max(0, (march.revealDeadlineAt ?? now) - now)}ms remaining)`,
        400,
        { revealRemainingMs: Math.max(0, (march.revealDeadlineAt ?? now) - now) },
      );
    }

    const attackerLord = this.lords[march.attacker];
    const defenderLord = this.lords[defenderAddress];
    const originTile = this.tiles[march.fromR * this.gridSize + march.fromQ] ?? null;
    const marchDist = hexDistance(march.fromQ, march.fromR, targetTile.q, targetTile.r);
    const logistics = computeMarchLogistics(marchDist, originTile?.structures.barracks ?? 0);
    const defenderDomainLinks = targetTile.owner === defenderAddress ? this.countDomainLinks(targetTile) : 0;
    const isClaimedRift = Boolean(rift && rift.status === 'claimed' && rift.tier >= 1);
    const isRivalTile = targetTile.owner === defenderAddress;
    const warbandRally =
      (isClaimedRift || isRivalTile) &&
      this.hasWarbandRallySupport(march.attacker, targetTile.q, targetTile.r);
    const scoutedIntelAdvantage = this.hasFreshScoutIntel(
      march.attacker,
      targetTile.q,
      targetTile.r,
      expectedCommitment,
    );

    // Traps are paid for when they spring; a lord who cannot pay has a dud.
    const springs =
      !defenderRouted &&
      ((defenderTrap === 1 && march.revealedSquad.raider > 0) ||
        (defenderTrap === 2 && march.revealedSquad.arcanist > 0) ||
        defenderTrap === 3);
    let trapCostGold = 0;
    if (springs && defenderLord) {
      const price = TRAP_SPECS[defenderTrap].cost;
      if (defenderLord.gold >= price) {
        trapCostGold = price;
        defenderLord.gold -= price;
      } else if (defenderTrap !== 3) {
        const dud = `${TRAP_SPECS[defenderTrap].name} was a dud (needs ${price}g)`;
        combatNote = combatNote ? `${combatNote} | ${dud}` : dud;
        defenderTrap = 0;
      }
    }
    const roll = this.rollFor(march.id);

    const combat: CombatResult = resolveCombat({
      attacker: march.revealedSquad,
      defender: defenderSquad,
      defenderTrap,
      defenderKeepLevel: targetTile.structures.keep,
      defenderBiome: targetTile.biome,
      defenderRouted,
      defenderUnsealed,
      drandHex: roll.hex,
      activeCataclysm: this.activeCataclysm,
      attackerRelicBonusBps: this.getLordRelicBonusBps(
        march.attacker,
        rift ? 'rift_attack' : 'attack',
        originTile,
      ),
      defenderRelicBonusBps: this.getLordRelicBonusBps(defenderAddress, 'defense', targetTile),
      defenderDomainLinks,
      attackerWarbandRally: warbandRally,
      scoutedIntelAdvantage,
      attackerLogisticsMultiplier: logistics.multiplier,
    });

    march.status = 'resolved';
    let plunderGold = 0;
    let essenceSiphoned = 0;
    let essenceAwarded = 0;
    let lootedRelic: RelicNFT | null = null;
    let deedTransferred: number | null = null;
    let riftClaimed = false;
    const rallySuffix = warbandRally ? ' | Warband Rally +20%!' : '';
    const intelSuffix = scoutedIntelAdvantage ? ' | Scout Intel +10%!' : '';
    const logisticsSuffix = logistics.pct < 100 ? ` | Long March -${logistics.penaltyPct}%` : '';
    const noteSuffix = combatNote ? ` | ${combatNote}` : '';

    if (combat.attackerWins) {
      const wasStronghold = targetTile.isStronghold;
      const wasRivalOwned = targetTile.owner === defenderAddress;

      // Relic PvP Spoils: transfer equipped Relic ownership to conqueror before clearing slot
      if (targetTile.equippedRelicId !== null && attackerLord) {
        const relic = this.relics.find((item) => item.tokenId === targetTile.equippedRelicId);
        if (relic && relic.owner === defenderAddress) {
          relic.owner = attackerLord.address;
          lootedRelic = relic;
          this.emit(
            'relic_looted',
            `${attackerLord.callsign} looted SEP-50 Relic "${relic.name}" (#${relic.tokenId}) from ${defenderLord?.callsign ?? defenderAddress.slice(0, 6)} at (${targetTile.q},${targetTile.r})!`,
            {
              tokenId: relic.tokenId,
              relicKind: relic.kind,
              relicName: relic.name,
              from: defenderAddress,
              to: attackerLord.address,
              q: targetTile.q,
              r: targetTile.r,
            },
          );
        }
      }

      targetTile.owner = march.attacker;
      targetTile.equippedRelicId = null;
      if (!targetTile.deedTokenId) {
        targetTile.deedTokenId = this.nextDeedTokenId++;
      }
      deedTransferred = targetTile.deedTokenId;

      if (wasStronghold) {
        targetTile.isStronghold = false;
        if (defenderLord && attackerLord) {
          // Half the Stronghold bond is plundered, the rest goes back to its owner to rebuild with.
          const bond = Math.min(this.bondCost, defenderLord.bondedGold);
          plunderGold = Math.min(30, bond);
          defenderLord.bondedGold -= bond;
          defenderLord.gold += bond - plunderGold;
          attackerLord.gold += plunderGold;
        }
      }

      // PvP Conquest Essence Siphon (frozen once Crown is claimed)
      if (!this.crownWinner && wasRivalOwned && defenderLord && attackerLord) {
        if (wasStronghold) {
          essenceSiphoned = Math.min(45, Math.max(0, Math.round(defenderLord.essence * 0.22)));
          defenderLord.essence = Math.max(0, defenderLord.essence - essenceSiphoned);
          essenceAwarded = essenceSiphoned;
        } else {
          essenceSiphoned = Math.min(15, Math.max(0, Math.round(defenderLord.essence * 0.1)));
          defenderLord.essence = Math.max(0, defenderLord.essence - essenceSiphoned);
          essenceAwarded = essenceSiphoned;
        }
        attackerLord.essence += essenceAwarded;
      }

      targetTile.reserveUnits = Math.max(1, totalSquadUnits(combat.attackerSurvivors));
      targetTile.recruitQueue = [];
      targetTile.garrisonCommitment = null;
      targetTile.threatTier = 0;
      targetTile.lastHarvestAt = now;
      this.tileEssenceRemainder.delete(`${targetTile.q},${targetTile.r}`);
      this.pruneStalePinnedIntel(targetTile.q, targetTile.r, null);
      this.revealVisionAround(march.attacker, targetTile.q, targetTile.r, getTileVisionRadius(targetTile));

      if (rift && rift.status === 'claimed') {
        rift.claimer = march.attacker;
        rift.claimedAt = now;
        rift.claimerCommitment = null;
        rift.claimerThreatTier = computeThreatTier(combat.attackerSurvivors, 0);
        riftClaimed = true;
        if (attackerLord) attackerLord.riftsClaimed += 1;
        this.autoClaimMatchingBounties(march.attacker, 'break_rift', targetTile.q, targetTile.r);
      }

      if (attackerLord) attackerLord.victories += 1;
      this.autoClaimMatchingBounties(march.attacker, 'conquer_tile', targetTile.q, targetTile.r);
      if (!this.crownWinner) {
        this.checkCrownVictory(march.attacker);
      }

      const siphonSuffix =
        essenceAwarded > 0 ? ` | Siphoned ${essenceSiphoned}E` : '';
      const relicSuffix = lootedRelic ? ` | Looted Relic "${lootedRelic.name}" (#${lootedRelic.tokenId})` : '';
      march.outcomeSummary = `${attackerLord?.callsign ?? march.attacker.slice(0, 6)} conquered (${targetTile.q},${targetTile.r})${defenderRouted ? ' [DEFENDER ROUTED TIMEOUT]' : ''} (${combat.attackerPower} vs ${combat.defenderPower} PWR)${siphonSuffix}${relicSuffix}${rallySuffix}${intelSuffix}${logisticsSuffix}${combat.trapTriggered ? ` | ${combat.trapTriggered}` : ''}${noteSuffix}`;
    } else {
      targetTile.reserveUnits = Math.max(1, totalSquadUnits(combat.defenderSurvivors));
      // Clear commitment after reveal for ZK forward hygiene (defender can re-commit fresh salt)
      targetTile.garrisonCommitment = null;
      targetTile.threatTier = 0;
      this.pruneStalePinnedIntel(targetTile.q, targetTile.r, null);
      if (rift && rift.status === 'claimed' && rift.claimer === defenderAddress) {
        rift.claimerCommitment = null;
        rift.claimerThreatTier = computeThreatTier(combat.defenderSurvivors, 0);
      }
      if (defenderLord) defenderLord.victories += 1;

      march.outcomeSummary = `${defenderLord?.callsign ?? defenderAddress.slice(0, 6)} defended (${targetTile.q},${targetTile.r}) (${combat.defenderPower} vs ${combat.attackerPower} PWR)${rallySuffix}${intelSuffix}${logisticsSuffix}${combat.trapTriggered ? ` | ${combat.trapTriggered}` : ''}${noteSuffix}`;
    }

    const battleReport: BattleReport = {
      attackerName: attackerLord?.callsign ?? march.attacker.slice(0, 6),
      defenderName: defenderLord?.callsign ?? defenderAddress.slice(0, 6),
      targetQ: targetTile.q,
      targetR: targetTile.r,
      isRift: Boolean(rift),
      riftName: rift?.name,
      attackerSquad: { ...march.revealedSquad },
      defenderSquad: { ...defenderSquad },
      attackerPower: combat.attackerPower,
      defenderPower: combat.defenderPower,
      attackerWins: combat.attackerWins,
      trapTriggered: combat.trapTriggered,
      defenderRouted,
      critMultiplierBps: combat.critMultiplierBps,
      drandRound: this.latestDrand.round,
      rollCommit: roll.commit,
      rollSecret: roll.secret,
      ...(trapCostGold > 0 ? { trapCostGold } : {}),
      deedTransferred,
      riftClaimed,
      rewardGold: plunderGold,
      rewardEssence: essenceAwarded,
      essenceSiphoned,
      ...(warbandRally ? { warbandRally: true } : {}),
      ...(scoutedIntelAdvantage ? { scoutedIntelAdvantage: true } : {}),
      ...(logistics.pct < 100 ? { marchLogisticsPct: logistics.pct } : {}),
      ...(combatNote ? { combatNote } : {}),
      ...(lootedRelic ? { lootedRelicId: lootedRelic.tokenId } : {}),
    };

    const eventPayload = {
      marchId: march.id,
      q: targetTile.q,
      r: targetTile.r,
      attacker: march.attacker,
      defender: defenderAddress,
      defenderRouted,
      defenderTrap: TRAP_SPECS[defenderTrap].name,
      defenderDomainLinks,
      warbandRally,
      scoutedIntelAdvantage,
      ...(logistics.pct < 100 ? { marchLogisticsPct: logistics.pct } : {}),
      combatNote,
      plunderGold,
      essenceSiphoned,
      essenceAwarded,
      lootedRelicId: lootedRelic?.tokenId ?? null,
      combat,
      drandRound: this.latestDrand.round,
      battleReport,
    };
    this.emit('pvp_battle_resolved', march.outcomeSummary, eventPayload);
    this.emit('battle_resolved', march.outcomeSummary, eventPayload);
    this.notify();

    return {
      ok: true,
      march,
      combat,
      battleReport,
      defenderRouted,
      defenderDomainLinks,
      warbandRally,
      scoutedIntelAdvantage,
      combatNote,
      plunderGold,
      essenceSiphoned,
      essenceAwarded,
      lootedRelic,
      tile: targetTile,
      rift: rift ?? null,
      snapshot: this.getSnapshot(),
    };
  }

  claimRiftCollapse(body: { address: string; riftId: string }) {
    const lord = this.getLord(body.address);
    const rift = this.rifts.find((rf) => rf.id === body.riftId);
    if (!rift) {
      throw new ActionError(`Rift ${body.riftId} not found`, 404);
    }
    if (rift.status !== 'claimed') {
      throw new ActionError(`Rift ${rift.id} is not claimed (status=${rift.status})`, 400);
    }
    if (rift.claimer !== lord.address) {
      throw new ActionError('Only the current Rift claimer can extract or claim collapse', 403);
    }

    const now = Date.now();
    const earlyExtract = now < rift.collapsesAt;
    if (earlyExtract) {
      const claimedAt = rift.claimedAt ?? rift.spawnedAt;
      const minHoldUntil = claimedAt + Math.round((rift.collapsesAt - claimedAt) * 0.25);
      if (now < minHoldUntil && rift.surgeCount < 1) {
        throw new ActionError(
          'Hold Rift for at least 1 Surge or 25% of collapse timer before early extraction',
          400,
        );
      }
    }

    const { relic, goldBurst, essenceBurst } = this.settleRiftCollapseInternal(
      rift,
      lord.address,
      earlyExtract,
    );
    this.notify();

    return {
      ok: true,
      rift,
      relic,
      goldBurst,
      essenceBurst,
      earlyExtract,
      snapshot: this.getSnapshot(),
    };
  }

  delveRift(body: {
    address: string;
    riftId: string;
    choice: 'smash_boss' | 'sneak_vault';
  }) {
    const lord = this.getLord(body.address);
    const rift = this.rifts.find((rf) => rf.id === body.riftId);
    if (!rift) {
      throw new ActionError(`Rift ${body.riftId} not found`, 404);
    }
    if (rift.status !== 'claimed') {
      throw new ActionError(`Rift ${rift.id} is not claimed (status=${rift.status})`, 400);
    }
    if (rift.claimer !== lord.address) {
      throw new ActionError('Only the current Rift claimer can delve this Rift', 403);
    }
    if (rift.delveChoice) {
      throw new ActionError(
        `Rift ${rift.id} has already been delved (${rift.delveChoice})`,
        409,
      );
    }

    const now = Date.now();
    const minDelveAt = (rift.claimedAt ?? rift.spawnedAt) + this.t(10_000);
    if (now < minDelveAt) {
      const waitSec = Math.ceil((minDelveAt - now) / 1000);
      throw new ActionError(
        `Rift contest window active: delve unlocks in ${formatDuration(waitSec * 1000)}`,
        400,
        { delveRemainingMs: minDelveAt - now },
      );
    }

    const choice = body.choice;
    if (choice !== 'smash_boss' && choice !== 'sneak_vault') {
      throw new ActionError(
        `Invalid delve choice "${String(choice)}": must be "smash_boss" or "sneak_vault"`,
        400,
      );
    }

    const tile = this.getTile(rift.q, rift.r);
    const pulse = this.latestDrand;
    const delveRoll = this.rollFor(`delve:${rift.id}`);
    // Someone else may hold the hex under this Rift; never spend their troops.
    const reserveUnits = tile.owner === lord.address ? tile.reserveUnits : 0;
    let success = true;
    let rewardGold = 0;
    let rewardEssence = 0;
    let lostUnits = 0;
    let outcome = '';

    if (choice === 'smash_boss') {
      const roll = deterministicByte(delveRoll.hex, 11) / 256;
      const wellGuarded = reserveUnits >= rift.tier * DELVE.smashGarrisonPerTier;
      if (roll < (wellGuarded ? DELVE.smashChance : DELVE.smashChanceThin)) {
        success = true;
        rewardGold = DELVE.smashWin.gold * rift.tier;
        rewardEssence = DELVE.smashWin.essence * rift.tier;
        rift.relicBonusBps = DELVE.smashRelicBonusBps;
        outcome = `Vault Boss Smashed! +${rewardGold}g +${rewardEssence}e & Empowered Relic!`;
      } else {
        success = false;
        const rawLoss = Math.min(3, Math.max(1, Math.floor(reserveUnits * 0.25)));
        lostUnits = Math.min(rawLoss, Math.max(0, reserveUnits - 1));
        if (lostUnits > 0) tile.reserveUnits -= lostUnits;
        rewardGold = DELVE.smashLoss.gold * rift.tier;
        rewardEssence = DELVE.smashLoss.essence * rift.tier;
        outcome = `Boss bruised your squad (-${lostUnits} critters), looted +${rewardGold}g +${rewardEssence}e!`;
      }
    } else {
      success = true;
      lostUnits = 0;
      rewardGold = DELVE.sneak.gold * rift.tier;
      rewardEssence = DELVE.sneak.essence * rift.tier;
      rift.collapsesAt += this.t(DELVE.sneakExtraMs);
      outcome = `Sneaky Side-Vault Heist! +${rewardGold}g +${rewardEssence}e & the Rift holds ${formatDuration(this.t(DELVE.sneakExtraMs))} longer!`;
    }

    if (!this.crownWinner) {
      lord.gold += rewardGold;
      lord.essence += rewardEssence;
    } else {
      rewardGold = 0;
      rewardEssence = 0;
    }
    rift.delveChoice = choice;
    rift.delveOutcome = outcome;

    this.emit('rift_delved', `${lord.callsign}: ${outcome}`, {
      riftId: rift.id,
      q: rift.q,
      r: rift.r,
      claimer: lord.address,
      choice,
      success,
      rewardGold,
      rewardEssence,
      lostUnits,
      summary: outcome,
      drandRound: pulse.round,
      rollCommit: delveRoll.commit,
      rollSecret: delveRoll.secret,
    });

    if (!this.crownWinner) {
      this.checkCrownVictory(lord.address);
    }
    this.notify();

    return {
      ok: true,
      rift,
      outcome,
      rewardGold,
      rewardEssence,
      lostUnits,
      success,
      drandRound: pulse.round,
      snapshot: this.getSnapshot(),
    };
  }

  async spawnRiftNow() {
    const activeCount = this.rifts.filter((rf) => rf.status !== 'collapsed').length;
    const effectiveMaxRifts = this.getEffectiveMaxActiveRifts();
    if (activeCount >= effectiveMaxRifts) {
      throw new ActionError(
        `Maximum active Rifts reached (${activeCount}/${effectiveMaxRifts})`,
        409,
      );
    }
    const now = Date.now();
    if (now - this.lastManualRiftSpawnAt < this.t(15_000)) {
      const waitSec = Math.ceil((this.t(15_000) - (now - this.lastManualRiftSpawnAt)) / 1000);
      throw new ActionError(
        `Manual Rift spawn is on cooldown (${formatDuration(waitSec * 1000)} remaining)`,
        429,
      );
    }

    this.latestDrand = await fetchLatestDrandPulse(true);
    this.lastDrandRefreshAt = Date.now();
    const openCount = this.rifts.filter((rf) => rf.status === 'open').length;
    const rift = this.spawnMechanicalRift({
      pulse: this.latestDrand,
      immediateOpen: openCount < 2,
      telegraphMs: this.t(6_000),
    });
    if (!rift) {
      throw new ActionError('No unowned neutral hexes without an active Rift are available', 409);
    }
    const spawnedAt = Date.now();
    this.lastRiftSpawnAt = spawnedAt;
    this.lastManualRiftSpawnAt = spawnedAt;
    this.notify();
    return { ok: true, rift, snapshot: this.getSnapshot() };
  }

  /** Hands leadership on when a leader leaves, and disbands an empty Warband. */
  private leaveWarband(lord: LordProfile): void {
    const warband = this.warbands.find((w) => w.id === lord.warbandId);
    if (!warband) return;
    warband.members = warband.members.filter((m) => m !== lord.address);
    if (warband.members.length === 0) {
      this.warbands = this.warbands.filter((w) => w.id !== warband.id);
    } else if (warband.leader === lord.address) {
      warband.leader = warband.members[0]!;
    }
  }

  createWarband(body: { address: string; name: string }) {
    const lord = this.getLord(body.address);
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 32) : '';
    if (!name) {
      throw new ActionError('Warband name is required');
    }

    if (lord.warbandId) {
      this.leaveWarband(lord);
    }

    const now = Date.now();
    const warband: Warband = {
      id: makeId('wb'),
      name,
      leader: lord.address,
      members: [lord.address],
      warChestGold: 0,
      createdAt: now,
    };
    this.warbands.push(warband);
    lord.warbandId = warband.id;
    this.lastWarbandSwitchAt.set(lord.address, now);

    this.emit('warband_created', `${lord.callsign} founded Warband "${warband.name}".`, {
      warbandId: warband.id,
      leader: lord.address,
      name: warband.name,
    });
    this.notify();
    return { ok: true, warband, snapshot: this.getSnapshot() };
  }

  joinWarband(body: { address: string; warbandId: string }) {
    const lord = this.getLord(body.address);
    if (lord.oathbreaker) {
      throw new ActionError('Oathbreakers cannot join a Warband', 403);
    }
    const warband = this.warbands.find((w) => w.id === body.warbandId);
    if (!warband) {
      throw new ActionError(`Warband ${body.warbandId} not found`, 404);
    }
    if (warband.members.includes(lord.address) && lord.warbandId === warband.id) {
      return { ok: true, warband, snapshot: this.getSnapshot() };
    }
    if (!warband.members.includes(lord.address) && warband.members.length >= 5) {
      throw new ActionError(`Warband "${warband.name}" is full (max 5 members)`, 409);
    }

    const now = Date.now();
    if (lord.warbandId && lord.warbandId !== warband.id) {
      const prevSwitch = this.lastWarbandSwitchAt.get(lord.address) ?? 0;
      if (now - prevSwitch < this.t(60_000)) {
        const waitSec = Math.ceil((this.t(60_000) - (now - prevSwitch)) / 1000);
        throw new ActionError(`Warband switch cooldown active (${formatDuration(waitSec * 1000)} remaining)`, 429);
      }
      this.leaveWarband(lord);
    }

    if (!warband.members.includes(lord.address)) {
      warband.members.push(lord.address);
    }
    lord.warbandId = warband.id;
    this.lastWarbandSwitchAt.set(lord.address, now);

    this.emit('warband_joined', `${lord.callsign} joined Warband "${warband.name}".`, {
      warbandId: warband.id,
      address: lord.address,
    });
    this.notify();
    return { ok: true, warband, snapshot: this.getSnapshot() };
  }

  signTreaty(body: { address: string; partnerAddress: string; bondEach: number }) {
    const lordA = this.getLord(body.address);
    const lordB = this.getLord(body.partnerAddress);
    if (lordA.address === lordB.address) {
      throw new ActionError('Cannot sign a treaty with yourself');
    }
    const bondEach = Number(body.bondEach);
    if (!Number.isInteger(bondEach) || bondEach < 5 || bondEach > 500) {
      throw new ActionError('bondEach must be an integer between 5 and 500 Gold');
    }
    const existing = this.treaties.find(
      (t) =>
        (t.status === 'active' || t.status === 'pending') &&
        ((t.lordA === lordA.address && t.lordB === lordB.address) ||
          (t.lordB === lordA.address && t.lordA === lordB.address)),
    );
    if (existing) {
      throw new ActionError(
        `An active or pending treaty already exists between you and ${lordB.callsign}`,
        409,
      );
    }
    if (lordA.gold < bondEach) {
      throw new ActionError(`Insufficient Gold for treaty bond (need ${bondEach})`);
    }

    // Two-step consent: lock ONLY lordA's bond until lordB explicitly accepts!
    lordA.gold -= bondEach;
    lordA.bondedGold += bondEach;

    const now = Date.now();
    const treaty: StakedTreaty = {
      id: makeId('trty'),
      lordA: lordA.address,
      lordB: lordB.address,
      bondEach,
      signedAt: now,
      expiresAt: now + this.t(5 * 60_000),
      status: 'pending',
    };
    this.treaties.push(treaty);

    this.emit(
      'treaty_proposed',
      `${lordA.callsign} proposed a Staked Treaty to ${lordB.callsign} (${bondEach} Gold bond each, awaiting acceptance).`,
      { treatyId: treaty.id, lordA: lordA.address, lordB: lordB.address, bondEach },
    );
    this.notify();
    return { ok: true, treaty, snapshot: this.getSnapshot() };
  }

  acceptTreaty(body: { address: string; treatyId: string }) {
    const lordB = this.getLord(body.address);
    const treaty = this.treaties.find((t) => t.id === body.treatyId);
    if (!treaty) {
      throw new ActionError(`Treaty ${body.treatyId} not found`, 404);
    }
    if (treaty.status !== 'pending') {
      throw new ActionError(`Treaty ${treaty.id} is not pending (status=${treaty.status})`, 409);
    }
    if (treaty.lordB !== lordB.address) {
      throw new ActionError('Only the invited treaty partner may accept this treaty', 403);
    }

    const now = Date.now();
    const lordA = this.lords[treaty.lordA];
    if (now >= treaty.expiresAt) {
      treaty.status = 'expired';
      if (lordA) {
        const ret = Math.min(lordA.bondedGold, treaty.bondEach);
        lordA.bondedGold -= ret;
        lordA.gold += ret;
      }
      this.emit('treaty_expired', `Pending Staked Treaty ${treaty.id} expired; proposer bond returned.`, {
        treatyId: treaty.id,
      });
      this.notify();
      throw new ActionError('Treaty proposal has expired', 409);
    }

    if (lordB.gold < treaty.bondEach) {
      throw new ActionError(`Insufficient Gold for treaty bond (need ${treaty.bondEach})`);
    }

    lordB.gold -= treaty.bondEach;
    lordB.bondedGold += treaty.bondEach;
    treaty.status = 'active';
    treaty.signedAt = now;
    treaty.expiresAt = now + this.t(5 * 60_000);
    this.clearOwnerSpawnShield(treaty.lordA);
    this.clearOwnerSpawnShield(lordB.address);

    this.emit(
      'treaty_signed',
      `${lordA?.callsign ?? treaty.lordA.slice(0, 6)} & ${lordB.callsign} signed Staked Treaty (${treaty.bondEach} Gold bond each).`,
      { treatyId: treaty.id, lordA: treaty.lordA, lordB: lordB.address, bondEach: treaty.bondEach },
    );
    this.notify();
    return { ok: true, treaty, snapshot: this.getSnapshot() };
  }

  declineTreaty(body: { address: string; treatyId: string }) {
    const caller = this.getLord(body.address);
    const treaty = this.treaties.find((t) => t.id === body.treatyId);
    if (!treaty) {
      throw new ActionError(`Treaty ${body.treatyId} not found`, 404);
    }
    if (treaty.status !== 'pending') {
      throw new ActionError(`Treaty ${treaty.id} is not pending (status=${treaty.status})`, 409);
    }
    if (caller.address !== treaty.lordA && caller.address !== treaty.lordB) {
      throw new ActionError('Only treaty participants may decline or cancel a pending treaty', 403);
    }

    const lordA = this.lords[treaty.lordA];
    if (lordA) {
      const ret = Math.min(lordA.bondedGold, treaty.bondEach);
      lordA.bondedGold -= ret;
      lordA.gold += ret;
    }
    treaty.status = 'declined';

    const cancelled = caller.address === treaty.lordA;
    this.emit(
      'treaty_declined',
      `${caller.callsign} ${cancelled ? 'cancelled' : 'declined'} Staked Treaty ${treaty.id}; proposer bond refunded.`,
      { treatyId: treaty.id, actor: caller.address, cancelled },
    );
    this.notify();
    return { ok: true, treaty, snapshot: this.getSnapshot() };
  }

  postBounty(body: {
    address: string;
    kind: Bounty['kind'];
    targetQ: number;
    targetR: number;
    rewardGold: number;
    fogView?: boolean;
  }) {
    const poster = this.getLord(body.address);
    const tile = this.getTile(body.targetQ, body.targetR);

    if (body.fogView === true) {
      const warbandMembers = getWarbandMemberSet(
        { lords: this.lords, warbands: this.warbands },
        poster.address,
      );
      const exploredSet = this.getExploredKeysWithWarband(poster.address);
      const activeVision = computeActiveVisionSet(this.tiles, poster.address, warbandMembers);
      const targetKey = coordKey(tile.q, tile.r);
      const now = Date.now();
      const isExposed = this.exposedHexes.some(
        (e) => e.expiresAt > now && e.q === tile.q && e.r === tile.r,
      );
      if (!activeVision.has(targetKey) && !exploredSet.has(targetKey) && !isExposed) {
        throw new ActionError('Explore this hex through the mist before posting a bounty on it', 400);
      }
    }

    const validKinds: Bounty['kind'][] = ['break_rift', 'conquer_tile', 'scout_tile'];
    if (!validKinds.includes(body.kind)) {
      throw new ActionError(`Invalid bounty kind: ${String(body.kind)}`);
    }
    const rewardGold = Number(body.rewardGold);
    if (!Number.isInteger(rewardGold) || rewardGold < 10 || rewardGold > 2000) {
      throw new ActionError('rewardGold must be an integer between 10 and 2000');
    }
    if (body.kind === 'conquer_tile' && tile.owner === poster.address) {
      throw new ActionError('Cannot post a conquer_tile bounty on a tile you already own', 400);
    }
    if (body.kind === 'break_rift') {
      const rift = this.getActiveRiftAt(body.targetQ, body.targetR);
      if (rift && rift.claimer === poster.address) {
        throw new ActionError('Cannot post a break_rift bounty on a Rift you already hold', 400);
      }
    }
    const openBountiesByPoster = this.bounties.filter(
      (b) => b.poster === poster.address && b.status === 'open',
    ).length;
    if (openBountiesByPoster >= 10) {
      throw new ActionError('Maximum of 10 open bounties per Lord reached', 409);
    }
    if (poster.gold < rewardGold) {
      throw new ActionError(`Insufficient Gold to escrow ${rewardGold} Gold bounty`);
    }

    poster.gold -= rewardGold;
    poster.bondedGold += rewardGold;

    const bounty: Bounty = {
      id: makeId('bnty'),
      poster: poster.address,
      kind: body.kind,
      targetQ: body.targetQ,
      targetR: body.targetR,
      rewardGold,
      createdAt: Date.now(),
      status: 'open',
    };
    this.bounties.push(bounty);

    this.emit(
      'bounty_posted',
      `${poster.callsign} posted ${rewardGold} Gold Bounty (${body.kind}) on (${body.targetQ},${body.targetR})!`,
      { bountyId: bounty.id, poster: poster.address, kind: body.kind, targetQ: body.targetQ, targetR: body.targetR, rewardGold },
    );
    this.notify();
    return { ok: true, bounty, snapshot: this.getSnapshot() };
  }

  claimBounty(body: { address: string; bountyId: string }) {
    const claimer = this.getLord(body.address);
    const bounty = this.bounties.find((b) => b.id === body.bountyId);
    if (!bounty) {
      throw new ActionError(`Bounty ${body.bountyId} not found`, 404);
    }
    if (bounty.status === 'claimed') {
      if (bounty.claimedBy === claimer.address) {
        return { ok: true, bounty, alreadyClaimed: true, snapshot: this.getSnapshot() };
      }
      throw new ActionError(`Bounty ${bounty.id} was already claimed`, 409);
    }
    if (bounty.status !== 'open') {
      throw new ActionError(`Bounty ${bounty.id} is ${bounty.status}`, 400);
    }
    if (claimer.address === bounty.poster) {
      throw new ActionError('Cannot claim your own bounty', 403);
    }

    const tile = this.getTile(bounty.targetQ, bounty.targetR);
    let satisfied = false;
    if (bounty.kind === 'conquer_tile') {
      satisfied = tile.owner === claimer.address;
    } else if (bounty.kind === 'break_rift') {
      satisfied = this.rifts.some(
        (rf) => rf.q === bounty.targetQ && rf.r === bounty.targetR && rf.claimer === claimer.address,
      );
    } else if (bounty.kind === 'scout_tile') {
      satisfied = this.scouts.some(
        (s) =>
          s.q === bounty.targetQ &&
          s.r === bounty.targetR &&
          s.attacker === claimer.address &&
          s.status === 'answered',
      );
    }

    if (!satisfied) {
      throw new ActionError(`Bounty condition (${bounty.kind}) at (${bounty.targetQ},${bounty.targetR}) is not yet satisfied`, 400);
    }

    const poster = this.lords[bounty.poster];
    if (poster) {
      poster.bondedGold = Math.max(0, poster.bondedGold - bounty.rewardGold);
    }
    claimer.gold += bounty.rewardGold;
    bounty.status = 'claimed';
    bounty.claimedBy = claimer.address;

    this.emit(
      'bounty_claimed',
      `${claimer.callsign} claimed ${bounty.rewardGold} Gold Bounty (${bounty.kind}) at (${bounty.targetQ},${bounty.targetR})!`,
      { bountyId: bounty.id, claimer: claimer.address, rewardGold: bounty.rewardGold },
    );
    this.notify();
    return { ok: true, bounty, snapshot: this.getSnapshot() };
  }

  cancelBounty(body: { address: string; bountyId: string }) {
    const caller = this.getLord(body.address);
    const bounty = this.bounties.find((b) => b.id === body.bountyId);
    if (!bounty) {
      throw new ActionError(`Bounty ${body.bountyId} not found`, 404);
    }
    if (bounty.poster !== caller.address) {
      throw new ActionError('Only the bounty poster may cancel this bounty', 403);
    }
    if (bounty.status !== 'open') {
      throw new ActionError(`Bounty ${bounty.id} is already ${bounty.status}`, 409);
    }

    const refund = Math.min(caller.bondedGold, bounty.rewardGold);
    caller.bondedGold -= refund;
    caller.gold += refund;
    bounty.status = 'cancelled';

    this.emit(
      'bounty_refunded',
      `${caller.callsign} cancelled Bounty ${bounty.id} (${bounty.kind} at (${bounty.targetQ},${bounty.targetR})); ${refund} Gold refunded.`,
      {
        bountyId: bounty.id,
        poster: caller.address,
        kind: bounty.kind,
        q: bounty.targetQ,
        r: bounty.targetR,
        refundGold: refund,
        reason: 'cancelled_by_poster',
      },
    );
    this.notify();
    return { ok: true, bounty, refundedGold: refund, snapshot: this.getSnapshot() };
  }

  placeBeacon(params: {
    address: string;
    q: number;
    r: number;
    kind: BeaconKind;
    note?: string;
    fogView?: boolean;
  }) {
    const author = this.getLord(params.address);
    const q = Number(params.q);
    const r = Number(params.r);
    if (!Number.isInteger(q) || !Number.isInteger(r)) {
      throw new ActionError('Beacon coordinates (q, r) must be integers', 400);
    }
    const tile = this.getTile(q, r);

    const validKinds: BeaconKind[] = ['rally', 'rift', 'danger'];
    if (!validKinds.includes(params.kind)) {
      throw new ActionError(`Invalid beacon kind: ${String(params.kind)}`, 400);
    }

    if (params.fogView === true) {
      const warbandMembers = getWarbandMemberSet(
        { lords: this.lords, warbands: this.warbands },
        author.address,
      );
      const exploredSet = this.getExploredKeysWithWarband(author.address);
      const activeVision = computeActiveVisionSet(this.tiles, author.address, warbandMembers);
      const targetKey = coordKey(tile.q, tile.r);
      if (!activeVision.has(targetKey) && !exploredSet.has(targetKey)) {
        throw new ActionError('Explore that hex before placing a beacon', 400);
      }
    }

    const now = Date.now();
    this.beacons = this.beacons.filter((b) => b.expiresAt > now);

    // Replace existing beacon by same author on the same hex
    this.beacons = this.beacons.filter(
      (b) => !(b.author === author.address && b.q === tile.q && b.r === tile.r),
    );

    // Cap at 3 active beacons per player (evict oldest by this author)
    const authorBeacons = this.beacons
      .filter((b) => b.author === author.address)
      .sort((a, b) => a.createdAt - b.createdAt);
    while (authorBeacons.length >= 3) {
      const oldest = authorBeacons.shift();
      if (oldest) {
        this.beacons = this.beacons.filter((b) => b.id !== oldest.id);
      }
    }

    const sanitizedNote =
      params.note !== undefined ? sanitizeDisplayText(params.note, 48, '') : '';

    const beacon: TacticalBeacon = {
      id: makeId('bcn'),
      q: tile.q,
      r: tile.r,
      kind: params.kind,
      author: author.address,
      authorCallsign: author.callsign,
      warbandId: author.warbandId ?? null,
      ...(sanitizedNote ? { note: sanitizedNote } : {}),
      createdAt: now,
      expiresAt: now + this.t(90_000),
    };
    this.beacons.push(beacon);

    // Deliberately kept strictly in beacons[] (no global event emission) for zero fog leaks.
    this.notify();

    const viewerWarbandId = author.warbandId ?? null;
    const visibleBeacons = this.beacons.filter(
      (b) =>
        b.author === author.address ||
        (viewerWarbandId !== null && b.warbandId === viewerWarbandId),
    );

    return {
      ok: true as const,
      beacon,
      beacons: visibleBeacons,
      snapshot: params.fogView ? this.getSnapshotForViewer(author.address) : this.getSnapshot(),
    };
  }

  broadcastLocation(params: {
    address: string;
    q: number;
    r: number;
    fogView?: boolean;
  }) {
    const lord = this.getLord(params.address);
    const q = Number(params.q);
    const r = Number(params.r);
    if (!Number.isInteger(q) || !Number.isInteger(r)) {
      throw new ActionError('Coordinates (q, r) must be integers', 400);
    }
    const tile = this.getTile(q, r);
    const now = Date.now();
    this.exposedHexes = this.exposedHexes.filter((e) => e.expiresAt > now);

    const last = this.lastBroadcastByLord[lord.address] ?? 0;
    if (now - last < this.t(BROADCAST_LOCATION_COOLDOWN_MS)) {
      const remSec = Math.ceil((this.t(BROADCAST_LOCATION_COOLDOWN_MS) - (now - last)) / 1000);
      throw new ActionError(`Broadcast cooldown active (${formatDuration(remSec * 1000)} remaining)`, 400);
    }

    if (params.fogView !== false) {
      const warbandMembers = getWarbandMemberSet(
        { lords: this.lords, warbands: this.warbands },
        lord.address,
      );
      const exploredSet = this.getExploredKeysWithWarband(lord.address);
      const activeVision = computeActiveVisionSet(this.tiles, lord.address, warbandMembers);
      const targetKey = coordKey(tile.q, tile.r);
      if (!activeVision.has(targetKey) && !exploredSet.has(targetKey)) {
        throw new ActionError('Explore that hex before broadcasting it to the realm', 400);
      }
    }

    if (this.exposedHexes.some((e) => e.q === tile.q && e.r === tile.r)) {
      throw new ActionError('That hex is already exposed to the realm', 400);
    }

    if (lord.gold < BROADCAST_LOCATION_COST) {
      throw new ActionError(
        `Insufficient Gold to expose hex (requires ${BROADCAST_LOCATION_COST}g)`,
        400,
      );
    }

    lord.gold -= BROADCAST_LOCATION_COST;
    this.lastBroadcastByLord[lord.address] = now;

    const exposedHex: ExposedHex = {
      q: tile.q,
      r: tile.r,
      exposedBy: lord.address,
      exposedByCallsign: lord.callsign,
      exposedAt: now,
      expiresAt: now + this.t(BROADCAST_LOCATION_TTL_MS),
    };
    this.exposedHexes.push(exposedHex);

    this.emit(
      'location_exposed',
      `${lord.callsign} exposed (${tile.q},${tile.r}) to the entire Realm for 3m!`,
      {
        q: tile.q,
        r: tile.r,
        exposedBy: lord.address,
        exposedByCallsign: lord.callsign,
        exposedAt: now,
        expiresAt: exposedHex.expiresAt,
      },
    );
    this.notify();

    return {
      ok: true as const,
      exposedHex,
      exposedHexes: this.exposedHexes.slice(),
      costGold: BROADCAST_LOCATION_COST,
      cooldownMs: this.t(BROADCAST_LOCATION_COOLDOWN_MS),
      snapshot:
        params.fogView === true ? this.getSnapshotForViewer(lord.address) : this.getSnapshot(),
    };
  }

  private getMapChartSecret(): string {
    if (process.env.MAP_CHART_SECRET) {
      return process.env.MAP_CHART_SECRET;
    }
    // This repo is public, so a fixed fallback would let anyone forge a chart of the whole map
    if (!process.env.DEPLOYER_SECRET) return RANDOM_MAP_CHART_SECRET;
    return createHash('sha256')
      .update('hex-and-dagger-map-chart-v1:' + process.env.DEPLOYER_SECRET)
      .digest('hex');
  }

  private signMapChart(payload: {
    version: 1;
    realmId: number;
    seasonNumber: number;
    gridSize: number;
    exportedBy: string;
    coords: Array<[number, number]>;
  }): string {
    return createHmac('sha256', this.getMapChartSecret())
      .update(
        JSON.stringify({
          v: payload.version,
          realmId: payload.realmId,
          seasonNumber: payload.seasonNumber,
          gridSize: payload.gridSize,
          exportedBy: payload.exportedBy,
          coords: payload.coords,
        }),
      )
      .digest('hex');
  }

  exportMapChart(address: string): CartographerChart {
    const lord = this.getLord(address);
    const warbandMembers = getWarbandMemberSet(
      { lords: this.lords, warbands: this.warbands },
      lord.address,
    );
    const exploredKeys = this.getExploredKeysWithWarband(lord.address);
    const activeVision = computeActiveVisionSet(this.tiles, lord.address, warbandMembers);

    const uniqueKeys = new Set<string>();
    for (const k of exploredKeys) uniqueKeys.add(k);
    for (const k of activeVision) uniqueKeys.add(k);

    const coords: Array<[number, number]> = [];
    for (const key of uniqueKeys) {
      const parts = key.split(',');
      if (parts.length !== 2) continue;
      const q = Number(parts[0]);
      const r = Number(parts[1]);
      if (
        Number.isInteger(q) &&
        Number.isInteger(r) &&
        q >= 0 &&
        q < this.gridSize &&
        r >= 0 &&
        r < this.gridSize
      ) {
        coords.push([q, r]);
      }
    }

    coords.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const cappedCoords = coords.slice(0, this.gridSize * this.gridSize);

    const signature = this.signMapChart({
      version: 1,
      realmId: this.realmId,
      seasonNumber: this.seasonNumber,
      gridSize: this.gridSize,
      exportedBy: lord.address,
      coords: cappedCoords,
    });

    return {
      version: 1,
      realmId: this.realmId,
      seasonNumber: this.seasonNumber,
      gridSize: this.gridSize,
      exportedBy: lord.address,
      exportedByCallsign: lord.callsign,
      exportedAt: Date.now(),
      coords: cappedCoords,
      signature,
    };
  }

  importMapChart(
    address: string,
    chart: CartographerChart,
    options?: { fogView?: boolean },
  ) {
    const lord = this.getLord(address);
    if (!chart || typeof chart !== 'object' || Array.isArray(chart)) {
      throw new ActionError('Invalid map chart payload', 400);
    }
    if (chart.version !== 1) {
      throw new ActionError('Unsupported map chart version', 400);
    }
    if (chart.realmId !== this.realmId) {
      throw new ActionError(
        `Map chart belongs to Realm #${String(chart.realmId)}, not Realm #${this.realmId}`,
        400,
      );
    }
    if (chart.seasonNumber !== this.seasonNumber) {
      throw new ActionError(
        `Map chart belongs to Season ${String(chart.seasonNumber)}, not Season ${this.seasonNumber}`,
        400,
      );
    }
    if (chart.gridSize !== this.gridSize) {
      throw new ActionError('Map chart gridSize does not match this Realm', 400);
    }
    if (typeof chart.exportedBy !== 'string' || !chart.exportedBy.trim()) {
      throw new ActionError('Map chart missing exportedBy', 400);
    }
    if (!Array.isArray(chart.coords) || chart.coords.length > this.gridSize * this.gridSize) {
      throw new ActionError('Map chart coords array is invalid or oversized', 400);
    }
    const validatedCoords: Array<[number, number]> = [];
    for (const entry of chart.coords) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        !Number.isInteger(entry[0]) ||
        !Number.isInteger(entry[1]) ||
        entry[0] < 0 ||
        entry[0] >= this.gridSize ||
        entry[1] < 0 ||
        entry[1] >= this.gridSize
      ) {
        throw new ActionError('Map chart contains invalid coordinate entry', 400);
      }
      validatedCoords.push([entry[0], entry[1]]);
    }
    if (typeof chart.signature !== 'string' || !/^[0-9a-f]{64}$/i.test(chart.signature)) {
      throw new ActionError('Invalid or tampered map chart signature', 400);
    }

    const expectedHex = this.signMapChart({
      version: 1,
      realmId: chart.realmId,
      seasonNumber: chart.seasonNumber,
      gridSize: chart.gridSize,
      exportedBy: chart.exportedBy,
      coords: validatedCoords,
    });
    const sigBuf = Buffer.from(chart.signature.toLowerCase(), 'hex');
    const expBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw new ActionError('Invalid or tampered map chart signature', 400);
    }

    let set = this.exploredByLord.get(lord.address);
    if (!set) {
      set = new Set<string>();
      this.exploredByLord.set(lord.address, set);
    }
    let importedCount = 0;
    for (const [q, r] of validatedCoords) {
      const key = coordKey(q, r);
      if (!set.has(key)) {
        set.add(key);
        importedCount += 1;
      }
    }
    if (importedCount > 0) {
      this.notify();
    }

    return {
      ok: true as const,
      importedCount,
      totalExplored: set.size,
      exportedByCallsign:
        typeof chart.exportedByCallsign === 'string' && chart.exportedByCallsign.trim()
          ? chart.exportedByCallsign.trim()
          : chart.exportedBy.slice(0, 8),
      snapshot: options?.fogView ? this.getSnapshotForViewer(lord.address) : this.getSnapshot(),
    };
  }
}
