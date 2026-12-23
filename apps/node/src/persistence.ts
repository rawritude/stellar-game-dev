import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  Bounty,
  CataclysmEvent,
  CrownWinner,
  DrandPulse,
  GameEvent,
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

export const DEFAULT_PERSISTENCE_PATH = path.resolve(__dirname, '../data/realms-state.json');
const DEFAULT_SAVE_DEBOUNCE_MS = 15_000;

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
  exploredByLord?: Record<string, string[]>;
}

export interface PersistedWorldFile {
  version: 1;
  savedAt: number;
  nextRealmId: number;
  realms: PersistedRealmState[];
}

export function saveRealmsStateAtomic(
  data: PersistedWorldFile,
  filePath: string = DEFAULT_PERSISTENCE_PATH,
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  const payload = JSON.stringify(data);
  fs.writeFileSync(tmpPath, payload, 'utf8');
  fs.renameSync(tmpPath, filePath);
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
