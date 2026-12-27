import { Keypair } from '@stellar/stellar-sdk';
import WebSocket from 'ws';
import {
  proveGarrisonCommit,
  proveScoutResponse,
  proveStealthMarch,
  randomFieldSalt,
} from '@hex-and-dagger/circuits/prover';
import {
  getMaxMarchRange,
  hexDistance,
  hexNeighbors,
  totalSquadUnits,
  type BeaconKind,
  type Bounty,
  type CartographerChart,
  type ExposedHex,
  type GameEvent,
  type GrandLadderEntry,
  type GrandLadderResponse,
  type LordProfile,
  type ProofReceipt,
  type RealmSnapshot,
  type RealmSummary,
  type RecruitOrder,
  type RelicNFT,
  type RiftDungeon,
  type RiftEchoHint,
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

export interface GarrisonWitness {
  q: number;
  r: number;
  squad: Squad;
  trap: TrapType;
  salt: string;
  commitment: string;
  threatTier: number;
}

export interface MarchWitness {
  marchId: string;
  fromQ: number;
  fromR: number;
  targetQ: number;
  targetR: number;
  squad: Squad;
  salt: string;
  marchCommitment: string;
  etaAt: number;
}

/** @deprecated Use canonical `RiftEchoHint` from `@hex-and-dagger/game-core`. */
export type RiftEchoInfo = RiftEchoHint;

/** @deprecated Use canonical `RealmSummary` from `@hex-and-dagger/game-core`. */
export type ShardSummaryWithCapacity = RealmSummary;

export interface RecommendedShardResult {
  recommendedRealmId: number;
  shard: RealmSummary | null;
  realms: RealmSummary[];
}

export { hexNeighbors, type GrandLadderEntry, type GrandLadderResponse, type RiftEchoHint };

export interface HexDaggerAgentOptions {
  nodeUrl?: string;
  realmId?: number;
  secretKey?: string;
  callsign?: string;
  color?: string;
  isAgent?: boolean;
  signRequests?: boolean;
  /** Leave out hexes you have not explored (default). False lists them as blank `unexplored` tiles. */
  fogMode?: boolean;
  /** The server's HEX_OBSERVER_KEY. For test runs: `getRealm` and `getEvents` then ignore the fog. */
  observerKey?: string;
}

export interface DefenseWatcherOptions {
  pollIntervalMs?: number;
  onScoutAnswered?: (scout: ScoutRequest, proofReceipt: ProofReceipt) => void;
  onBattleResolved?: (march: StealthMarch, outcome: unknown) => void;
  onError?: (err: Error) => void;
}

function coordKey(q: number, r: number): string {
  return `${q},${r}`;
}

export class HexDaggerAgent {
  readonly keypair: Keypair;
  readonly address: string;
  readonly nodeUrl: string;
  readonly realmId: number;
  readonly callsign: string;
  readonly color?: string;
  readonly isAgent: boolean;
  readonly signRequests: boolean;
  readonly fogMode: boolean;
  private readonly observerKey?: string;
  private viewToken: { token: string; expiresAt: number } | null = null;

  private garrisons = new Map<string, GarrisonWitness>();
  private marches = new Map<string, MarchWitness>();
  private defenseTimer: ReturnType<typeof setInterval> | null = null;
  private handlingScouts = new Set<string>();
  private handlingMarches = new Set<string>();
  private handledMarches = new Set<string>();
  private marchErrorCounts = new Map<string, number>();

  constructor(opts: HexDaggerAgentOptions = {}) {
    this.keypair = opts.secretKey ? Keypair.fromSecret(opts.secretKey) : Keypair.random();
    this.address = this.keypair.publicKey();
    this.nodeUrl = (opts.nodeUrl ?? 'http://localhost:3001').replace(/\/+$/, '');
    this.realmId = opts.realmId ?? 1;
    this.callsign = opts.callsign ?? `Agent-${this.address.slice(0, 6)}`;
    this.color = opts.color;
    this.isAgent = opts.isAgent ?? true;
    this.signRequests = opts.signRequests ?? true;
    this.fogMode = opts.fogMode ?? true;
    this.observerKey = opts.observerKey;
  }

  get secretKey(): string {
    return this.keypair.secret();
  }

  getGarrisonWitness(q: number, r: number): GarrisonWitness | undefined {
    return this.garrisons.get(coordKey(q, r));
  }

  getMarchWitness(marchId: string): MarchWitness | undefined {
    return this.marches.get(marchId);
  }

  listGarrisonWitnesses(): GarrisonWitness[] {
    return Array.from(this.garrisons.values());
  }

  listMarchWitnesses(): MarchWitness[] {
    return Array.from(this.marches.values());
  }

  private signHeaders(serializedBody: string): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-stellar-address': this.address,
    };
    if (this.signRequests) {
      const timestamp = String(Date.now());
      const payload = Buffer.from(`${timestamp}:${serializedBody}`, 'utf8');
      const sig = this.keypair.sign(payload).toString('base64');
      headers['x-stellar-timestamp'] = timestamp;
      headers['x-stellar-signature'] = sig;
    }
    return headers;
  }

  /** Signs in for reading this agent's own fogged map. The token lasts a day, or until the node restarts. */
  private async getViewToken(): Promise<string> {
    if (!this.viewToken || this.viewToken.expiresAt - Date.now() < 60_000) {
      this.viewToken = await this.postAction<{ token: string; expiresAt: number }>('view-token', {});
    }
    return this.viewToken.token;
  }

  /** Reads something that depends on what this agent has explored. */
  private async getAsViewer<T>(path: string): Promise<T> {
    if (this.observerKey) {
      return this.getJson(path, { 'x-hex-observer-key': this.observerKey });
    }
    const token = await this.getViewToken();
    try {
      return await this.getJson(path, { 'x-hex-view-token': token });
    } catch (err) {
      if (!(err instanceof Error) || !err.message.includes('(401)')) throw err;
      this.viewToken = null; // the node restarted
      return this.getJson(path, { 'x-hex-view-token': await this.getViewToken() });
    }
  }

  private async getJson<T>(path: string, headers: Record<string, string> = {}): Promise<T> {
    const res = await fetch(`${this.nodeUrl}${path}`, { headers });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(`GET ${path} failed (${res.status}): ${String(data.error ?? res.statusText)}`);
    }
    return data as T;
  }

  private async postAction<T>(action: string, body: Record<string, unknown>): Promise<T> {
    const fullBody = {
      realmId: this.realmId,
      address: this.address,
      ...(this.fogMode ? { sparse: true } : {}),
      ...body,
    };
    const serializedBody = JSON.stringify(fullBody);
    const res = await fetch(`${this.nodeUrl}/api/action/${action}`, {
      method: 'POST',
      headers: this.signHeaders(serializedBody),
      body: serializedBody,
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok || data.ok === false) {
      throw new Error(
        `POST /api/action/${action} failed (${res.status}): ${String(data.error ?? res.statusText)}`,
      );
    }
    return data as T;
  }

  // ==========================================================================
  // Read & Realtime Watch APIs
  // ==========================================================================

  async getHealth(): Promise<{
    ok: boolean;
    realmId: number;
    realmCount?: number;
    serverTime: number;
    latestDrand: RealmSnapshot['latestDrand'];
  }> {
    return this.getJson('/api/health');
  }

  async listRealms(): Promise<ShardSummaryWithCapacity[]> {
    const res = await this.getJson<{ realms: ShardSummaryWithCapacity[] }>('/api/realms');
    return res.realms;
  }

  async findRecommendedShard(): Promise<RecommendedShardResult> {
    const res = await this.getJson<{
      realms: ShardSummaryWithCapacity[];
      recommendedRealmId?: number;
    }>('/api/realms');
    const realms = Array.isArray(res.realms) ? res.realms : [];
    const recommendedRealmId =
      typeof res.recommendedRealmId === 'number' && res.recommendedRealmId > 0
        ? res.recommendedRealmId
        : (realms[0]?.realmId ?? this.realmId);
    const shard = realms.find((r) => r.realmId === recommendedRealmId) ?? null;
    return { recommendedRealmId, shard, realms };
  }

  async getGrandLadder(opts?: {
    limit?: number;
    offset?: number;
    search?: string;
  }): Promise<GrandLadderResponse> {
    const params = new URLSearchParams();
    if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts?.offset !== undefined) params.set('offset', String(opts.offset));
    if (opts?.search) params.set('search', opts.search);
    const qs = params.toString();
    return this.getJson<GrandLadderResponse>(`/api/ladder${qs ? `?${qs}` : ''}`);
  }

  async spawnRealm(opts?: {
    name?: string;
    highStakes?: boolean;
    gridSize?: 16 | 24;
    /** 'blitz' lasts about ten minutes, 'campaign' two weeks. */
    pace?: 'blitz' | 'campaign';
  }): Promise<{ ok: true; realm: RealmSummary; realms: RealmSummary[] }> {
    const res = await fetch(`${this.nodeUrl}/api/realms/spawn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok || data.ok === false) {
      throw new Error(
        `POST /api/realms/spawn failed (${res.status}): ${String(data.error ?? res.statusText)}`,
      );
    }
    return data as { ok: true; realm: RealmSummary; realms: RealmSummary[] };
  }

  async getRealm(realmId = this.realmId): Promise<RealmSnapshot> {
    return this.getAsViewer(`/api/realm?realmId=${realmId}${this.fogMode ? '&sparse=1' : ''}`);
  }

  async getEvents(since = 0, realmId = this.realmId): Promise<GameEvent[]> {
    const res = await this.getAsViewer<{ events: GameEvent[] }>(
      `/api/events?realmId=${realmId}&since=${since}`,
    );
    return res.events;
  }

  /**
   * Streams live snapshots over WebSocket for this agent's realmId and delivers new GameEvents in order.
   * Returns a stop() cleanup function.
   */
  watchEvents(
    onEvent: (event: GameEvent, snapshot: RealmSnapshot) => void,
    onSnapshot?: (snapshot: RealmSnapshot) => void,
    onRealms?: (realms: RealmSummary[]) => void,
  ): () => void {
    const ws = new WebSocket(this.nodeUrl.replace(/^http/, 'ws') + '/ws');
    let lastEventId = 0;

    ws.on('open', () => {
      this.viewToken = null; // a reconnect often means the node restarted
      this.getViewToken()
        .then((viewToken) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(
            JSON.stringify({ type: 'subscribe', realmId: this.realmId, viewToken, sparse: this.fogMode }),
          );
        })
        .catch((err) => {
          console.warn('[agent-sdk] Could not sign in to watch the realm:', err instanceof Error ? err.message : err);
          ws.close();
        });
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          realmId?: number;
          data: unknown;
        };
        if (msg.type === 'realms' && Array.isArray(msg.data)) {
          onRealms?.(msg.data as RealmSummary[]);
          return;
        }
        if (
          msg.type === 'snapshot' &&
          msg.data &&
          (msg.realmId === undefined || msg.realmId === this.realmId)
        ) {
          const snap = msg.data as RealmSnapshot;
          onSnapshot?.(snap);
          for (const evt of snap.recentEvents) {
            if (evt.id > lastEventId) {
              lastEventId = evt.id;
              onEvent(evt, snap);
            }
          }
        }
      } catch {
        // Ignore malformed messages
      }
    });

    return () => {
      ws.close();
    };
  }

  // ==========================================================================
  // Core Game Actions (with automatic local BN254 Groth16 proving)
  // ==========================================================================

  async register(opts?: {
    callsign?: string;
    color?: string;
    isAgent?: boolean;
  }): Promise<{ ok: true; lord: LordProfile; snapshot: RealmSnapshot }> {
    return this.postAction('register', {
      callsign: opts?.callsign ?? this.callsign,
      color: opts?.color ?? this.color,
      isAgent: opts?.isAgent ?? this.isAgent,
    });
  }

  async claimStronghold(
    q: number,
    r: number,
    squad: Squad,
    trap: TrapType = 0,
  ): Promise<{
    ok: true;
    tile: TileState;
    proofReceipt: ProofReceipt;
    witness: GarrisonWitness;
    proveTimeMs: number;
    snapshot: RealmSnapshot;
  }> {
    const salt = randomFieldSalt();
    const proved = await proveGarrisonCommit({
      vanguard: squad.vanguard,
      ranger: squad.ranger,
      arcanist: squad.arcanist,
      raider: squad.raider,
      trap,
      salt,
      maxTotalUnits: 10,
    });

    const res = await this.postAction<{
      ok: true;
      tile: TileState;
      proofReceipt: ProofReceipt;
      snapshot: RealmSnapshot;
    }>('claim-stronghold', {
      q,
      r,
      commitment: proved.commitment,
      threatTier: proved.threatTier,
      proof: proved.proof,
      publicSignals: proved.publicSignals,
      provingMs: proved.proveTimeMs,
    });

    const witness: GarrisonWitness = {
      q,
      r,
      squad: { ...squad },
      trap,
      salt,
      commitment: proved.commitment,
      threatTier: proved.threatTier,
    };
    this.garrisons.set(coordKey(q, r), witness);

    return {
      ...res,
      witness,
      proveTimeMs: proved.proveTimeMs,
    };
  }

  async upgradeStructure(
    q: number,
    r: number,
    structure: StructureKind,
  ): Promise<{ ok: true; tile: TileState; cost: number; snapshot: RealmSnapshot }> {
    return this.postAction('upgrade-structure', { q, r, structure });
  }

  async recruit(
    q: number,
    r: number,
    unit: UnitKey,
    count: number,
  ): Promise<{ ok: true; order: RecruitOrder; tile: TileState; snapshot: RealmSnapshot }> {
    return this.postAction('recruit', { q, r, unit, count });
  }

  async exploreTile(
    q: number,
    r: number,
    opts?: { scanHash?: string; sparse?: boolean },
  ): Promise<{
    ok: true;
    newlyExplored?: boolean;
    alreadyExplored?: boolean;
    q: number;
    r: number;
    discovered?: {
      biome: string;
      hasRift: boolean;
      riftName?: string | null;
      hasRivalKeep: boolean;
      rivalCallsign?: string | null;
      neutralUnits: number;
    };
    bonusGold?: number;
    scanEnergy?: number;
    maxScanEnergy?: number;
    riftEcho?: RiftEchoInfo | null;
    snapshot: RealmSnapshot;
  }> {
    return this.postAction('explore-tile', {
      q,
      r,
      ...(opts?.scanHash ? { scanHash: opts.scanHash } : {}),
      ...(opts?.sparse !== undefined ? { sparse: opts.sparse } : {}),
    });
  }

  async harvest(
    q: number,
    r: number,
  ): Promise<{
    ok: true;
    harvestedGold: number;
    harvestedEssence: number;
    upkeepDeducted?: number;
    domainLinks?: number;
    lord: LordProfile;
    snapshot: RealmSnapshot;
  }> {
    return this.postAction('harvest', { q, r });
  }

  async harvestAll(): Promise<{
    ok: true;
    totalGold: number;
    totalEssence: number;
    upkeepDeducted?: number;
    tilesHarvested: Array<{
      q: number;
      r: number;
      gold: number;
      essence: number;
      domainLinks: number;
    }>;
    lord: LordProfile;
    snapshot: RealmSnapshot;
  }> {
    return this.postAction('harvest-all', {});
  }

  async commitGarrison(
    q: number,
    r: number,
    squad: Squad,
    trap: TrapType = 0,
    maxTotalUnits?: number,
  ): Promise<{
    ok: true;
    tile: TileState;
    rift: RiftDungeon | null;
    proofReceipt: ProofReceipt;
    witness: GarrisonWitness;
    proveTimeMs: number;
    snapshot: RealmSnapshot;
  }> {
    let cap = maxTotalUnits;
    if (cap === undefined) {
      const realm = await this.getRealm();
      const tile = realm.tiles.find((t) => t.q === q && t.r === r);
      cap = tile ? Math.max(totalSquadUnits(squad), tile.reserveUnits) : totalSquadUnits(squad);
    }

    const salt = randomFieldSalt();
    const proved = await proveGarrisonCommit({
      vanguard: squad.vanguard,
      ranger: squad.ranger,
      arcanist: squad.arcanist,
      raider: squad.raider,
      trap,
      salt,
      maxTotalUnits: cap,
    });

    const res = await this.postAction<{
      ok: true;
      tile: TileState;
      rift: RiftDungeon | null;
      proofReceipt: ProofReceipt;
      snapshot: RealmSnapshot;
    }>('commit-garrison', {
      q,
      r,
      commitment: proved.commitment,
      threatTier: proved.threatTier,
      proof: proved.proof,
      publicSignals: proved.publicSignals,
      provingMs: proved.proveTimeMs,
    });

    const witness: GarrisonWitness = {
      q,
      r,
      squad: { ...squad },
      trap,
      salt,
      commitment: proved.commitment,
      threatTier: proved.threatTier,
    };
    this.garrisons.set(coordKey(q, r), witness);

    return {
      ...res,
      witness,
      proveTimeMs: proved.proveTimeMs,
    };
  }

  async requestScout(
    q: number,
    r: number,
    queryType: ScoutQueryType,
    threshold: number,
  ): Promise<{
    ok: true;
    unsealed?: boolean;
    scoutRequest?: ScoutRequest;
    reserveUnits?: number;
    q?: number;
    r?: number;
    message?: string;
    snapshot: RealmSnapshot;
  }> {
    return this.postAction('request-scout', { q, r, queryType, threshold });
  }

  async respondScout(
    requestId: string,
    scoutHint?: Pick<ScoutRequest, 'q' | 'r' | 'queryType' | 'threshold'>,
  ): Promise<{
    ok: true;
    scoutRequest: ScoutRequest;
    proofReceipt: ProofReceipt;
    proveTimeMs: number;
    snapshot: RealmSnapshot;
  }> {
    let target = scoutHint;
    if (!target) {
      const realm = await this.getRealm();
      const found = realm.scouts.find((s) => s.id === requestId);
      if (!found) {
        throw new Error(`ScoutRequest ${requestId} not found in realm snapshot`);
      }
      target = found;
    }

    const witness = this.garrisons.get(coordKey(target.q, target.r));
    if (!witness) {
      throw new Error(
        `No local garrison witness stored for tile (${target.q},${target.r}) to answer scout ${requestId}`,
      );
    }

    const proved = await proveScoutResponse({
      vanguard: witness.squad.vanguard,
      ranger: witness.squad.ranger,
      arcanist: witness.squad.arcanist,
      raider: witness.squad.raider,
      trap: witness.trap,
      salt: witness.salt,
      commitment: witness.commitment,
      queryType: target.queryType,
      threshold: target.threshold,
    });

    const res = await this.postAction<{
      ok: true;
      scoutRequest: ScoutRequest;
      proofReceipt: ProofReceipt;
      snapshot: RealmSnapshot;
    }>('respond-scout', {
      requestId,
      meetsThreshold: proved.meetsThreshold,
      proof: proved.proof,
      publicSignals: proved.publicSignals,
      provingMs: proved.proveTimeMs,
    });

    return {
      ...res,
      proveTimeMs: proved.proveTimeMs,
    };
  }

  async launchStealthMarch(
    fromQ: number,
    fromR: number,
    targetQ: number,
    targetR: number,
    squad: Squad,
    maxRange?: number,
  ): Promise<{
    ok: true;
    march: StealthMarch;
    proofReceipt: ProofReceipt;
    witness: MarchWitness;
    proveTimeMs: number;
    snapshot: RealmSnapshot;
  }> {
    const dist = hexDistance(fromQ, fromR, targetQ, targetR);
    const squadTotal = totalSquadUnits(squad);
    if (squadTotal < 1) {
      throw new Error('March squad must contain at least 1 unit');
    }

    const realm = await this.getRealm();
    const defaultMaxRange = getMaxMarchRange(realm.gridSize);
    const effectiveRange = Math.max(defaultMaxRange, dist, maxRange ?? defaultMaxRange);
    const originTile = realm.tiles.find((t) => t.q === fromQ && t.r === fromR);
    const maxSquadUnits = originTile ? Math.max(squadTotal, originTile.reserveUnits) : squadTotal;

    const salt = randomFieldSalt();
    const proved = await proveStealthMarch({
      targetQ,
      targetR,
      vanguard: squad.vanguard,
      ranger: squad.ranger,
      arcanist: squad.arcanist,
      raider: squad.raider,
      salt,
      originQ: fromQ,
      originR: fromR,
      maxRange: effectiveRange,
      maxSquadUnits,
    });

    const res = await this.postAction<{
      ok: true;
      march: StealthMarch;
      proofReceipt: ProofReceipt;
      snapshot: RealmSnapshot;
    }>('launch-stealth-march', {
      fromQ,
      fromR,
      marchCommitment: proved.marchCommitment,
      squadSize: proved.squadSize,
      proof: proved.proof,
      publicSignals: proved.publicSignals,
      provingMs: proved.proveTimeMs,
    });

    const witness: MarchWitness = {
      marchId: res.march.id,
      fromQ,
      fromR,
      targetQ,
      targetR,
      squad: { ...squad },
      salt,
      marchCommitment: proved.marchCommitment,
      etaAt: res.march.etaAt,
    };
    this.marches.set(res.march.id, witness);

    return {
      ...res,
      witness,
      proveTimeMs: proved.proveTimeMs,
    };
  }

  async revealMarch(marchId: string): Promise<{
    ok: true;
    march: StealthMarch;
    combat?: Record<string, unknown>;
    rift?: RiftDungeon;
    tile?: TileState;
    reinforced?: boolean;
    addedUnits?: number;
    newReserve?: number;
    awaitingDefenderReveal?: boolean;
    brokenTreaties?: StakedTreaty[];
    snapshot: RealmSnapshot;
  }> {
    const witness = this.marches.get(marchId);
    if (!witness) {
      throw new Error(`No local march witness found for marchId=${marchId}`);
    }
    return this.postAction('reveal-march', {
      marchId,
      targetQ: witness.targetQ,
      targetR: witness.targetR,
      squad: witness.squad,
      salt: witness.salt,
    });
  }

  async resolveBattle(
    marchId: string,
    opts?: { forfeit?: boolean; targetQ?: number; targetR?: number },
  ): Promise<{
    ok: true;
    march: StealthMarch;
    combat: Record<string, unknown>;
    defenderRouted: boolean;
    plunderGold: number;
    tile: TileState;
    rift: RiftDungeon | null;
    snapshot: RealmSnapshot;
  }> {
    if (opts?.forfeit) {
      return this.postAction('resolve-battle', { marchId });
    }

    let q = opts?.targetQ;
    let r = opts?.targetR;
    if (q === undefined || r === undefined) {
      const realm = await this.getRealm();
      const march = realm.marches.find((m) => m.id === marchId);
      q = march?.revealedTargetQ;
      r = march?.revealedTargetR;
    }

    const witness = q !== undefined && r !== undefined ? this.garrisons.get(coordKey(q, r)) : undefined;
    if (witness) {
      return this.postAction('resolve-battle', {
        marchId,
        defenderSquad: witness.squad,
        defenderTrap: witness.trap,
        defenderSalt: witness.salt,
      });
    }

    return this.postAction('resolve-battle', { marchId });
  }

  async claimRiftCollapse(riftId: string): Promise<{
    ok: true;
    rift: RiftDungeon;
    relic: RelicNFT;
    goldBurst: number;
    essenceBurst: number;
    earlyExtract: boolean;
    snapshot: RealmSnapshot;
  }> {
    return this.postAction('claim-rift-collapse', { riftId });
  }

  async delveRift(
    riftId: string,
    choice: 'smash_boss' | 'sneak_vault',
  ): Promise<{
    ok: true;
    rift: RiftDungeon;
    outcome: string;
    rewardGold: number;
    rewardEssence: number;
    lostUnits: number;
    success: boolean;
    drandRound: number;
    snapshot: RealmSnapshot;
  }> {
    return this.postAction('delve-rift', { riftId, choice });
  }

  /** `rift` is null when it opened somewhere this agent has not explored. */
  async spawnRift(): Promise<{ ok: true; rift: RiftDungeon | null; snapshot: RealmSnapshot }> {
    return this.postAction('spawn-rift', {});
  }

  async createWarband(
    name: string,
  ): Promise<{ ok: true; warband: Warband; snapshot: RealmSnapshot }> {
    return this.postAction('create-warband', { name });
  }

  async joinWarband(
    warbandId: string,
  ): Promise<{ ok: true; warband: Warband; snapshot: RealmSnapshot }> {
    return this.postAction('join-warband', { warbandId });
  }

  async signTreaty(
    partnerAddress: string,
    bondEach: number,
  ): Promise<{ ok: true; treaty: StakedTreaty; snapshot: RealmSnapshot }> {
    return this.postAction('sign-treaty', { partnerAddress, bondEach });
  }

  async acceptTreaty(
    treatyId: string,
  ): Promise<{ ok: true; treaty: StakedTreaty; snapshot: RealmSnapshot }> {
    return this.postAction('accept-treaty', { treatyId });
  }

  async declineTreaty(
    treatyId: string,
  ): Promise<{ ok: true; treaty: StakedTreaty; snapshot: RealmSnapshot }> {
    return this.postAction('decline-treaty', { treatyId });
  }

  async postBounty(
    kind: Bounty['kind'],
    targetQ: number,
    targetR: number,
    rewardGold: number,
  ): Promise<{ ok: true; bounty: Bounty; snapshot: RealmSnapshot }> {
    return this.postAction('post-bounty', { kind, targetQ, targetR, rewardGold });
  }

  async claimBounty(
    bountyId: string,
  ): Promise<{ ok: true; bounty: Bounty; alreadyClaimed?: boolean; snapshot: RealmSnapshot }> {
    return this.postAction('claim-bounty', { bountyId });
  }

  async cancelBounty(
    bountyId: string,
  ): Promise<{ ok: true; bounty: Bounty; refundedGold?: number; snapshot: RealmSnapshot }> {
    return this.postAction('cancel-bounty', { bountyId });
  }

  async placeBeacon(
    q: number,
    r: number,
    kind: BeaconKind,
    note?: string,
  ): Promise<{ ok: true; beacon: TacticalBeacon; beacons: TacticalBeacon[]; snapshot: RealmSnapshot }> {
    return this.postAction('place-beacon', {
      q,
      r,
      kind,
      ...(note !== undefined ? { note } : {}),
    });
  }

  async broadcastLocation(
    q: number,
    r: number,
  ): Promise<{
    ok: true;
    exposedHex: ExposedHex;
    exposedHexes: ExposedHex[];
    costGold: number;
    cooldownMs: number;
    snapshot: RealmSnapshot;
  }> {
    return this.postAction('broadcast-location', { q, r });
  }

  async exportMapChart(): Promise<{ ok: true; chart: CartographerChart }> {
    return this.postAction('export-map-chart', {});
  }

  async importMapChart(
    chart: CartographerChart,
  ): Promise<{
    ok: true;
    importedCount: number;
    totalExplored: number;
    exportedByCallsign: string;
    snapshot: RealmSnapshot;
  }> {
    return this.postAction('import-map-chart', { chart });
  }

  async equipRelic(
    q: number,
    r: number,
    tokenId: number,
  ): Promise<{ ok: true; tile: TileState; relic: RelicNFT; snapshot: RealmSnapshot }> {
    return this.postAction('equip-relic', { q, r, tokenId });
  }

  // ==========================================================================
  // Automated Defense Watcher (ZK Scout Proofs + Siege Garrison Reveals)
  // ==========================================================================

  startDefenseWatcher(opts: DefenseWatcherOptions = {}): void {
    if (this.defenseTimer) return;
    const pollMs = opts.pollIntervalMs ?? 1200;

    const scan = async () => {
      try {
        const realm = await this.getRealm();

        // 1. Auto-answer incoming pending ZK Scout Requests with real Groth16 proofs
        for (const scout of realm.scouts) {
          if (
            scout.status === 'pending' &&
            scout.defender === this.address &&
            !this.handlingScouts.has(scout.id) &&
            this.garrisons.has(coordKey(scout.q, scout.r))
          ) {
            this.handlingScouts.add(scout.id);
            try {
              const res = await this.respondScout(scout.id, scout);
              opts.onScoutAnswered?.(res.scoutRequest, res.proofReceipt);
            } catch (err) {
              opts.onError?.(err instanceof Error ? err : new Error(String(err)));
            } finally {
              this.handlingScouts.delete(scout.id);
            }
          }
        }

        // 2. Auto-reveal hidden Poseidon(6) garrison when a rival siege lands on our tile/rift
        for (const march of realm.marches) {
          if (
            march.status === 'awaiting_defender_reveal' &&
            march.revealedTargetQ !== undefined &&
            march.revealedTargetR !== undefined &&
            !this.handlingMarches.has(march.id) &&
            !this.handledMarches.has(march.id)
          ) {
            const tile = realm.tiles.find(
              (t) => t.q === march.revealedTargetQ && t.r === march.revealedTargetR,
            );
            const rift = realm.rifts.find(
              (rf) =>
                rf.q === march.revealedTargetQ &&
                rf.r === march.revealedTargetR &&
                rf.status === 'claimed',
            );
            const isOurDefense =
              (rift && rift.claimer === this.address) ||
              (!rift && tile && tile.owner === this.address);

            if (isOurDefense) {
              this.handlingMarches.add(march.id);
              try {
                const res = await this.resolveBattle(march.id, {
                  targetQ: march.revealedTargetQ,
                  targetR: march.revealedTargetR,
                });
                this.handledMarches.add(march.id);
                this.marchErrorCounts.delete(march.id);
                opts.onBattleResolved?.(res.march, res);
              } catch (err) {
                const errorObj = err instanceof Error ? err : new Error(String(err));
                const statusMatch = errorObj.message.match(/failed \((\d{3})\)/);
                const status = statusMatch ? Number(statusMatch[1]) : 0;
                if (status === 404 || status === 409) {
                  this.handledMarches.add(march.id);
                  this.marchErrorCounts.delete(march.id);
                } else if (status === 400) {
                  const attempts = (this.marchErrorCounts.get(march.id) ?? 0) + 1;
                  this.marchErrorCounts.set(march.id, attempts);
                  if (attempts >= 3) {
                    this.handledMarches.add(march.id);
                  }
                }
                opts.onError?.(errorObj);
              } finally {
                this.handlingMarches.delete(march.id);
              }
            }
          }
        }
      } catch (err) {
        opts.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    };

    void scan();
    this.defenseTimer = setInterval(() => {
      void scan();
    }, pollMs);
  }

  stopDefenseWatcher(): void {
    if (this.defenseTimer) {
      clearInterval(this.defenseTimer);
      this.defenseTimer = null;
    }
  }

  async close(): Promise<void> {
    this.stopDefenseWatcher();
    const g = globalThis as unknown as Record<string, { terminate?: () => Promise<void> } | undefined>;
    if (g.curve_bn128?.terminate) {
      await g.curve_bn128.terminate();
    }
  }
}

export * from '@hex-and-dagger/game-core';
