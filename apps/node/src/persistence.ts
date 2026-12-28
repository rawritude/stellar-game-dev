import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  Bounty,
  CataclysmEvent,
  CrownWinner,
  DrandPulse,
  GameEvent,
  InboxEntry,
  SeasonPace,
  LordProfile,
  OnChainTxReceipt,
  PinnedZkIntel,
  ProofReceipt,
  RelicNFT,
  RiftDungeon,
  ScoutRequest,
  StakedTreaty,
  StealthMarch,
  TileState,
  Warband,
} from '@hex-and-dagger/game-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_DATA_DIR = path.resolve(__dirname, '../data');
export const DEFAULT_PERSISTENCE_PATH = path.resolve(DEFAULT_DATA_DIR, 'realms-state.json');
const DEFAULT_SAVE_DEBOUNCE_MS = 15_000;

export interface PersistedRealmsIndex {
  version: 1;
  savedAt: number;
  nextRealmId: number;
  realmIds: number[];
}

export function getRealmsIndexPath(dataDir: string = DEFAULT_DATA_DIR): string {
  return path.join(dataDir, 'realms-index.json');
}

export function getShardsDir(dataDir: string = DEFAULT_DATA_DIR): string {
  return path.join(dataDir, 'shards');
}

export function getShardStatePath(dataDir: string, realmId: number): string {
  return path.join(getShardsDir(dataDir), `realm-${realmId}.json`);
}

export interface PersistedRealmState {
  version: 1;
  realmId: number;
  name: string;
  gridSize: number;
  speedMultiplier: number;
  bondCost: number;
  riftTierBias: 'balanced' | 'high_stakes';
  stakesLabel: string;
  maxActiveRifts: number;
  crownTargetEssence: number;
  crownWinner: CrownWinner | null;
  seasonNumber: number;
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
  pinnedIntel: PinnedZkIntel[];
  recentEvents: GameEvent[];
  recentProofs: ProofReceipt[];
  recentOnChainTxs: OnChainTxReceipt[];
  nextEventId: number;
  nextDeedTokenId: number;
  nextRelicTokenId: number;
  nextRiftSeedCounter: number;
  lastRiftSpawnAt: number;
  lastDrandRefreshAt: number;
  collapseNotified: string[];
  usedMarchCommitments?: string[];
  riftEssenceRemainder?: Record<string, number>;
  tileEssenceRemainder?: Record<string, number>;
  /** Private: secrets behind unresolved march/Rift rolls. Never include these in a snapshot. */
  rollSecrets?: Record<string, string>;
  exploredByLord?: Record<string, string[]>;
  pace?: SeasonPace;
  seasonStartedAt?: number;
  seasonEndsAt?: number | null;
  pastWinners?: Array<CrownWinner & { seasonNumber: number }>;
  inboxes?: Record<string, InboxEntry[]>;
  cooldowns?: Partial<Record<'gold' | 'scoutSlash' | 'rebirth' | 'warband' | 'broadcast', Record<string, number>>>;
}

export interface PersistedWorldFile {
  version: 1;
  savedAt: number;
  nextRealmId: number;
  realms: PersistedRealmState[];
}

function writeAtomicSync(filePath: string, serialized: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.sync.tmp`;
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function saveRealmsStateAtomic(
  data: PersistedWorldFile,
  filePath: string = DEFAULT_PERSISTENCE_PATH,
): void {
  writeAtomicSync(filePath, JSON.stringify(data));
}

export function saveShardStateAtomic(
  dataDir: string,
  realmId: number,
  realmState: PersistedRealmState,
): void {
  writeAtomicSync(getShardStatePath(dataDir, realmId), JSON.stringify(realmState));
}

export function saveRealmsIndexAtomic(
  dataDir: string,
  index: PersistedRealmsIndex,
): void {
  writeAtomicSync(getRealmsIndexPath(dataDir), JSON.stringify(index));
}

interface AsyncWriteWaiter {
  resolve: () => void;
  reject: (err: unknown) => void;
}

interface AsyncWriteState {
  running: boolean;
  pendingPayload: string | null;
  pendingWaiters: AsyncWriteWaiter[];
}

const asyncWriteStates = new Map<string, AsyncWriteState>();

async function writeAtomicAsync(filePath: string, serialized: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  try {
    await fs.promises.writeFile(tmpPath, serialized, 'utf8');
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function writeStringAtomicCoalescedAsync(filePath: string, serialized: string): Promise<void> {
  let state = asyncWriteStates.get(filePath);

  if (state && state.running) {
    state.pendingPayload = serialized;
    return new Promise<void>((resolve, reject) => {
      state!.pendingWaiters.push({ resolve, reject });
    });
  }

  state = {
    running: true,
    pendingPayload: null,
    pendingWaiters: [],
  };
  asyncWriteStates.set(filePath, state);

  return new Promise<void>((resolveFirst, rejectFirst) => {
    void (async () => {
      let currentPayload: string | null = serialized;
      let currentWaiters: AsyncWriteWaiter[] = [{ resolve: resolveFirst, reject: rejectFirst }];

      try {
        while (currentPayload !== null) {
          const payloadToWrite = currentPayload;
          const waitersToSettle = currentWaiters;
          currentPayload = null;
          currentWaiters = [];

          try {
            await writeAtomicAsync(filePath, payloadToWrite);
            for (const waiter of waitersToSettle) waiter.resolve();
          } catch (err) {
            for (const waiter of waitersToSettle) waiter.reject(err);
          }

          if (state!.pendingPayload !== null) {
            currentPayload = state!.pendingPayload;
            currentWaiters = state!.pendingWaiters;
            state!.pendingPayload = null;
            state!.pendingWaiters = [];
          }
        }
      } finally {
        state!.running = false;
        if (state!.pendingPayload === null && asyncWriteStates.get(filePath) === state) {
          asyncWriteStates.delete(filePath);
        }
      }
    })();
  });
}

/**
 * Non-blocking atomic persistence with single-flight coalescing per `filePath`.
 * If a write is already in flight, intermediate payloads are replaced by the latest
 * payload and flushed once right after the active write completes.
 */
export function saveRealmsStateAsync(
  filePath: string,
  payload: PersistedWorldFile | string,
): Promise<void> {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return writeStringAtomicCoalescedAsync(filePath, serialized);
}

/**
 * Persists a single shard's state atomically to `<dataDir>/shards/realm-<realmId>.json`
 * with per-file single-flight coalescing so idle shards incur zero serialization or disk I/O.
 */
export function saveShardStateAsync(
  dataDir: string,
  realmId: number,
  realmState: PersistedRealmState,
): Promise<void> {
  return writeStringAtomicCoalescedAsync(
    getShardStatePath(dataDir, realmId),
    JSON.stringify(realmState),
  );
}

/**
 * Persists the sharded realms index atomically to `<dataDir>/realms-index.json`.
 */
export function saveRealmsIndexAsync(
  dataDir: string,
  index: PersistedRealmsIndex,
): Promise<void> {
  return writeStringAtomicCoalescedAsync(getRealmsIndexPath(dataDir), JSON.stringify(index));
}

export function loadPersistedRealms(
  filePath: string = DEFAULT_PERSISTENCE_PATH,
): PersistedWorldFile | null {
  if (process.env.RESET_PERSISTENCE === '1') {
    return null;
  }
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedWorldFile>;
    if (
      parsed.version !== 1 ||
      !Array.isArray(parsed.realms) ||
      parsed.realms.length === 0
    ) {
      console.warn(`[persistence] Ignoring invalid state file at ${filePath}`);
      return null;
    }
    return {
      version: 1,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      nextRealmId: typeof parsed.nextRealmId === 'number' ? parsed.nextRealmId : parsed.realms.length + 1,
      realms: parsed.realms,
    };
  } catch (err) {
    console.warn(
      `[persistence] Failed to load state from ${filePath}:`,
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

export const loadRealmsState = loadPersistedRealms;

/**
 * Loads persisted shards from `<dataDir>/realms-index.json` + `<dataDir>/shards/realm-<id>.json`.
 * If no sharded index exists yet, seamlessly auto-migrates from `legacyFilePath` (zero data loss;
 * legacy file is preserved untouched as a backup).
 */
export function loadShardedRealmsState(
  dataDir: string = DEFAULT_DATA_DIR,
  legacyFilePath: string = path.join(dataDir, 'realms-state.json'),
): PersistedWorldFile | null {
  if (process.env.RESET_PERSISTENCE === '1') {
    return null;
  }

  const indexPath = getRealmsIndexPath(dataDir);
  if (fs.existsSync(indexPath)) {
    try {
      const rawIndex = fs.readFileSync(indexPath, 'utf8');
      const parsedIndex = JSON.parse(rawIndex) as Partial<PersistedRealmsIndex>;
      if (parsedIndex.version === 1 && Array.isArray(parsedIndex.realmIds)) {
        const realms: PersistedRealmState[] = [];
        let maxRealmId = 0;
        for (const id of parsedIndex.realmIds) {
          if (!Number.isInteger(id) || id <= 0) continue;
          const shardPath = getShardStatePath(dataDir, id);
          if (!fs.existsSync(shardPath)) {
            console.warn(`[persistence] Missing shard file ${shardPath} referenced by index`);
            continue;
          }
          try {
            const rawShard = fs.readFileSync(shardPath, 'utf8');
            const parsedShard = JSON.parse(rawShard) as Partial<PersistedRealmState>;
            if (parsedShard.version !== 1 || typeof parsedShard.realmId !== 'number') {
              console.warn(`[persistence] Ignoring invalid shard file at ${shardPath}`);
              continue;
            }
            realms.push(parsedShard as PersistedRealmState);
            if (parsedShard.realmId > maxRealmId) maxRealmId = parsedShard.realmId;
          } catch (err) {
            console.warn(
              `[persistence] Failed to load shard ${shardPath}:`,
              err instanceof Error ? err.message : err,
            );
          }
        }
        if (realms.length > 0) {
          realms.sort((a, b) => a.realmId - b.realmId);
          return {
            version: 1,
            savedAt: typeof parsedIndex.savedAt === 'number' ? parsedIndex.savedAt : Date.now(),
            nextRealmId: Math.max(
              typeof parsedIndex.nextRealmId === 'number' ? parsedIndex.nextRealmId : maxRealmId + 1,
              maxRealmId + 1,
            ),
            realms,
          };
        }
        console.warn(`[persistence] Index at ${indexPath} yielded 0 valid shards; checking legacy state`);
      } else {
        console.warn(`[persistence] Ignoring invalid index file at ${indexPath}`);
      }
    } catch (err) {
      console.warn(
        `[persistence] Failed to load index from ${indexPath}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Auto-migrate seamlessly from legacy single-file realms-state.json (zero data loss)
  const legacy = loadPersistedRealms(legacyFilePath);
  if (!legacy || legacy.realms.length === 0) {
    return null;
  }

  try {
    const realmIds: number[] = [];
    for (const realm of legacy.realms) {
      saveShardStateAtomic(dataDir, realm.realmId, realm);
      realmIds.push(realm.realmId);
    }
    realmIds.sort((a, b) => a - b);
    saveRealmsIndexAtomic(dataDir, {
      version: 1,
      savedAt: legacy.savedAt,
      nextRealmId: legacy.nextRealmId,
      realmIds,
    });
    console.log(
      `[persistence] Auto-migrated ${realmIds.length} shard(s) from ${legacyFilePath} to ${getShardsDir(dataDir)}`,
    );
  } catch (err) {
    console.warn(
      `[persistence] Auto-migration write warning (continuing with in-memory legacy state):`,
      err instanceof Error ? err.message : err,
    );
  }

  return legacy;
}

/**
 * Coalescing atomic persistence scheduler.
 * Uses a non-resetting trailing timer so continuous 2s world ticks still flush every `debounceMs`
 * (default 15s) instead of starving indefinitely.
 */
export class PersistenceManager {
  readonly filePath: string;
  readonly debounceMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private provider: (() => PersistedWorldFile) | null = null;

  constructor(filePath: string = DEFAULT_PERSISTENCE_PATH, debounceMs = DEFAULT_SAVE_DEBOUNCE_MS) {
    this.filePath = filePath;
    this.debounceMs = debounceMs;
  }

  setProvider(provider: () => PersistedWorldFile): void {
    this.provider = provider;
  }

  scheduleSave(): void {
    if (!this.provider || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushNow();
    }, this.debounceMs);
    this.timer.unref?.();
  }

  flushNow(data?: PersistedWorldFile): boolean {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const payload = data ?? this.provider?.();
    if (!payload) return false;
    try {
      saveRealmsStateAtomic(payload, this.filePath);
      return true;
    } catch (err) {
      console.error(
        `[persistence] Atomic save failed for ${this.filePath}:`,
        err instanceof Error ? err.message : err,
      );
      return false;
    }
  }

  cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
