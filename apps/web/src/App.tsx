import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  coordKey,
  formatDuration,
  previewHoldings,
  getFrontierFogCoords,
  getMaxMarchRange,
  hexDistance,
  pickBestSpawnHex,
  type BeaconKind,
  type Bounty,
  type CartographerChart,
  type CompassDirection,
  type ExposedHex,
  type RealmSnapshot,
  type RelicNFT,
  type SeasonPace,
  type ScoutQueryType,
  type ScoutRequest,
  type Squad,
  type StealthMarch,
  type StructureKind,
  type TacticalBeacon,
  type TrapType,
  type UnitKey,
} from '@hex-and-dagger/game-core';
import { HexAtlasCanvas } from './components/HexAtlasCanvas';
import { HeaderHUD } from './components/HeaderHUD';
import { LeftSidebarTabs, type LeftTab } from './components/LeftSidebarTabs';
import { alertState, notify } from './lib/alerts';
import { buildAgenda, crownGoal, scanRegenMs } from './lib/season';
import { OnboardingOverlay } from './components/OnboardingOverlay';
import { TileDrawer } from './components/TileDrawer';
import { BattleReportCard } from './components/BattleReportCard';
import { FieldGuideModal } from './components/FieldGuideModal';
import {
  TUTORIAL_STEPS,
  TutorialCoach,
  type TutorialStepId,
} from './components/TutorialCoach';
import { ZkProvingToast, type ToastItem } from './components/ZkProvingToast';
import {
  connectRealmSocket,
  fetchRealmsList,
  fetchRealmSnapshot,
  hydrateSparseSnapshot,
  isRealmSocketOpen,
  realmApi,
  spawnRealm,
  setViewDeniedHandler,
  switchRealmSubscription,
  type ArenaDemoAgentInfo,
  type BattleReportPayload,
  type ChronicleEntry,
  type CrownWinnerInfo,
  type OnChainDeedInfo,
  type RealmSummary,
  type RiftEchoHint,
  type ScaledLordProfile,
} from './lib/api';
import { sound } from './lib/sound';
import { RELIC_ICONS } from './lib/sprites';
import {
  connectWallet,
  createQuickPlayWallet,
  importSecretWallet,
  loadKnownLords,
  loadSavedWallet,
  needsWalletSignIn,
  saveWallet,
  WalletCancelled,
  signActionPayload,
  signStellarXdr,
  type WalletIdentity,
} from './lib/wallet';
import {
  getGarrisonWitness,
  getMarchWitness,
  proveGarrisonCommitBrowser,
  proveScoutResponseBrowser,
  proveStealthMarchBrowser,
  saveGarrisonWitness,
  saveMarchWitness,
} from './lib/zkClient';
import { AlertTriangle, Compass, Crosshair, Crown, Flag, Flame, Orbit, Radar, Radio, RotateCcw, Swords, Trophy, X } from 'lucide-react';

async function computeLocalScanHash(q: number, r: number, realmId: number): Promise<string> {
  const input = `hex-scan:${realmId}:${q}:${r}:${Date.now()}`;
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const buf = new TextEncoder().encode(input);
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .slice(0, 12)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // fallback below
  }
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const AUTO_REVEAL_KEY = 'hex_dagger_auto_reveal';

const HOME_SHARD_KEY = 'hex_dagger_home_shard';
const PAGE_LOADED_AT = Date.now();
const PAGE_TITLE = document.title;

function readSeen(key: string): number {
  try {
    return Number(localStorage.getItem(key)) || 0;
  } catch {
    return 0;
  }
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}
const ON_CHAIN_MODE_KEY = 'hex_dagger_onchain_mode';
const TUTORIAL_STORAGE_KEY = 'hex_dagger_tutorial_v1';
const MAX_CHRONICLE_ENTRIES = 15;

interface TutorialState {
  enabled: boolean;
  dismissed: boolean;
  minimized: boolean;
  completedSteps: TutorialStepId[];
  activeStep: TutorialStepId;
}

const DEFAULT_TUTORIAL_STATE: TutorialState = {
  enabled: true,
  dismissed: false,
  minimized: false,
  completedSteps: [],
  activeStep: 'drop_keep',
};

const VALID_TUTORIAL_STEPS = new Set<TutorialStepId>(TUTORIAL_STEPS.map((s) => s.id));

function loadTutorialState(): TutorialState {
  try {
    const raw = localStorage.getItem(TUTORIAL_STORAGE_KEY);
    if (!raw) return DEFAULT_TUTORIAL_STATE;
    const parsed = JSON.parse(raw) as Partial<TutorialState>;
    const completedSteps = Array.isArray(parsed.completedSteps)
      ? Array.from(
          new Set(
            parsed.completedSteps.filter((s): s is TutorialStepId =>
              VALID_TUTORIAL_STEPS.has(s as TutorialStepId),
            ),
          ),
        )
      : [];
    const activeStep =
      typeof parsed.activeStep === 'string' && VALID_TUTORIAL_STEPS.has(parsed.activeStep as TutorialStepId)
        ? (parsed.activeStep as TutorialStepId)
        : TUTORIAL_STEPS.find((s) => !completedSteps.includes(s.id))?.id ?? 'hunt_rift';
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      dismissed: typeof parsed.dismissed === 'boolean' ? parsed.dismissed : false,
      minimized: typeof parsed.minimized === 'boolean' ? parsed.minimized : false,
      completedSteps,
      activeStep,
    };
  } catch {
    return DEFAULT_TUTORIAL_STATE;
  }
}

function chronicleStorageKey(realmId: number): string {
  return `hex_dagger_chronicle_v1_r${realmId}`;
}

type BattleReportWithLogistics = BattleReportPayload & { marchLogisticsPct?: number };

function enrichBattleReport(
  report: BattleReportPayload,
  source?: Record<string, unknown>,
): BattleReportWithLogistics {
  const existing = (report as BattleReportWithLogistics).marchLogisticsPct;
  if (typeof existing === 'number' && existing < 100) {
    return report as BattleReportWithLogistics;
  }
  const fromSource =
    source && typeof source.marchLogisticsPct === 'number'
      ? source.marchLogisticsPct
      : source &&
          source.march &&
          typeof source.march === 'object' &&
          'marchLogisticsPct' in source.march &&
          typeof (source.march as { marchLogisticsPct?: unknown }).marchLogisticsPct === 'number'
        ? (source.march as { marchLogisticsPct: number }).marchLogisticsPct
        : undefined;
  if (typeof fromSource === 'number' && fromSource < 100) {
    return { ...report, marchLogisticsPct: fromSource };
  }
  return report as BattleReportWithLogistics;
}

function battleDedupeKey(report: BattleReportPayload): string {
  return `${report.targetQ},${report.targetR}|${report.attackerName}|${report.defenderName}|${report.attackerPower}|${report.defenderPower}|${report.drandRound ?? 0}`;
}

function loadChronicle(realmId: number): ChronicleEntry[] {
  try {
    const raw = sessionStorage.getItem(chronicleStorageKey(realmId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed.slice(0, MAX_CHRONICLE_ENTRIES) as ChronicleEntry[]) : [];
  } catch {
    return [];
  }
}

function saveChronicle(realmId: number, entries: ChronicleEntry[]): void {
  try {
    sessionStorage.setItem(chronicleStorageKey(realmId), JSON.stringify(entries.slice(0, MAX_CHRONICLE_ENTRIES)));
  } catch {
    // ignore storage quota errors
  }
}

type ExploreMode = 'echo' | 'core' | 'spiral';

const SQRT3_OVER_2 = 0.8660254037844386;

const COMPASS_UNIT_VECTORS: Record<CompassDirection, readonly [number, number]> = {
  E: [1, 0],
  SE: [Math.SQRT1_2, Math.SQRT1_2],
  S: [0, 1],
  SW: [-Math.SQRT1_2, Math.SQRT1_2],
  W: [-1, 0],
  NW: [-Math.SQRT1_2, -Math.SQRT1_2],
  N: [0, -1],
  NE: [Math.SQRT1_2, -Math.SQRT1_2],
};

const EXPLORE_MODE_ORDER: ExploreMode[] = ['echo', 'core', 'spiral'];

const EXPLORE_MODE_META: Record<ExploreMode, { label: string; desc: string; color: string }> = {
  echo: {
    label: 'Echo',
    desc: 'Echo-Hunt: follow the latest Rift Seismic Echo bearing & distance (falls back to Spiral if none).',
    color: '#f472b6',
  },
  core: {
    label: 'Core',
    desc: 'Core-Ward: drive straight toward the high-yield Abyssal Core at the center of the map.',
    color: '#c084fc',
  },
  spiral: {
    label: 'Spiral',
    desc: 'Spiral: expand outward evenly in clean rings around your Stronghold Keep.',
    color: '#5eead4',
  },
};

export function App() {
  const [snapshot, setSnapshot] = useState<RealmSnapshot | null>(null);
  const [realms, setRealms] = useState<RealmSummary[]>([]);
  const [activeRealmId, setActiveRealmId] = useState<number>(1);
  const [wsConnected, setWsConnected] = useState(false);
  const [hasConnectedOnce, setHasConnectedOnce] = useState(false);
  const [wallet, setWallet] = useState<WalletIdentity | null>(() => loadSavedWallet());
  const [selectedCoord, setSelectedCoord] = useState<{ q: number; r: number } | null>({ q: 7, r: 7 });
  const [focusRequest, setFocusRequest] = useState<{ q: number; r: number; nonce: number; zoom?: number | 'keep' } | null>(null);

  // Auto-Strike / Auto-Reveal on Arrival (default ON!)
  const [autoReveal, setAutoReveal] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(AUTO_REVEAL_KEY);
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });

  // On-Chain Stellar Testnet Mode (persisted in localStorage, default OFF)
  const [onChainMode, setOnChainMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem(ON_CHAIN_MODE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [testnetXlmBalance, setTestnetXlmBalance] = useState<string | null>(null);
  const [testnetGldBalance, setTestnetGldBalance] = useState<string | null>(null);
  const [testnetNftBalance, setTestnetNftBalance] = useState<number | null>(null);
  const [testnetOnChainDeeds, setTestnetOnChainDeeds] = useState<OnChainDeedInfo[]>([]);
  const [testnetBalanceLoading, setTestnetBalanceLoading] = useState(false);
  const [fundingTestnet, setFundingTestnet] = useState(false);
  const [anchoringProofId, setAnchoringProofId] = useState<string | null>(null);
  const [anchoringDrand, setAnchoringDrand] = useState(false);

  // Live Agent Arena Demo state
  const [startingArenaDemo, setStartingArenaDemo] = useState(false);
  const [arenaAgentsByRealm, setArenaAgentsByRealm] = useState<Record<number, ArenaDemoAgentInfo[]>>({});

  // Battle Chronicle (last 15 battles, persisted per shard in sessionStorage)
  const [battleChronicle, setBattleChronicle] = useState<ChronicleEntry[]>(() => loadChronicle(1));

  // Panel layout state — both side panels start collapsed on cold boot so OnboardingOverlay is the single CTA!
  const [leftCollapsed, setLeftCollapsed] = useState(true);
  const [rightCollapsed, setRightCollapsed] = useState(true);
  const [leftTab, setLeftTab] = useState<LeftTab>('today');
  const isPhone = useMediaQuery('(max-width: 760px)');

  const onePanel = useMediaQuery('(max-width: 1499px)');

  // Phones and laptops have room for the map and one panel: the one opened last wins.
  useEffect(() => {
    if (onePanel && !leftCollapsed) setRightCollapsed(true);
  }, [onePanel, leftCollapsed]);
  useEffect(() => {
    if (onePanel && !rightCollapsed) setLeftCollapsed(true);
  }, [onePanel, rightCollapsed]);

  // Dark Forest Auto-Explorer & Manual Tile Scanning state
  const [autoExplore, setAutoExplore] = useState(false);
  const [exploreMode, setExploreMode] = useState<ExploreMode>('echo');
  const [scanningCoord, setScanningCoord] = useState<{ q: number; r: number } | null>(null);
  const [isClaimingKeep, setIsClaimingKeep] = useState(false);
  const [bootRealmReady, setBootRealmReady] = useState(false);
  const [recommendedRealmId, setRecommendedRealmId] = useState<number | undefined>(undefined);
  const [riftEchoLog, setRiftEchoLog] = useState<
    Array<{
      q: number;
      r: number;
      hint: RiftEchoHint;
      ts: number;
    }>
  >([]);
  const riftEchoTimerRef = useRef<number | null>(null);
  const scanEnergyRef = useRef<{ energy: number; max: number; updatedAt: number } | null>(null);
  const autoScanPausedEnergyRef = useRef(false);

  // Active tactical Battle Report card & modals
  const [activeBattleReport, setActiveBattleReport] = useState<BattleReportPayload | null>(null);
  // The card covers most of an open sheet on a phone, so opening another panel puts it away.
  // Every fight stays in the battle log.
  useEffect(() => {
    if (isPhone && !leftCollapsed) setActiveBattleReport(null);
  }, [isPhone, leftCollapsed, leftTab]);
  // A result that just arrived makes room for itself the same way
  useEffect(() => {
    if (isPhone && activeBattleReport) setRightCollapsed(true);
  }, [isPhone, activeBattleReport]);
  const [showFieldGuide, setShowFieldGuide] = useState(false);
  const [dismissedWinnerKey, setDismissedWinnerKey] = useState<string | null>(null);

  // Interactive 6-step Play-By-Doing Tutorial state (persisted in localStorage)
  const [tutorial, setTutorial] = useState<TutorialState>(() => loadTutorialState());
  const [requestedDrawerTab, setRequestedDrawerTab] = useState<{
    tab: 'recruit' | 'zk' | 'march';
    nonce: number;
  } | null>(null);
  const drawerTabNonceRef = useRef(1);
  const manualTutorialStartRef = useRef(false);
  const tutorialRef = useRef(tutorial);
  tutorialRef.current = tutorial;

  useEffect(() => {
    try {
      localStorage.setItem(TUTORIAL_STORAGE_KEY, JSON.stringify(tutorial));
    } catch {
      // ignore storage quota errors
    }
  }, [tutorial]);

  const completeTutorialStep = useCallback((step: TutorialStepId) => {
    const cur = tutorialRef.current;
    if (cur.completedSteps.includes(step)) return;
    if (cur.enabled && !cur.dismissed) {
      sound.play('claim');
    }
    setTutorial((prev) => {
      if (prev.completedSteps.includes(step)) return prev;
      const nextCompleted = [...prev.completedSteps, step];
      const nextIncomplete = TUTORIAL_STEPS.find((s) => !nextCompleted.includes(s.id));
      const nextActive =
        prev.activeStep === step && nextIncomplete ? nextIncomplete.id : prev.activeStep;
      return {
        ...prev,
        completedSteps: nextCompleted,
        activeStep: nextActive,
      };
    });
  }, []);

  // Stealth march targeting state
  const [targetingFrom, setTargetingFrom] = useState<{ q: number; r: number } | null>(null);
  const [pickedTarget, setPickedTarget] = useState<{ q: number; r: number } | null>(null);

  // UI feedback states
  const [busy, setBusy] = useState(false);
  const [provingLabel, setProvingLabel] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [sfxMuted, setSfxMuted] = useState(() => sound.isMuted());
  const [bgmEnabled, setBgmEnabled] = useState(() => sound.isBgmEnabled());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const toastIdRef = useRef(1);
  const registeredAddrRef = useRef<string | null>(null);
  const wsHydratedRef = useRef(false);
  const hasConnectedOnceRef = useRef(false);
  const prevWsConnectedRef = useRef(false);
  const inFlightRevealsRef = useRef<Set<string>>(new Set());
  const autoDefendTriesRef = useRef<Map<string, number>>(new Map());
  const autoScoutBusyRef = useRef(false);
  const scanningRef = useRef(false);
  const walletAddrRef = useRef<string | null>(wallet?.address ?? null);
  walletAddrRef.current = wallet?.address ?? null;
  const snapshotRef = useRef<RealmSnapshot | null>(null);
  snapshotRef.current = snapshot;

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (kind: ToastItem['kind'], message: string, link?: ToastItem['link']) => {
      const id = toastIdRef.current++;
      setToasts((prev) => [...prev.slice(-3), { id, kind, message, link }]);
      const durationMs = link ? 8500 : 4400;
      const expire = () => {
        // Never pull a message away from someone who has tabbed into it
        if (document.activeElement?.closest(`[data-toast="${id}"]`)) window.setTimeout(expire, 1500);
        else dismissToast(id);
      };
      window.setTimeout(expire, durationMs);
    },
    [dismissToast],
  );

  const refreshTestnetBalance = useCallback(async (address?: string) => {
    const targetAddr = address || wallet?.address;
    if (!targetAddr) {
      setTestnetXlmBalance(null);
      setTestnetGldBalance(null);
      setTestnetNftBalance(null);
      setTestnetOnChainDeeds([]);
      return;
    }
    const snap = snapshotRef.current;
    const realmId = snap?.realmId ?? activeRealmIdRef.current;
    const ownedCoords = snap
      ? snap.tiles
          .filter((t) => t.owner === targetAddr)
          .slice(0, 12)
          .map((t) => ({ q: t.q, r: t.r }))
      : [];
    setTestnetBalanceLoading(true);
    try {
      const res = await realmApi.testnetBalance({
        address: targetAddr,
        realmId,
        ownedCoords: ownedCoords.length > 0 ? ownedCoords : undefined,
      });
      setTestnetXlmBalance(res.xlmBalance ?? '0');
      setTestnetGldBalance(typeof res.gldBalance === 'string' ? res.gldBalance : null);
      setTestnetNftBalance(typeof res.nftBalance === 'number' ? res.nftBalance : null);
      setTestnetOnChainDeeds(Array.isArray(res.onChainDeeds) ? res.onChainDeeds : []);
    } catch {
      setTestnetXlmBalance(null);
      setTestnetGldBalance(null);
      setTestnetNftBalance(null);
      setTestnetOnChainDeeds([]);
    } finally {
      setTestnetBalanceLoading(false);
    }
  }, [wallet?.address]);

  // Refresh Testnet balances when wallet changes or On-Chain mode is enabled
  useEffect(() => {
    if (!wallet?.address) {
      setTestnetXlmBalance(null);
      setTestnetGldBalance(null);
      setTestnetNftBalance(null);
      setTestnetOnChainDeeds([]);
      return;
    }
    if (onChainMode) {
      void refreshTestnetBalance(wallet.address);
    }
  }, [wallet?.address, onChainMode, refreshTestnetBalance]);

  const handleToggleOnChainMode = useCallback(() => {
    sound.play('click');
    setOnChainMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(ON_CHAIN_MODE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      pushToast(
        'info',
        next
          ? 'On-Chain Testnet Mode ON: actions auto-anchor live on Stellar Testnet!'
          : 'On-Chain Testnet Mode OFF: fast local mode active.',
      );
      if (next && wallet?.address) {
        void refreshTestnetBalance(wallet.address);
      }
      return next;
    });
  }, [pushToast, wallet?.address, refreshTestnetBalance]);

  const recordBattleChronicle = useCallback(
    (report: BattleReportPayload, meta?: { id?: string; timestamp?: number; realmId?: number }) => {
      const targetRealmId = meta?.realmId ?? activeRealmIdRef.current;
      const key = battleDedupeKey(report);
      setBattleChronicle((prev) => {
        if (targetRealmId !== activeRealmIdRef.current) return prev;
        if (prev.some((item) => battleDedupeKey(item) === key)) {
          return prev;
        }
        const entry: ChronicleEntry = {
          ...report,
          id: meta?.id || `bt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: meta?.timestamp ?? Date.now(),
        };
        const next = [entry, ...prev].slice(0, MAX_CHRONICLE_ENTRIES);
        saveChronicle(targetRealmId, next);
        return next;
      });
    },
    [],
  );

  // Silently hydrate Battle Chronicle from live snapshot.recentEvents so WS battles are never missed
  useEffect(() => {
    if (!snapshot?.recentEvents || snapshot.recentEvents.length === 0) return;
    const realmId = snapshot.realmId ?? activeRealmIdRef.current;
    const battleEvents = snapshot.recentEvents.filter(
      (ev) =>
        (ev.type === 'battle_resolved' ||
          ev.type === 'pvp_battle_resolved' ||
          ev.type === 'neutral_battle_resolved' ||
          ev.type === 'rift_battle_resolved') &&
        ev.payload &&
        typeof ev.payload === 'object' &&
        'battleReport' in ev.payload &&
        ev.payload.battleReport,
    );
    if (battleEvents.length === 0) return;
    setBattleChronicle((prev) => {
      const seen = new Set(prev.map((item) => battleDedupeKey(item)));
      const additions: ChronicleEntry[] = [];
      for (const ev of battleEvents) {
        const payloadObj = ev.payload as Record<string, unknown> & { battleReport?: BattleReportPayload };
        const rep = payloadObj.battleReport;
        if (!rep) continue;
        const enriched = enrichBattleReport(rep, payloadObj);
        const k = battleDedupeKey(enriched);
        if (seen.has(k)) continue;
        seen.add(k);
        additions.push({
          ...enriched,
          id: String(ev.id),
          timestamp: ev.timestamp,
        });
      }
      if (additions.length === 0) return prev;
      const merged = [...additions, ...prev]
        .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
        .slice(0, MAX_CHRONICLE_ENTRIES);
      saveChronicle(realmId, merged);
      return merged;
    });
  }, [snapshot?.realmId, snapshot?.recentEvents]);

  const handleFundTestnet = useCallback(async () => {
    if (!wallet?.address) {
      pushToast('info', 'Connect a wallet or click Play first!');
      return;
    }
    sound.play('click');
    setFundingTestnet(true);
    try {
      const res = await realmApi.testnetFund({ address: wallet.address });
      setTestnetXlmBalance(res.xlmBalance);
      sound.play('loot');
      pushToast(
        'success',
        res.alreadyFunded
          ? `Testnet account already funded (${Number(res.xlmBalance).toLocaleString()} XLM)!`
          : `Friendbot funded +10,000 Testnet XLM${res.goldFaucetTxHash ? ' + 500 GLD' : ''}! Balance: ${Number(res.xlmBalance).toLocaleString()} XLM`,
        res.explorerAccountUrl ? { label: 'Stellar Expert Account', href: res.explorerAccountUrl } : undefined,
      );
      void refreshTestnetBalance(wallet.address);
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Friendbot funding failed');
    } finally {
      setFundingTestnet(false);
    }
  }, [wallet?.address, pushToast, refreshTestnetBalance]);

  const handleStartArenaDemo = useCallback(async () => {
    const targetRealmId = activeRealmIdRef.current;
    sound.play('click');
    setStartingArenaDemo(true);
    try {
      const res = await realmApi.startArenaDemo({ realmId: targetRealmId, agentCount: 3 });
      if (Array.isArray(res.agents) && res.agents.length > 0) {
        setArenaAgentsByRealm((prev) => ({ ...prev, [targetRealmId]: res.agents! }));
      }
      if (res.alreadyRunning) {
        pushToast('info', 'Live AI Agent Arena is already running on this shard!');
      } else {
        sound.play('rift');
        pushToast(
          'success',
          `Spawned ${res.agents?.length ?? 3} real AI agents proving Groth16 ZK proofs live!`,
        );
      }
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Failed to launch Live Agent Arena');
    } finally {
      setStartingArenaDemo(false);
    }
  }, [pushToast]);

  const handleToggleAutoReveal = useCallback(() => {
    sound.play('click');
    setAutoReveal((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(AUTO_REVEAL_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      pushToast(
        'info',
        next
          ? 'Auto-Battle ON: marches strike on arrival, sieges and scouts are answered for you!'
          : 'Auto-Battle OFF: reveal marches and answer sieges yourself.',
      );
      return next;
    });
  }, [pushToast]);

  // 1-second live clock for countdowns & progress bars
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);

  // Initial live WebSocket hydration + delayed HTTP fallback
  const activeRealmIdRef = useRef<number>(activeRealmId);
  activeRealmIdRef.current = activeRealmId;

  const refreshRealm = useCallback(
    async (realmId = activeRealmIdRef.current, viewer = walletAddrRef.current) => {
      try {
        const snap = await fetchRealmSnapshot(realmId, viewer);
        if (activeRealmIdRef.current === realmId) {
          setSnapshot(snap);
        }
      } catch {
        // ignore transient network errors while node starts
      }
    },
    [],
  );

  const refreshRealms = useCallback(async () => {
    try {
      const { realms: list, recommendedRealmId: recId } = await fetchRealmsList();
      if (list.length > 0) setRealms(list);
      if (recId !== undefined) setRecommendedRealmId(recId);
    } catch {
      // older single-shard server or transient error
    }
  }, []);

  // Resolve recommended active (uncrowned) shard BEFORE opening the socket so new players never see a finished Shard I modal!
  useEffect(() => {
    let cancelled = false;
    void fetchRealmsList()
      .then(({ realms: list, recommendedRealmId: recId }) => {
        if (cancelled) return;
        if (list.length > 0) setRealms(list);
        if (recId !== undefined) setRecommendedRealmId(recId);
        // Returning lords go back to the shard they live in; only newcomers get a suggestion.
        const home = readSeen(HOME_SHARD_KEY);
        const targetId =
          list.find((r) => r.realmId === home)?.realmId ??
          recId ??
          list.find((r) => !r.isCrowned && !r.crownWinner)?.realmId ??
          list[0]?.realmId ??
          1;
        if (targetId !== activeRealmIdRef.current) {
          activeRealmIdRef.current = targetId;
          setActiveRealmId(targetId);
          setBattleChronicle(loadChronicle(targetId));
        }
      })
      .catch(() => {
        // proceed with default shard 1 if /api/realms is temporarily unavailable
      })
      .finally(() => {
        if (!cancelled) setBootRealmReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setViewDeniedHandler(() =>
      // The sign-in card already explains a wallet that has to approve this browser again
      needsWalletSignIn(loadSavedWallet())
        ? undefined
        : pushToast('error', 'This lord could not sign in, so you only see the public map.'),
    );
    return () => setViewDeniedHandler(null);
  }, [pushToast]);

  useEffect(() => {
    if (!bootRealmReady) return;
    const cleanup = connectRealmSocket(
      (snap) => {
        wsHydratedRef.current = true;
        setSnapshot(snap);
      },
      (connected) => {
        const wasConnected = prevWsConnectedRef.current;
        prevWsConnectedRef.current = connected;
        setWsConnected(connected);
        if (connected) {
          const isReconnect = hasConnectedOnceRef.current && !wasConnected;
          if (!hasConnectedOnceRef.current) {
            hasConnectedOnceRef.current = true;
            setHasConnectedOnce(true);
          }
          if (isReconnect) {
            void refreshRealms();
            void refreshRealm(activeRealmIdRef.current, walletAddrRef.current);
          }
        }
      },
      (list) => setRealms(list),
      activeRealmIdRef.current,
      walletAddrRef.current,
    );
    const initialFallbackTimer = window.setTimeout(() => {
      if (!wsHydratedRef.current) {
        void refreshRealm(activeRealmIdRef.current, walletAddrRef.current);
      }
      void refreshRealms();
    }, 900);
    const poll = window.setInterval(() => {
      if (!isRealmSocketOpen()) {
        void refreshRealm(activeRealmIdRef.current, walletAddrRef.current);
        void refreshRealms();
      }
    }, 5000);
    return () => {
      cleanup();
      window.clearTimeout(initialFallbackTimer);
      window.clearInterval(poll);
    };
  }, [bootRealmReady, refreshRealm, refreshRealms]);

  // Whenever the active wallet changes, update the WS subscription viewer so Fog-of-War matches that wallet!
  const prevViewerRef = useRef<string | null>(wallet?.address ?? null);
  useEffect(() => {
    if (!bootRealmReady) return;
    const nextViewer = wallet?.address ?? null;
    if (prevViewerRef.current === nextViewer) return;
    prevViewerRef.current = nextViewer;
    setAutoExplore(false);
    setScanningCoord(null);
    setRiftEchoLog([]);
    scanEnergyRef.current = null;
    autoScanPausedEnergyRef.current = false;
    switchRealmSubscription(activeRealmIdRef.current, nextViewer);
    void refreshRealm(activeRealmIdRef.current, nextViewer);
  }, [bootRealmReady, wallet?.address, refreshRealm]);

  const handleSwitchRealm = useCallback(
    (realmId: number) => {
      if (realmId === activeRealmIdRef.current) return;
      sound.play('click');
      activeRealmIdRef.current = realmId;
      setActiveRealmId(realmId);
      setTargetingFrom(null);
      setPickedTarget(null);
      setActiveBattleReport(null);
      if (isPhone) {
        // An open sheet would hide the new shard's map and its "Drop Your Critter Keep" card
        setLeftCollapsed(true);
        setRightCollapsed(true);
      }
      setAutoExplore(false);
      setScanningCoord(null);
      setRiftEchoLog([]);
      scanEnergyRef.current = null;
      autoScanPausedEnergyRef.current = false;
      setBattleChronicle(loadChronicle(realmId));
      registeredAddrRef.current = null;
      switchRealmSubscription(realmId, walletAddrRef.current);

      const summary = realms.find((r) => r.realmId === realmId);
      if (summary) {
        const center = Math.floor(summary.gridSize / 2);
        setSelectedCoord({ q: center, r: center });
        pushToast('info', `Entered ${summary.name} (${summary.gridSize}×${summary.gridSize})!`);
      }

      if (!isRealmSocketOpen()) {
        void fetchRealmSnapshot(realmId, walletAddrRef.current)
          .then((snap) => {
            if (activeRealmIdRef.current !== realmId) return;
            setSnapshot(snap);
            const center = Math.floor(snap.gridSize / 2);
            setSelectedCoord({ q: center, r: center });
            if (!summary) {
              pushToast('info', `Entered ${snap.name} (${snap.gridSize}×${snap.gridSize})!`);
            }
          })
          .catch(() => {
            // WS reconnect will still hydrate snapshot
          });
      }
    },
    [pushToast, realms, isPhone],
  );

  const handleSpawnRealm = useCallback(
    async (name?: string, highStakes = false, gridSize: 16 | 24 = 16, pace: SeasonPace = 'blitz') => {
      sound.play('click');
      setBusy(true);
      try {
        const res = await spawnRealm(name, highStakes, gridSize, pace);
        setRealms(res.realms);
        handleSwitchRealm(res.realm.realmId);
        sound.play('claim');
        pushToast('success', `Spawned ${res.realm.name} (${res.realm.gridSize}×${res.realm.gridSize})!`);
      } catch (err) {
        sound.play('error');
        pushToast('error', err instanceof Error ? err.message : 'Failed to spawn shard');
      } finally {
        setBusy(false);
      }
    },
    [handleSwitchRealm, pushToast],
  );

  // Auto-Strike / Auto-Reveal on Arrival watcher (guarded by inFlightRevealsRef Set)
  useEffect(() => {
    if (!autoReveal || !wallet || !snapshot) return;
    const dueMarches = snapshot.marches.filter((m) => {
      if (m.attacker !== wallet.address || m.status !== 'marching') return false;
      if (nowMs < m.etaAt) return false;
      const key = `${activeRealmId}:${m.id}`;
      if (inFlightRevealsRef.current.has(key)) return false;
      return Boolean(getMarchWitness(wallet.address, m.id, m.marchCommitment));
    });

    for (const march of dueMarches) {
      const witness = getMarchWitness(wallet.address, march.id, march.marchCommitment);
      if (!witness) continue;
      const key = `${activeRealmId}:${march.id}`;
      inFlightRevealsRef.current.add(key);

      void realmApi
        .revealMarch({
          address: wallet.address,
          marchId: march.id,
          targetQ: witness.targetQ,
          targetR: witness.targetR,
          squad: witness.squad,
          salt: witness.salt,
        })
        .then((res) => {
          if (res.snapshot && activeRealmIdRef.current === activeRealmId) {
            setSnapshot(res.snapshot);
          }
          if (res.battleReport) {
            const enriched = enrichBattleReport(res.battleReport, res);
            setActiveBattleReport(enriched);
            recordBattleChronicle(enriched, { realmId: activeRealmId });
          }
          sound.play('march');
          const summary =
            typeof res.march === 'object' && res.march !== null && 'outcomeSummary' in res.march
              ? String((res.march as { outcomeSummary?: string }).outcomeSummary ?? '')
              : '';
          // The battle card already tells the story of a fight
          if (!res.battleReport) {
            pushToast('success', summary || `Your march reached (${witness.targetQ},${witness.targetR})!`);
          }
        })
        .catch(() => {
          // Allow retry after brief cooldown on transient errors
          window.setTimeout(() => {
            inFlightRevealsRef.current.delete(key);
          }, 4000);
        });
    }
  }, [autoReveal, wallet, snapshot, nowMs, activeRealmId, pushToast, recordBattleChronicle]);

  // Auto-defend: agents answer sieges and scouts instantly, so give humans the same safety net.
  // Uses only the garrison sealed in this browser; without it the manual buttons still apply.
  useEffect(() => {
    if (!autoReveal || !wallet || !snapshot) return;
    const me = wallet.address;

    const retryLater = (key: string) => {
      const tries = (autoDefendTriesRef.current.get(key) ?? 0) + 1;
      autoDefendTriesRef.current.set(key, tries);
      if (tries < 3) window.setTimeout(() => inFlightRevealsRef.current.delete(key), 1500);
    };
    /** The commitment that must be opened on this hex, or null when it was never sealed. */
    const sealedCommitment = (q: number, r: number): string | null => {
      const rift = snapshot.rifts.find((x) => x.q === q && x.r === r && x.status === 'claimed' && x.claimer === me);
      const tile = snapshot.tiles.find((t) => t.q === q && t.r === r);
      return rift?.claimerCommitment ?? tile?.garrisonCommitment ?? null;
    };

    for (const march of snapshot.marches) {
      const { revealedTargetQ: q, revealedTargetR: r } = march;
      if (march.status !== 'awaiting_defender_reveal' || march.attacker === me) continue;
      if (q === undefined || r === undefined) continue;
      const rift = snapshot.rifts.find((x) => x.q === q && x.r === r && x.status === 'claimed');
      const defender = rift?.claimer ?? snapshot.tiles.find((t) => t.q === q && t.r === r)?.owner;
      if (defender !== me) continue;

      const key = `${activeRealmId}:defend:${march.id}`;
      if (inFlightRevealsRef.current.has(key)) continue;
      const commitment = sealedCommitment(q, r);
      const witness = getGarrisonWitness(me, q, r);
      if (commitment && witness?.commitment !== commitment) continue;

      inFlightRevealsRef.current.add(key);
      void realmApi
        .resolveBattle({
          address: me,
          marchId: march.id,
          ...(commitment && witness
            ? { defenderSquad: witness.squad, defenderTrap: witness.trap, defenderSalt: witness.salt }
            : {}),
        })
        .then((res) => {
          if (activeRealmIdRef.current !== activeRealmId) return;
          if (res.snapshot) setSnapshot(res.snapshot);
          if (res.battleReport) {
            const enriched = enrichBattleReport(res.battleReport, res);
            setActiveBattleReport(enriched);
            recordBattleChronicle(enriched, { realmId: activeRealmId });
          }
          pushToast('info', `Auto-Defended the siege at (${q},${r})`);
        })
        .catch(() => retryLater(key));
    }

    const scout = snapshot.scouts.find((s) => {
      if (s.defender !== me || s.status !== 'pending' || nowMs >= s.deadlineAt) return false;
      if (inFlightRevealsRef.current.has(`${activeRealmId}:scout:${s.id}`)) return false;
      const witness = getGarrisonWitness(me, s.q, s.r);
      return Boolean(witness && witness.commitment === sealedCommitment(s.q, s.r));
    });
    if (scout && !autoScoutBusyRef.current) {
      const key = `${activeRealmId}:scout:${scout.id}`;
      inFlightRevealsRef.current.add(key);
      autoScoutBusyRef.current = true; // one proof at a time
      void (async () => {
        try {
          const proved = await proveScoutResponseBrowser({
            witness: getGarrisonWitness(me, scout.q, scout.r)!,
            queryType: scout.queryType,
            threshold: scout.threshold,
          });
          const res = await realmApi.respondScout({
            address: me,
            requestId: scout.id,
            meetsThreshold: proved.meetsThreshold,
            proof: proved.proof,
            publicSignals: proved.publicSignals,
            provingMs: proved.provingMs,
          });
          if (res.snapshot && activeRealmIdRef.current === activeRealmId) setSnapshot(res.snapshot);
          pushToast('info', `Auto-Answered a scout at (${scout.q},${scout.r}) without leaking counts`);
        } catch {
          retryLater(key);
        } finally {
          autoScoutBusyRef.current = false;
        }
      })();
    }
  }, [autoReveal, wallet, snapshot, nowMs, activeRealmId, pushToast, recordBattleChronicle]);

  // Auto-register saved wallet with World Node if not yet in snapshot.lords
  useEffect(() => {
    if (!wallet || !snapshot) return;
    if (snapshot.lords[wallet.address]) {
      registeredAddrRef.current = wallet.address;
      return;
    }
    if (registeredAddrRef.current === wallet.address) return;
    registeredAddrRef.current = wallet.address;
    void realmApi
      .register({
        address: wallet.address,
        callsign: wallet.callsign,
        isAgent: false,
        color: wallet.color,
      })
      .then((res) => {
        if (res.snapshot) setSnapshot(res.snapshot);
      })
      .catch(() => {
        registeredAddrRef.current = null;
      });
  }, [wallet, snapshot]);

  // Ensure a wallet exists (1-click seamless onboarding)
  const ensureWallet = useCallback(async (): Promise<WalletIdentity> => {
    if (wallet) {
      if (!snapshot?.lords[wallet.address]) {
        const res = await realmApi.register({
          address: wallet.address,
          callsign: wallet.callsign,
          isAgent: false,
          color: wallet.color,
        });
        if (res.snapshot) setSnapshot(res.snapshot);
      }
      return wallet;
    }
    const created = await createQuickPlayWallet();
    setWallet(created);
    const res = await realmApi.register({
      address: created.address,
      callsign: created.callsign,
      isAgent: false,
      color: created.color,
    });
    if (res.snapshot) setSnapshot(res.snapshot);
    return created;
  }, [wallet, snapshot]);

  const handleQuickPlay = async () => {
    sound.play('click');
    setBusy(true);
    try {
      const created = await createQuickPlayWallet();
      setWallet(created);
      registeredAddrRef.current = null;
      const res = await realmApi.register({
        address: created.address,
        callsign: created.callsign,
        isAgent: false,
        color: created.color,
      });
      if (res.snapshot) setSnapshot(res.snapshot);
      sound.play('claim');
      pushToast('success', `Welcome, ${created.callsign}! Stellar Ed25519 keypair ready.`);
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Failed to register Quick Play wallet');
    } finally {
      setBusy(false);
    }
  };

  /** Uses the name a lord already has on this shard. */
  const findLord = (address: string) => snapshotRef.current?.lords[address];

  /** Starts playing as a lord that is already saved in this browser. */
  const enterAsLord = async (lord: WalletIdentity) => {
    setWallet(lord);
    // Signing in again as the same lord changes no address, so ask for that lord's map explicitly
    switchRealmSubscription(activeRealmIdRef.current, lord.address);
    registeredAddrRef.current = lord.address;
    const res = await realmApi.register({
      address: lord.address,
      callsign: lord.callsign,
      isAgent: false,
      color: lord.color,
    });
    if (res.snapshot) setSnapshot(res.snapshot);
    sound.play('claim');
  };

  const handleConnectWallet = async () => {
    sound.play('click');
    setBusy(true);
    try {
      const connected = await connectWallet(findLord);
      await enterAsLord(connected);
      pushToast('success', `Signed in as ${connected.callsign}. Your wallet will ask again in 24 hours.`);
    } catch (err) {
      if (err instanceof WalletCancelled) return;
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Your wallet could not connect');
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchLord = async (address: string) => {
    const lord = loadKnownLords().find((l) => l.address === address);
    if (!lord) return;
    if (needsWalletSignIn(lord)) {
      await handleConnectWallet();
      return;
    }
    sound.play('click');
    setBusy(true);
    try {
      saveWallet(lord);
      await enterAsLord(lord);
      pushToast('success', `Playing as ${lord.callsign}`);
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Could not switch lord');
    } finally {
      setBusy(false);
    }
  };

  const handleImportSecret = async (secret: string) => {
    sound.play('click');
    setBusy(true);
    try {
      const imported = await importSecretWallet(secret, findLord);
      setWallet(imported);
      registeredAddrRef.current = null;
      const res = await realmApi.register({
        address: imported.address,
        callsign: imported.callsign,
        isAgent: false,
        color: imported.color,
      });
      if (res.snapshot) setSnapshot(res.snapshot);
      sound.play('claim');
      pushToast('success', `Imported Lord ${imported.callsign} (${imported.address.slice(0, 5)}…${imported.address.slice(-4)})!`);
      void refreshTestnetBalance(imported.address);
    } catch (err) {
      sound.play('error');
      const message = err instanceof Error ? err.message : 'Invalid secret key';
      pushToast('error', message);
      throw err instanceof Error ? err : new Error(message);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMute = () => {
    setSfxMuted(sound.toggleMute());
  };

  const handleToggleBgm = () => {
    setBgmEnabled(sound.toggleBgm());
  };

  const handleSelectTile = (q: number, r: number) => {
    sound.play('click');
    setSelectedCoord({ q, r });
    // On a phone the sheet would open on top of the hex that was just tapped.
    if (isPhone) {
      setFocusRequest({ q, r, nonce: Date.now(), zoom: 'keep' });
      setActiveBattleReport(null);
    }
    setRightCollapsed(false);
  };

  /** Lets the player tap a target. A phone needs the sheet out of the way and the whole range in view. */
  const startTargeting = (q: number, r: number) => {
    setTargetingFrom({ q, r });
    if (!isPhone) return;
    setActiveBattleReport(null);
    setRightCollapsed(true);
    setFocusRequest({ q, r, nonce: Date.now(), zoom: 0.6 });
  };

  const stopTargeting = () => {
    setTargetingFrom(null);
    if (isPhone) setRightCollapsed(false);
  };

  const handleFocusTile = (q: number, r: number) => {
    sound.play('click');
    setSelectedCoord({ q, r });
    setFocusRequest({ q, r, nonce: Date.now() });
    setRightCollapsed(false);
  };

  const handleFocusLord = (address: string) => {
    if (!snapshot) return;
    const stronghold =
      snapshot.tiles.find((t) => t.owner === address && t.isStronghold) ||
      snapshot.tiles.find((t) => t.owner === address);
    if (stronghold) {
      handleFocusTile(stronghold.q, stronghold.r);
    } else {
      const lordName = snapshot.lords[address]?.callsign || 'Lord';
      pushToast('info', `${lordName} has not claimed a Keep yet.`);
    }
  };

  const handleQuickTargetTile = (targetQ: number, targetR: number) => {
    if (!snapshot || !wallet) return;
    const myTiles = snapshot.tiles.filter((t) => t.owner === wallet.address);
    if (myTiles.length === 0) return;

    // Pick closest owned tile to the target
    let best = myTiles[0];
    let bestDist = hexDistance(best.q, best.r, targetQ, targetR);
    for (const t of myTiles) {
      const d = hexDistance(t.q, t.r, targetQ, targetR);
      if (d < bestDist) {
        best = t;
        bestDist = d;
      }
    }

    sound.play('click');
    setSelectedCoord({ q: best.q, r: best.r });
    setPickedTarget({ q: targetQ, r: targetR });
    setTargetingFrom(null);
    setRightCollapsed(false);
    const maxRange = getMaxMarchRange(snapshot.gridSize);
    if (bestDist > maxRange) {
      pushToast(
        'info',
        `Target (${targetQ},${targetR}) is ${bestDist} hexes away — conquer a closer hex first (max range ${maxRange})!`,
      );
    }
  };

  // === ON-CHAIN STELLAR TESTNET ANCHOR PIPELINE (NON-BLOCKING) ===
  const anchorActionOnTestnet = useCallback(
    async (params: {
      action:
        | 'verify_proof'
        | 'claim_stronghold'
        | 'commit_garrison'
        | 'launch_stealth_march'
        | 'upgrade_structure'
        | 'harvest_tile'
        | 'submit_drand_pulse';
      address: string;
      args: Record<string, unknown>;
      label: string;
    }): Promise<boolean> => {
      try {
        pushToast('info', `Anchoring ${params.label} on Stellar Testnet…`);
        const built = await realmApi.testnetBuildTx({
          action: params.action as Parameters<typeof realmApi.testnetBuildTx>[0]['action'],
          address: params.address,
          args: params.args,
        });
        const signedXdr = await signStellarXdr(built.unsignedXdr, built.networkPassphrase);
        const submitted = await realmApi.testnetSubmitTx({
          signedXdr,
          address: params.address,
          action: built.action || params.action,
          contractId: built.contractId,
          realmId: activeRealmIdRef.current,
        });
        if (submitted.snapshot) {
          setSnapshot(submitted.snapshot);
        }
        sound.play('zkSeal');
        pushToast(
          'success',
          `${params.label} confirmed on Testnet Ledger #${submitted.ledger}!`,
          { label: `TX ${submitted.txHash.slice(0, 6)}…${submitted.txHash.slice(-4)}`, href: submitted.explorerUrl },
        );
        void refreshTestnetBalance(params.address);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Testnet TX failed';
        pushToast('error', `Testnet anchor skipped (${params.label}): ${msg}`);
        return false;
      }
    },
    [pushToast, refreshTestnetBalance],
  );

  const handleAnchorOnChainSimple = useCallback(
    async (
      action: 'harvest_tile' | 'submit_drand_pulse',
      args: Record<string, unknown>,
      label: string,
      addressOverride?: string,
    ): Promise<boolean> => {
      const targetAddress = addressOverride || walletAddrRef.current;
      if (!targetAddress) {
        pushToast('info', 'Connect a wallet or click Play first!');
        return false;
      }
      return anchorActionOnTestnet({
        action,
        address: targetAddress,
        args,
        label,
      });
    },
    [anchorActionOnTestnet, pushToast],
  );

  const handleAnchorDrandPulse = useCallback(async () => {
    const pulse = snapshotRef.current?.latestDrand;
    if (!pulse) {
      pushToast('info', 'No drand pulse loaded yet.');
      return;
    }
    if (!walletAddrRef.current) {
      pushToast('info', 'Connect a wallet or click Play first!');
      return;
    }
    if (!testnetXlmBalance || Number(testnetXlmBalance) <= 0) {
      pushToast('info', 'Fund your Testnet wallet first to anchor a drand pulse on-chain.');
      return;
    }
    setAnchoringDrand(true);
    try {
      await handleAnchorOnChainSimple(
        'submit_drand_pulse',
        { round: pulse.round, signatureHex: pulse.signature },
        `drand #${pulse.round}`,
      );
    } finally {
      setAnchoringDrand(false);
    }
  }, [handleAnchorOnChainSimple, pushToast, testnetXlmBalance]);

  const handleAnchorProofOnChain = useCallback(
    async (
      proofId: string,
      circuit: 'garrison_commit' | 'scout_response' | 'stealth_march',
      publicSignals: string[],
      proof: Record<string, unknown>,
    ) => {
      setAnchoringProofId(proofId);
      try {
        const activeWallet = await ensureWallet();
        await anchorActionOnTestnet({
          action: 'verify_proof',
          address: activeWallet.address,
          args: { circuit, proof, publicSignals, proofId },
          label: `${circuit} proof`,
        });
      } finally {
        setAnchoringProofId(null);
      }
    },
    [ensureWallet, anchorActionOnTestnet],
  );

  // === GAMEPLAY & ZK ACTIONS ===

  const handleClaimStronghold = async (q: number, r: number) => {
    setBusy(true);
    setIsClaimingKeep(true);
    try {
      const activeWallet = await ensureWallet();
      const starterSquad: Squad = { vanguard: 3, ranger: 3, arcanist: 2, raider: 2 };
      const starterTrap: TrapType = 0;

      setProvingLabel(`Sealing starter Critter Keep at (${q},${r}) with garrison_commit…`);
      const proved = await proveGarrisonCommitBrowser({
        squad: starterSquad,
        trap: starterTrap,
        maxTotalUnits: 10,
      });

      const res = await realmApi.claimStronghold({
        address: activeWallet.address,
        q,
        r,
        commitment: proved.commitment,
        threatTier: proved.threatTier,
        proof: proved.proof,
        publicSignals: proved.publicSignals,
        provingMs: proved.provingMs,
      });

      saveGarrisonWitness(activeWallet.address, {
        q,
        r,
        squad: starterSquad,
        trap: starterTrap,
        salt: proved.salt,
        commitment: proved.commitment,
        threatTier: proved.threatTier,
        updatedAt: Date.now(),
      });

      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm(activeRealmIdRef.current, activeWallet.address);

      // Immediately center & glide camera to Close zoom on the player's new Keep and open its drawer!
      setSelectedCoord({ q, r });
      setFocusRequest({ q, r, nonce: Date.now() });
      setRightCollapsed(false);

      sound.play('claim');
      pushToast('success', `Critter Keep planted at (${q},${r})! Cloaked in ${proved.provingMs}ms.`);

      if (onChainMode) {
        void anchorActionOnTestnet({
          action: 'claim_stronghold',
          address: activeWallet.address,
          args: {
            realmId: activeRealmIdRef.current,
            q,
            r,
            commitment: proved.commitment,
            threatTier: proved.threatTier,
            circuit: 'garrison_commit',
            proof: proved.proof,
            publicSignals: proved.publicSignals,
          },
          label: `Keep (${q},${r})`,
        });
      }
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Claim Stronghold failed');
    } finally {
      setProvingLabel(null);
      setIsClaimingKeep(false);
      setBusy(false);
    }
  };

  const showRiftEcho = useCallback((hint: RiftEchoHint, q: number, r: number) => {
    const ts = Date.now();
    setRiftEchoLog((prev) => {
      const deduped = prev.filter(
        (entry) => !(entry.q === q && entry.r === r && entry.hint.direction === hint.direction && entry.hint.distance === hint.distance),
      );
      return [{ q, r, hint, ts }, ...deduped].slice(0, 3);
    });
    if (riftEchoTimerRef.current !== null) {
      window.clearTimeout(riftEchoTimerRef.current);
    }
    riftEchoTimerRef.current = window.setTimeout(() => {
      setRiftEchoLog([]);
      riftEchoTimerRef.current = null;
    }, 8000);
  }, []);

  useEffect(() => {
    return () => {
      if (riftEchoTimerRef.current !== null) {
        window.clearTimeout(riftEchoTimerRef.current);
      }
    };
  }, []);

  const handleExploreTile = useCallback(
    async (q: number, r: number, silent = false) => {
      if (scanningRef.current) return;
      scanningRef.current = true;
      setScanningCoord({ q, r });
      const startedAt = Date.now();
      try {
        const activeWallet = wallet ?? (silent ? null : await ensureWallet());
        if (!activeWallet) return;
        const realmId = activeRealmIdRef.current;
        const scanHash = await computeLocalScanHash(q, r, realmId);
        const res = await realmApi.exploreTile({
          address: activeWallet.address,
          q,
          r,
          scanHash,
        });
        if (res.snapshot && activeRealmIdRef.current === realmId) {
          setSnapshot(res.snapshot);
        }
        if (typeof res.scanEnergy === 'number') {
          const max = typeof res.maxScanEnergy === 'number' ? res.maxScanEnergy : 12;
          scanEnergyRef.current = {
            energy: res.scanEnergy,
            max,
            updatedAt: Date.now(),
          };
          if (res.scanEnergy <= 0) {
            if (!autoScanPausedEnergyRef.current && silent) {
              pushToast('info', 'Scan energy recharging — Auto-Scan will resume automatically!');
            }
            autoScanPausedEnergyRef.current = true;
          } else {
            autoScanPausedEnergyRef.current = false;
          }
        }
        if (res.newlyExplored) {
          if (res.discovered?.hasRift) {
            sound.play('rift');
            pushToast(
              'success',
              `Discovered Rift Dungeon "${res.discovered.riftName || 'Unknown Rift'}" (+${res.bonusGold ?? 6}g)!`,
            );
          } else if (res.discovered?.hasRivalKeep) {
            sound.play('alert');
            pushToast(
              'info',
              `Spotted Rival Keep border (${res.discovered.rivalCallsign || 'Rival'}) at (${q},${r})!`,
            );
          } else {
            sound.play('alert');
          }
          if (res.riftEcho && !res.discovered?.hasRift) {
            showRiftEcho(res.riftEcho, q, r);
          }
        }
        completeTutorialStep('scan_mist');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not scan hex';
        const isEnergyError = /scan energy|recharging|429/i.test(msg);
        if (isEnergyError) {
          const prevMax = scanEnergyRef.current?.max ?? 12;
          scanEnergyRef.current = {
            energy: 0,
            max: prevMax,
            updatedAt: Date.now(),
          };
          if (!autoScanPausedEnergyRef.current) {
            pushToast(
              'info',
              silent
                ? 'Scan energy recharging — Auto-Scan paused until energy regenerates.'
                : msg,
            );
          }
          autoScanPausedEnergyRef.current = true;
        } else if (!silent) {
          sound.play('error');
          pushToast('error', msg);
        }
      } finally {
        const elapsed = Date.now() - startedAt;
        const minPulseMs = 260;
        if (elapsed < minPulseMs) {
          await new Promise((resolve) => window.setTimeout(resolve, minPulseMs - elapsed));
        }
        scanningRef.current = false;
        setScanningCoord((prev) => (prev && prev.q === q && prev.r === r ? null : prev));
      }
    },
    [wallet, ensureWallet, pushToast, showRiftEcho, completeTutorialStep],
  );

  const handleUpgradeStructure = async (q: number, r: number, structure: StructureKind) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.upgradeStructure({ address: activeWallet.address, q, r, structure });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('upgrade');
      pushToast('success', `Upgraded ${structure} at (${q},${r})!`);
      completeTutorialStep('recruit_build');

      if (onChainMode) {
        void anchorActionOnTestnet({
          action: 'upgrade_structure',
          address: activeWallet.address,
          args: { realmId: activeRealmIdRef.current, q, r, structure },
          label: `Upgrade ${structure} (${q},${r})`,
        });
      }
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Upgrade failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRecruit = async (q: number, r: number, unit: UnitKey, count: number) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.recruit({ address: activeWallet.address, q, r, unit, count });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('recruit');
      pushToast('success', `Recruiting ${count} critter${count === 1 ? '' : 's'} at (${q},${r})`);
      completeTutorialStep('recruit_build');
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Recruit failed');
    } finally {
      setBusy(false);
    }
  };

  const handleHarvest = async (q: number, r: number) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.harvest({ address: activeWallet.address, q, r });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      const harvestedGold = typeof res.harvestedGold === 'number' ? Math.round(res.harvestedGold) : 0;
      const harvestedEss = typeof res.harvestedEssence === 'number' ? Math.round(res.harvestedEssence) : 0;
      sound.play('loot');
      pushToast(
        'success',
        harvestedGold > 0 || harvestedEss > 0
          ? `Harvested +${harvestedGold}g${harvestedEss > 0 ? ` +${harvestedEss}E` : ''} from (${q},${r})!`
          : `Harvested RealmGold from (${q},${r})!`,
      );

      if (onChainMode && testnetXlmBalance && Number(testnetXlmBalance) > 0) {
        void handleAnchorOnChainSimple(
          'harvest_tile',
          { realmId: activeRealmIdRef.current, q, r },
          `Harvest (${q},${r})`,
          activeWallet.address,
        );
      }
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Harvest failed');
    } finally {
      setBusy(false);
    }
  };

  const handleHarvestAll = async () => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.harvestAll({ address: activeWallet.address });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      const totalGold = typeof res.totalGold === 'number' ? Math.round(res.totalGold) : 0;
      const totalEss = typeof res.totalEssence === 'number' ? Math.round(res.totalEssence) : 0;
      const count = Array.isArray(res.tilesHarvested) ? res.tilesHarvested.length : 0;
      sound.play('loot');
      pushToast(
        'success',
        `Collected +${totalGold}g${totalEss > 0 ? ` +${totalEss}e` : ''} across ${count || 'all'} tile${count === 1 ? '' : 's'}!`,
      );
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Collect All failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCommitGarrison = async (
    q: number,
    r: number,
    squad: Squad,
    trap: TrapType,
    maxUnits: number,
  ) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      setProvingLabel(`Proving hidden garrison & trap at (${q},${r}) with garrison_commit…`);
      const proved = await proveGarrisonCommitBrowser({
        squad,
        trap,
        maxTotalUnits: maxUnits,
      });

      const res = await realmApi.commitGarrison({
        address: activeWallet.address,
        q,
        r,
        commitment: proved.commitment,
        threatTier: proved.threatTier,
        proof: proved.proof,
        publicSignals: proved.publicSignals,
        provingMs: proved.provingMs,
      });

      saveGarrisonWitness(activeWallet.address, {
        q,
        r,
        squad,
        trap,
        salt: proved.salt,
        commitment: proved.commitment,
        threatTier: proved.threatTier,
        updatedAt: Date.now(),
      });

      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('zkSeal');
      pushToast('success', `ZK Garrison sealed (Tier ${proved.threatTier}) in ${proved.provingMs}ms!`);
      completeTutorialStep('seal_trap');

      if (onChainMode) {
        void anchorActionOnTestnet({
          action: 'commit_garrison',
          address: activeWallet.address,
          args: {
            realmId: activeRealmIdRef.current,
            q,
            r,
            commitment: proved.commitment,
            threatTier: proved.threatTier,
            circuit: 'garrison_commit',
            proof: proved.proof,
            publicSignals: proved.publicSignals,
          },
          label: `ZK Garrison (${q},${r})`,
        });
      }
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Commit ZK Garrison failed');
    } finally {
      setProvingLabel(null);
      setBusy(false);
    }
  };

  const handleLaunchStealthMarch = async (
    fromQ: number,
    fromR: number,
    targetQ: number,
    targetR: number,
    squad: Squad,
    maxUnits: number,
  ) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      setProvingLabel(`Concealing target (${targetQ},${targetR}) with stealth_march Groth16…`);
      const maxRange = getMaxMarchRange(snapshotRef.current?.gridSize ?? 16);
      const proved = await proveStealthMarchBrowser({
        originQ: fromQ,
        originR: fromR,
        targetQ,
        targetR,
        squad,
        maxRange,
        maxSquadUnits: maxUnits,
      });

      const res = await realmApi.launchStealthMarch({
        address: activeWallet.address,
        fromQ,
        fromR,
        marchCommitment: proved.marchCommitment,
        squadSize: proved.squadSize,
        proof: proved.proof,
        publicSignals: proved.publicSignals,
        provingMs: proved.provingMs,
      });

      const returnedId = res.march?.id || res.marchId;
      saveMarchWitness(activeWallet.address, {
        marchId: returnedId,
        fromQ,
        fromR,
        targetQ,
        targetR,
        squad,
        salt: proved.salt,
        marchCommitment: proved.marchCommitment,
        squadSize: proved.squadSize,
        createdAt: Date.now(),
      });

      setTargetingFrom(null);
      setPickedTarget(null);
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('march');
      pushToast(
        'success',
        `Stealth March launched (${proved.squadSize} critters)! Target hidden via Groth16 (${proved.provingMs}ms).`,
      );
      completeTutorialStep('capture_hex');

      if (onChainMode) {
        void anchorActionOnTestnet({
          action: 'launch_stealth_march',
          address: activeWallet.address,
          args: {
            realmId: activeRealmIdRef.current,
            fromQ,
            fromR,
            marchCommitment: proved.marchCommitment,
            squadSize: proved.squadSize,
            circuit: 'stealth_march',
            proof: proved.proof,
            publicSignals: proved.publicSignals,
          },
          label: `Stealth March (${fromQ},${fromR})`,
        });
      }
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Stealth March failed');
    } finally {
      setProvingLabel(null);
      setBusy(false);
    }
  };

  const handleRequestScout = async (
    q: number,
    r: number,
    queryType: ScoutQueryType,
    threshold: number,
  ) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.requestScout({
        address: activeWallet.address,
        q,
        r,
        queryType,
        threshold,
      });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('alert');
      if (res.unsealed) {
        const units = typeof res.reserveUnits === 'number' ? res.reserveUnits : 0;
        pushToast('info', `Unsealed tile (${units} critters) — no hidden ZK trap, 0g fee!`);
      } else {
        pushToast('info', `ZK Scout dispatched to (${q},${r})! Awaiting defender's Groth16 proof.`);
      }
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Scout request failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRespondScout = async (req: ScoutRequest) => {
    if (!wallet) return;
    setBusy(true);
    try {
      const witness = getGarrisonWitness(wallet.address, req.q, req.r);
      if (!witness) {
        throw new Error(`No local ZK garrison witness found for (${req.q},${req.r}). Seal your ZK Garrison first!`);
      }
      setProvingLabel(`Proving truthful scout answer for (${req.q},${req.r}) with scout_response…`);
      const proved = await proveScoutResponseBrowser({
        witness,
        queryType: req.queryType,
        threshold: req.threshold,
      });

      const res = await realmApi.respondScout({
        address: wallet.address,
        requestId: req.id,
        meetsThreshold: proved.meetsThreshold,
        proof: proved.proof,
        publicSignals: proved.publicSignals,
        provingMs: proved.provingMs,
      });

      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('zkSeal');
      pushToast(
        'success',
        `ZK Scout answered (${proved.meetsThreshold ? 'YES' : 'NO'}) without leaking counts! (${proved.provingMs}ms)`,
      );
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Scout response failed');
    } finally {
      setProvingLabel(null);
      setBusy(false);
    }
  };

  const handleRevealMarch = async (march: StealthMarch) => {
    if (!wallet) return;
    const key = `${activeRealmId}:${march.id}`;
    inFlightRevealsRef.current.add(key);
    setBusy(true);
    try {
      const w = getMarchWitness(wallet.address, march.id, march.marchCommitment);
      if (!w) {
        throw new Error('March secret witness not found in browser vault!');
      }
      const res = await realmApi.revealMarch({
        address: wallet.address,
        marchId: march.id,
        targetQ: w.targetQ,
        targetR: w.targetR,
        squad: w.squad,
        salt: w.salt,
      });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      if (res.battleReport) {
        const enriched = enrichBattleReport(res.battleReport, res);
        setActiveBattleReport(enriched);
        recordBattleChronicle(enriched);
      }
      sound.play('march');
      const summary =
        typeof res.march === 'object' && res.march !== null && 'outcomeSummary' in res.march
          ? String((res.march as { outcomeSummary?: string }).outcomeSummary ?? '')
          : '';
      if (!res.battleReport) pushToast('success', summary || `Your march reached (${w.targetQ},${w.targetR})!`);
    } catch (err) {
      inFlightRevealsRef.current.delete(key);
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Reveal March failed');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveBattle = async (march: StealthMarch, asDefender: boolean) => {
    if (!wallet) return;
    setBusy(true);
    try {
      let payload: {
        address: string;
        marchId: string;
        defenderSquad?: Squad;
        defenderTrap?: TrapType;
        defenderSalt?: string;
      } = {
        address: wallet.address,
        marchId: march.id,
      };

      if (asDefender && march.revealedTargetQ !== undefined && march.revealedTargetR !== undefined) {
        const { revealedTargetQ: q, revealedTargetR: r } = march;
        const sealed = Boolean(
          snapshot?.tiles.find((t) => t.q === q && t.r === r)?.garrisonCommitment ||
            snapshot?.rifts.find((x) => x.q === q && x.r === r && x.claimer === wallet.address)?.claimerCommitment,
        );
        const witness = getGarrisonWitness(wallet.address, q, r);
        if (sealed && !witness) {
          throw new Error(`No local ZK garrison witness found for (${q},${r})!`);
        }
        // An unsealed hex has nothing to reveal: it defends with a default squad.
        if (sealed && witness) {
          payload = {
            ...payload,
            defenderSquad: witness.squad,
            defenderTrap: witness.trap,
            defenderSalt: witness.salt,
          };
        }
      }

      const res = await realmApi.resolveBattle(payload);
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      if (res.battleReport) {
        const enriched = enrichBattleReport(res.battleReport, res);
        setActiveBattleReport(enriched);
        recordBattleChronicle(enriched);
      }
      sound.play('loot');
      pushToast('success', 'Battle resolved with verifiable drand randomness!');
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Resolve Battle failed');
    } finally {
      setBusy(false);
    }
  };

  const handleEquipRelic = async (q: number, r: number, tokenId: number) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.equipRelic({ address: activeWallet.address, q, r, tokenId });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('upgrade');
      pushToast('success', `SEP-50 Relic #${tokenId} equipped at (${q},${r})!`);
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Equip Relic failed');
    } finally {
      setBusy(false);
    }
  };

  const handleClaimRiftCollapse = async (riftId: string) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.claimRiftCollapse({ address: activeWallet.address, riftId });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('loot');
      const mintedRelic = (res.relic ?? null) as RelicNFT | null;
      pushToast(
        'success',
        mintedRelic
          ? `Rift collapsed! Loot burst + Relic "${mintedRelic.name}" (#${mintedRelic.tokenId})!`
          : 'Rift collapsed! Loot burst + SEP-50 Relic NFT minted!',
      );

      // Non-blocking real Testnet SEP-50 Relic NFT mint when On-Chain Mode is ON
      if (onChainMode && mintedRelic) {
        const targetRealmId = activeRealmIdRef.current;
        pushToast('info', `Minting SEP-50 Relic "${mintedRelic.name}" on Stellar Testnet…`);
        void realmApi
          .testnetMintRelic({
            address: activeWallet.address,
            relicTokenId: mintedRelic.tokenId,
            relicKind: mintedRelic.kind,
            name: mintedRelic.name,
            bonusDesc: mintedRelic.bonusText,
            realmId: targetRealmId,
          })
          .then((mintRes) => {
            if (mintRes.snapshot && activeRealmIdRef.current === targetRealmId) {
              setSnapshot(mintRes.snapshot);
            }
            sound.play('zkSeal');
            pushToast(
              'success',
              `SEP-50 Relic #${mintRes.tokenId} minted on Testnet Ledger #${mintRes.ledger}!`,
              mintRes.explorerUrl
                ? { label: `TX ${mintRes.txHash.slice(0, 6)}…${mintRes.txHash.slice(-4)}`, href: mintRes.explorerUrl }
                : undefined,
            );
            void refreshTestnetBalance(activeWallet.address);
          })
          .catch((mintErr) => {
            const msg = mintErr instanceof Error ? mintErr.message : 'Testnet Relic mint failed';
            pushToast('error', `Testnet Relic mint skipped: ${msg}`);
          });
      }
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Rift collapse claim failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDelveRift = async (riftId: string, choice: 'smash_boss' | 'sneak_vault') => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.delveRift({
        address: activeWallet.address,
        riftId,
        choice,
      });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      const outcome = typeof res.outcome === 'string' ? res.outcome : 'Rift Delve complete!';
      if (choice === 'smash_boss' && res.success === false) {
        sound.play('alert');
        pushToast('info', outcome);
      } else {
        sound.play('loot');
        pushToast('success', outcome);
      }
      completeTutorialStep('hunt_rift');
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Rift Delve failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSpawnRift = async () => {
    setBusy(true);
    try {
      const res = await realmApi.spawnRift({ address: wallet?.address });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('rift');
      pushToast('info', 'Fresh drand-seeded Jelly-Void Rift tore open on the Atlas!');
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Spawn Rift failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateWarband = async (name: string) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.createWarband({ address: activeWallet.address, name });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('claim');
      pushToast('success', `Warband "${name}" founded!`);
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Create Warband failed');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinWarband = async (warbandId: string) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.joinWarband({ address: activeWallet.address, warbandId });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('upgrade');
      pushToast('success', 'Joined Warband!');
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Join Warband failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSignTreaty = async (partnerAddress: string, bondEach: number) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.signTreaty({
        address: activeWallet.address,
        partnerAddress,
        bondEach,
      });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('zkSeal');
      pushToast('success', `Treaty proposed (${bondEach}g bond locked)! Awaiting partner acceptance.`);
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Propose Treaty failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptTreaty = async (treatyId: string) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.acceptTreaty({
        address: activeWallet.address,
        treatyId,
      });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('zkSeal');
      pushToast('success', 'Treaty signed. You both earn more trade Gold.');
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Accept Treaty failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDeclineTreaty = async (treatyId: string) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.declineTreaty({
        address: activeWallet.address,
        treatyId,
      });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('click');
      pushToast('info', 'Treaty declined/cancelled. Proposer bond refunded.');
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Decline Treaty failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePostBounty = async (
    kind: Bounty['kind'],
    targetQ: number,
    targetR: number,
    rewardGold: number,
  ) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.postBounty({
        address: activeWallet.address,
        kind,
        targetQ,
        targetR,
        rewardGold,
      });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('alert');
      pushToast('success', `Posted ${rewardGold}g bounty on (${targetQ},${targetR})!`);
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Post Bounty failed');
    } finally {
      setBusy(false);
    }
  };

  const handleClaimBounty = async (bountyId: string) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.claimBounty({ address: activeWallet.address, bountyId });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('loot');
      pushToast('success', 'Bounty reward claimed!');
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Claim Bounty failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelBounty = async (bountyId: string) => {
    setBusy(true);
    try {
      const activeWallet = await ensureWallet();
      const res = await realmApi.cancelBounty({ address: activeWallet.address, bountyId });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      sound.play('click');
      pushToast('info', 'Bounty cancelled — escrowed Gold refunded!');
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Cancel Bounty failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePlaceBeacon = useCallback(
    async (q: number, r: number, kind: BeaconKind, note?: string) => {
      try {
        const activeWallet = await ensureWallet();
        const realmId = activeRealmIdRef.current;
        const body: Record<string, unknown> = {
          address: activeWallet.address,
          q,
          r,
          kind,
          ...(note ? { note } : {}),
        };
        const auth = await signActionPayload(body);
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (auth) {
          headers['x-stellar-address'] = auth.address;
          headers['x-stellar-timestamp'] = auth.timestamp;
          headers['x-stellar-signature'] = auth.signature;
        }
        const res = await fetch(`/api/realm/${realmId}/beacon`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          message?: string;
          beacon?: TacticalBeacon;
          snapshot?: RealmSnapshot;
        };
        if (!res.ok || data.error) {
          throw new Error(data.error || data.message || `Beacon ping failed (${res.status})`);
        }
        if (data.snapshot) {
          setSnapshot(hydrateSparseSnapshot(data.snapshot));
        } else if (data.beacon) {
          setSnapshot((prev) => {
            if (!prev) return prev;
            const now = Date.now();
            const existing = (prev.beacons ?? []).filter(
              (b) => b.expiresAt > now && b.id !== data.beacon!.id,
            );
            return { ...prev, beacons: [...existing, data.beacon!] };
          });
        }
        sound.play('click');
        const label = kind === 'rally' ? 'Rally' : kind === 'rift' ? 'Rift' : 'Danger';
        pushToast('info', `${label} beacon pinged at (${q},${r})!`);
        completeTutorialStep('hunt_rift');
      } catch (err) {
        sound.play('error');
        pushToast('error', err instanceof Error ? err.message : 'Beacon ping failed');
      }
    },
    [ensureWallet, pushToast, completeTutorialStep],
  );

  const handleBroadcastLocation = useCallback(
    async (q: number, r: number) => {
      try {
        const activeWallet = await ensureWallet();
        const realmId = activeRealmIdRef.current;
        const body: Record<string, unknown> = {
          address: activeWallet.address,
          q,
          r,
        };
        const auth = await signActionPayload(body);
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (auth) {
          headers['x-stellar-address'] = auth.address;
          headers['x-stellar-timestamp'] = auth.timestamp;
          headers['x-stellar-signature'] = auth.signature;
        }
        const res = await fetch(`/api/realm/${realmId}/expose`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          message?: string;
          exposedHex?: ExposedHex;
          exposed?: ExposedHex;
          snapshot?: RealmSnapshot;
        };
        if (!res.ok || data.error) {
          throw new Error(data.error || data.message || `Expose failed (${res.status})`);
        }
        const returnedExposed = data.exposedHex ?? data.exposed;
        if (data.snapshot) {
          setSnapshot(hydrateSparseSnapshot(data.snapshot));
        } else if (returnedExposed) {
          setSnapshot((prev) => {
            if (!prev) return prev;
            const now = Date.now();
            const existing = (prev.exposedHexes ?? []).filter(
              (e) => e.expiresAt > now && !(e.q === returnedExposed.q && e.r === returnedExposed.r),
            );
            return { ...prev, exposedHexes: [...existing, returnedExposed] };
          });
        }
        sound.play('alert');
        pushToast('success', `Exposed (${q},${r}) to the entire Realm for 3m!`);
      } catch (err) {
        sound.play('error');
        pushToast('error', err instanceof Error ? err.message : 'Expose location failed');
      }
    },
    [ensureWallet, pushToast],
  );

  const handleExportMapChart = useCallback(async () => {
    try {
      const activeWallet = await ensureWallet();
      const realmId = activeRealmIdRef.current;
      const body: Record<string, unknown> = {
        address: activeWallet.address,
      };
      const auth = await signActionPayload(body);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (auth) {
        headers['x-stellar-address'] = auth.address;
        headers['x-stellar-timestamp'] = auth.timestamp;
        headers['x-stellar-signature'] = auth.signature;
      }
      const res = await fetch(`/api/realm/${realmId}/map-export`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        chart?: CartographerChart;
      } & Partial<CartographerChart>;
      if (!res.ok || data.error) {
        throw new Error(data.error || data.message || `Chart export failed (${res.status})`);
      }
      const chart = (data.chart ?? data) as CartographerChart;
      const chartJson = JSON.stringify(chart);
      const count = Array.isArray(chart.coords) ? chart.coords.length : 0;
      let copied = false;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(chartJson);
          copied = true;
        }
      } catch {
        copied = false;
      }
      if (copied) {
        sound.play('claim');
        pushToast('success', `Cartographer Chart copied (${count} explored hexes)!`);
        return;
      }
      // Fallback: download JSON file or show copy prompt
      try {
        const blob = new Blob([chartJson], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `hex-dagger-chart-r${realmId}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        sound.play('claim');
        pushToast('success', `Cartographer Chart downloaded (${count} explored hexes)!`);
      } catch {
        window.prompt('Copy Cartographer Chart JSON:', chartJson);
      }
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Map chart export failed');
    }
  }, [ensureWallet, pushToast]);

  const handleImportMapChart = useCallback(
    async (rawJson: string): Promise<boolean> => {
      try {
        const trimmed = rawJson.trim();
        if (!trimmed) {
          throw new Error('Paste a Cartographer Chart JSON string first.');
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          throw new Error('Invalid chart JSON — check that you pasted the complete chart.');
        }
        const chart =
          parsed && typeof parsed === 'object' && 'chart' in parsed && (parsed as { chart?: unknown }).chart
            ? (parsed as { chart: CartographerChart }).chart
            : (parsed as CartographerChart);
        const activeWallet = await ensureWallet();
        const realmId = activeRealmIdRef.current;
        const body: Record<string, unknown> = {
          address: activeWallet.address,
          chart,
        };
        const auth = await signActionPayload(body);
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (auth) {
          headers['x-stellar-address'] = auth.address;
          headers['x-stellar-timestamp'] = auth.timestamp;
          headers['x-stellar-signature'] = auth.signature;
        }
        const res = await fetch(`/api/realm/${realmId}/map-import`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          message?: string;
          importedCount?: number;
          totalExplored?: number;
          exportedByCallsign?: string;
          snapshot?: RealmSnapshot;
        };
        if (!res.ok || data.error) {
          throw new Error(data.error || data.message || `Chart import failed (${res.status})`);
        }
        if (data.snapshot) {
          setSnapshot(hydrateSparseSnapshot(data.snapshot));
        }
        sound.play('claim');
        const importedCount = typeof data.importedCount === 'number' ? data.importedCount : 0;
        const from = data.exportedByCallsign || chart.exportedByCallsign || 'Ally';
        pushToast('success', `Imported +${importedCount} explored hexes from ${from}!`);
        return true;
      } catch (err) {
        sound.play('error');
        pushToast('error', err instanceof Error ? err.message : 'Map chart import failed');
        return false;
      }
    },
    [ensureWallet, pushToast],
  );

  const selectedTile = useMemo(() => {
    if (!snapshot || !selectedCoord) return null;
    return snapshot.tiles.find((t) => t.q === selectedCoord.q && t.r === selectedCoord.r) ?? null;
  }, [snapshot, selectedCoord]);

  const myTiles = useMemo(() => {
    if (!snapshot || !wallet) return [];
    return snapshot.tiles.filter((t) => t.owner === wallet.address);
  }, [snapshot, wallet]);

  const hasStronghold = myTiles.length > 0;

  // Best guaranteed valid open spawn hex (prefers lit clearing when Fog-of-War is active)
  const suggestedSpawnCoord = useMemo(() => {
    if (!snapshot || hasStronghold) return null;
    const pool = snapshot.fogMode
      ? snapshot.tiles.filter((t) => t.visibility === 'visible')
      : snapshot.tiles;
    return (
      pickBestSpawnHex(pool, snapshot.rifts, snapshot.gridSize) ??
      pickBestSpawnHex(snapshot.tiles, snapshot.rifts, snapshot.gridSize)
    );
  }, [snapshot, hasStronghold]);

  // Keep the Right Tile Drawer focused on the lit spawn clearing (never Uncharted Mist) before first Keep drop
  useEffect(() => {
    if (!snapshot || hasStronghold || !suggestedSpawnCoord) return;
    const cur = selectedCoord
      ? snapshot.tiles.find((t) => t.q === selectedCoord.q && t.r === selectedCoord.r)
      : null;
    if (!cur || cur.visibility === 'unexplored') {
      setSelectedCoord(suggestedSpawnCoord);
    }
  }, [snapshot, hasStronghold, suggestedSpawnCoord, selectedCoord]);

  const handleDropBestKeep = useCallback(async () => {
    if (!snapshot || busy || hasStronghold) return;
    const target =
      suggestedSpawnCoord ??
      pickBestSpawnHex(snapshot.tiles, snapshot.rifts, snapshot.gridSize);
    if (!target) {
      pushToast('error', 'No open frontier hex available on this shard. Try spawning a fresh shard!');
      return;
    }
    await handleClaimStronghold(target.q, target.r);
  }, [snapshot, busy, hasStronghold, suggestedSpawnCoord, pushToast]);

  const maxMarchRange = getMaxMarchRange(snapshot?.gridSize ?? 16);

  const activeBeacons = useMemo(() => {
    const list = snapshot?.beacons;
    if (!list || list.length === 0) return [];
    return list.filter((b) => b.expiresAt > nowMs);
  }, [snapshot?.beacons, nowMs]);

  const activeExposedHexes = useMemo(() => {
    const list = snapshot?.exposedHexes;
    if (!list || list.length === 0) return [];
    return list.filter((e) => e.expiresAt > nowMs);
  }, [snapshot?.exposedHexes, nowMs]);

  const myActiveMarches = useMemo(() => {
    if (!snapshot || !wallet) return [];
    return snapshot.marches.filter(
      (m) =>
        m.attacker === wallet.address &&
        (m.status === 'marching' || m.status === 'awaiting_defender_reveal'),
    );
  }, [snapshot, wallet]);

  // Compute unexplored frontier fog hexes directly bordering explored/visible terrain,
  // prioritized by the active Smart Auto-Scan explorer mode ('echo' | 'core' | 'spiral').
  const frontierList = useMemo(() => {
    if (!snapshot || !snapshot.fogMode) return [];
    const activeVision = new Set<string>();
    const exploredSet = new Set<string>();
    for (const tile of snapshot.tiles) {
      const vis = tile.visibility ?? 'visible';
      const key = coordKey(tile.q, tile.r);
      if (vis === 'visible') {
        activeVision.add(key);
        exploredSet.add(key);
      } else if (vis === 'explored') {
        exploredSet.add(key);
      }
    }
    const raw = getFrontierFogCoords(snapshot.tiles, snapshot.gridSize, activeVision, exploredSet);
    if (raw.length <= 1) return raw;

    const center = Math.floor(snapshot.gridSize / 2);
    const homeTile = myTiles.find((t) => t.isStronghold) ?? myTiles[0] ?? null;
    const homeQ = homeTile?.q ?? center;
    const homeR = homeTile?.r ?? center;

    const latestEcho = riftEchoLog[0] ?? null;
    if (exploreMode === 'echo' && latestEcho) {
      const [ux, uy] = COMPASS_UNIT_VECTORS[latestEcho.hint.direction];
      const ox = latestEcho.q + ((latestEcho.r & 1) !== 0 ? 0.5 : 0);
      const oy = latestEcho.r * SQRT3_OVER_2;
      const tx = ox + ux * Math.max(1, latestEcho.hint.distance);
      const ty = oy + uy * Math.max(1, latestEcho.hint.distance);
      return [...raw].sort((a, b) => {
        const ax = a.q + ((a.r & 1) !== 0 ? 0.5 : 0);
        const ay = a.r * SQRT3_OVER_2;
        const bx = b.q + ((b.r & 1) !== 0 ? 0.5 : 0);
        const by = b.r * SQRT3_OVER_2;
        const alen = Math.hypot(ax - ox, ay - oy) || 1;
        const blen = Math.hypot(bx - ox, by - oy) || 1;
        const aCos = ((ax - ox) * ux + (ay - oy) * uy) / alen;
        const bCos = ((bx - ox) * ux + (by - oy) * uy) / blen;
        const aScore = Math.hypot(ax - tx, ay - ty) + (1 - aCos) * 1.5;
        const bScore = Math.hypot(bx - tx, by - ty) + (1 - bCos) * 1.5;
        return aScore - bScore;
      });
    }

    if (exploreMode === 'core') {
      return [...raw].sort(
        (a, b) =>
          hexDistance(a.q, a.r, center, center) - hexDistance(b.q, b.r, center, center) ||
          hexDistance(a.q, a.r, homeQ, homeR) - hexDistance(b.q, b.r, homeQ, homeR),
      );
    }

    // 'spiral' (and fallback for 'echo' when no echo exists yet)
    return [...raw].sort(
      (a, b) => hexDistance(a.q, a.r, homeQ, homeR) - hexDistance(b.q, b.r, homeQ, homeR),
    );
  }, [snapshot, exploreMode, riftEchoLog, myTiles]);

  const frontierKeySet = useMemo(() => {
    const s = new Set<string>();
    for (const c of frontierList) s.add(coordKey(c.q, c.r));
    return s;
  }, [frontierList]);

  const handleCycleExploreMode = useCallback(() => {
    sound.play('click');
    setExploreMode((prev) => {
      const idx = EXPLORE_MODE_ORDER.indexOf(prev);
      const next = EXPLORE_MODE_ORDER[(idx + 1) % EXPLORE_MODE_ORDER.length];
      pushToast('info', `Auto-Scan mode: ${EXPLORE_MODE_META[next].label} — ${EXPLORE_MODE_META[next].desc}`);
      return next;
    });
  }, [pushToast]);

  const handleToggleAutoExplore = useCallback(() => {
    sound.play('click');
    setAutoExplore((prev) => {
      const next = !prev;
      if (next && !hasStronghold) {
        pushToast('info', 'Drop your Critter Keep first, then turn on Auto-Scan!');
        return false;
      }
      if (next && frontierList.length === 0) {
        pushToast('success', 'Continent fully explored!');
        return false;
      }
      pushToast(
        'info',
        next
          ? `Auto-Scan ON (${EXPLORE_MODE_META[exploreMode].label}): clearing Fog of War every 1.6s!`
          : 'Auto-Scan paused.',
      );
      return next;
    });
  }, [hasStronghold, frontierList.length, exploreMode, pushToast]);

  // Sync scanEnergyRef whenever the snapshot delivers updated energy for the active wallet
  useEffect(() => {
    if (!snapshot || !wallet) return;
    const lord = snapshot.lords[wallet.address] as ScaledLordProfile | undefined;
    if (!lord || typeof lord.scanEnergy !== 'number') return;
    const max = typeof lord.maxScanEnergy === 'number' ? lord.maxScanEnergy : 12;
    const updatedAt =
      typeof lord.scanEnergyUpdatedAt === 'number'
        ? lord.scanEnergyUpdatedAt
        : snapshot.serverTime ?? Date.now();
    if (!scanEnergyRef.current || updatedAt >= scanEnergyRef.current.updatedAt) {
      scanEnergyRef.current = { energy: lord.scanEnergy, max, updatedAt };
      if (lord.scanEnergy >= 1) {
        autoScanPausedEnergyRef.current = false;
      }
    }
  }, [snapshot, wallet]);

  // Dark Forest Auto-Explorer loop (1600ms cadence, auto-pauses when fully explored or recharging energy)
  const frontierListRef = useRef(frontierList);
  frontierListRef.current = frontierList;
  useEffect(() => {
    if (!autoExplore || !hasStronghold || !wallet) return;
    if (snapshot?.fogMode === false) {
      setAutoExplore(false);
      return;
    }
    const timer = window.setInterval(() => {
      if (scanningRef.current) return;
      const next = frontierListRef.current[0];
      if (!next) {
        setAutoExplore(false);
        pushToast('success', 'Continent fully explored — Auto-Scan complete!');
        return;
      }
      // Pause silently if scan energy is empty, auto-resuming once +1 energy regenerates
      const energyInfo = scanEnergyRef.current;
      if (energyInfo && energyInfo.energy < 1) {
        const regenMs = scanRegenMs(snapshotRef.current, wallet.address);
        const gained = Math.floor(Math.max(0, Date.now() - energyInfo.updatedAt) / regenMs);
        const effective = Math.min(energyInfo.max, energyInfo.energy + gained);
        if (effective < 1) {
          return;
        }
        scanEnergyRef.current = {
          energy: effective,
          max: energyInfo.max,
          updatedAt: energyInfo.updatedAt + gained * regenMs,
        };
        if (autoScanPausedEnergyRef.current) {
          autoScanPausedEnergyRef.current = false;
          pushToast('info', 'Scan energy ready — Auto-Scan resumed!');
        }
      }
      void handleExploreTile(next.q, next.r, true);
    }, 1600);
    return () => window.clearInterval(timer);
  }, [autoExplore, hasStronghold, wallet, snapshot?.fogMode, handleExploreTile, pushToast]);

  // Explored hex count (for automatic 'scan_mist' milestone detection)
  const exploredCount = useMemo(() => {
    if (!snapshot || !snapshot.fogMode) return 0;
    let count = 0;
    for (const t of snapshot.tiles) {
      if (t.visibility === 'visible' || t.visibility === 'explored') count += 1;
    }
    return count;
  }, [snapshot]);

  // Automatic live milestone detection (real play-by-doing!)
  useEffect(() => {
    if (!snapshot || !hasStronghold) return;
    // Auto-dismiss for returning veterans (3+ tiles and zero tutorial progress on load)
    if (
      !manualTutorialStartRef.current &&
      myTiles.length >= 3 &&
      tutorial.completedSteps.length === 0 &&
      !tutorial.dismissed
    ) {
      setTutorial((prev) => (prev.dismissed ? prev : { ...prev, dismissed: true }));
      return;
    }
    if (!tutorial.completedSteps.includes('drop_keep')) {
      completeTutorialStep('drop_keep');
    }
    if (myTiles.length >= 2 && !tutorial.completedSteps.includes('capture_hex')) {
      completeTutorialStep('capture_hex');
    }
    if (snapshot.fogMode && exploredCount >= 17 && !tutorial.completedSteps.includes('scan_mist')) {
      completeTutorialStep('scan_mist');
    }
  }, [
    snapshot,
    hasStronghold,
    myTiles.length,
    exploredCount,
    tutorial.completedSteps,
    tutorial.dismissed,
    completeTutorialStep,
  ]);

  useEffect(() => {
    if (autoExplore && hasStronghold) {
      completeTutorialStep('scan_mist');
    }
  }, [autoExplore, hasStronghold, completeTutorialStep]);

  useEffect(() => {
    if (exploreMode === 'core' && hasStronghold && tutorial.enabled && !tutorial.dismissed) {
      completeTutorialStep('hunt_rift');
    }
  }, [exploreMode, hasStronghold, tutorial.enabled, tutorial.dismissed, completeTutorialStep]);

  const handleStartTutorial = useCallback(() => {
    sound.play('click');
    manualTutorialStartRef.current = true;
    setShowFieldGuide(false);
    setTutorial((prev) => {
      const firstIncomplete = TUTORIAL_STEPS.find((s) => !prev.completedSteps.includes(s.id));
      if (!firstIncomplete) {
        return {
          ...prev,
          enabled: true,
          dismissed: false,
          minimized: false,
          completedSteps: hasStronghold ? ['drop_keep'] : [],
          activeStep: hasStronghold ? 'scan_mist' : 'drop_keep',
        };
      }
      return {
        ...prev,
        enabled: true,
        dismissed: false,
        minimized: false,
        activeStep: firstIncomplete.id,
      };
    });
  }, [hasStronghold]);

  const handleDismissTutorial = useCallback(() => {
    sound.play('click');
    setTutorial((prev) => ({ ...prev, dismissed: true }));
  }, []);

  const handleFinishTutorial = useCallback(() => {
    completeTutorialStep('hunt_rift');
    sound.play('claim');
    setTutorial((prev) => ({
      ...prev,
      dismissed: true,
      completedSteps: prev.completedSteps.includes('hunt_rift')
        ? prev.completedSteps
        : [...prev.completedSteps, 'hunt_rift'],
    }));
  }, [completeTutorialStep]);

  const handleTutorialAction = useCallback(
    async (step: TutorialStepId) => {
      sound.play('click');
      const snap = snapshotRef.current;
      const keep = myTiles.find((t) => t.isStronghold) ?? myTiles[0] ?? null;

      if (step === 'drop_keep') {
        await handleDropBestKeep();
        return;
      }

      if (step === 'scan_mist') {
        setAutoExplore(true);
        const firstFrontier = frontierListRef.current[0];
        if (firstFrontier) {
          const energyInfo = scanEnergyRef.current;
          let canScanNow = true;
          if (energyInfo && energyInfo.energy < 1) {
            const regenMs = scanRegenMs(snap, wallet?.address ?? null);
            const gained = Math.floor(Math.max(0, Date.now() - energyInfo.updatedAt) / regenMs);
            canScanNow = Math.min(energyInfo.max, energyInfo.energy + gained) >= 1;
          }
          if (canScanNow) {
            void handleExploreTile(firstFrontier.q, firstFrontier.r, false);
          }
        }
        return;
      }

      if (step === 'capture_hex') {
        if (!keep) return;
        setSelectedCoord({ q: keep.q, r: keep.r });
        setFocusRequest({ q: keep.q, r: keep.r, nonce: Date.now() });
        setRightCollapsed(false);
        setRequestedDrawerTab({ tab: 'march', nonce: drawerTabNonceRef.current++ });
        startTargeting(keep.q, keep.r);
        return;
      }

      if (step === 'recruit_build') {
        if (!keep) return;
        setSelectedCoord({ q: keep.q, r: keep.r });
        setFocusRequest({ q: keep.q, r: keep.r, nonce: Date.now() });
        setRightCollapsed(false);
        setRequestedDrawerTab({ tab: 'recruit', nonce: drawerTabNonceRef.current++ });
        return;
      }

      if (step === 'seal_trap') {
        if (!keep) return;
        setSelectedCoord({ q: keep.q, r: keep.r });
        setFocusRequest({ q: keep.q, r: keep.r, nonce: Date.now() });
        setRightCollapsed(false);
        setRequestedDrawerTab({ tab: 'zk', nonce: drawerTabNonceRef.current++ });
        return;
      }

      if (step === 'hunt_rift') {
        const visibleRift = snap
          ? snap.rifts.find((rf) => {
              if (rf.status === 'collapsed') return false;
              const tile = snap.tiles.find((t) => t.q === rf.q && t.r === rf.r);
              return !snap.fogMode || (tile && tile.visibility !== 'unexplored');
            }) ?? null
          : null;
        if (visibleRift) {
          setSelectedCoord({ q: visibleRift.q, r: visibleRift.r });
          setFocusRequest({ q: visibleRift.q, r: visibleRift.r, nonce: Date.now() });
          setRightCollapsed(false);
          pushToast('info', `Focused Rift Dungeon "${visibleRift.name}" at (${visibleRift.q},${visibleRift.r})!`);
        } else {
          setExploreMode('core');
          setAutoExplore(true);
          pushToast('info', 'Pushing Auto-Scan toward the Abyssal Core & hidden Rifts!');
        }
        completeTutorialStep('hunt_rift');
      }
    },
    [myTiles, handleDropBestKeep, handleExploreTile, pushToast, completeTutorialStep, isPhone],
  );

  const tutorialAllComplete = useMemo(
    () => TUTORIAL_STEPS.every((s) => tutorial.completedSteps.includes(s.id)),
    [tutorial.completedSteps],
  );
  // Catching up: what needs attention now, and what happened since the last visit.
  const agenda = useMemo(
    () =>
      snapshot && wallet
        ? buildAgenda(snapshot, wallet.address, nowMs, previewHoldings(snapshot, wallet.address, nowMs).fullAt)
        : [],
    [snapshot, wallet, nowMs],
  );
  const seenKey = wallet ? `hex_dagger_seen_${activeRealmId}_${wallet.address}` : null;
  const newestInboxId = snapshot?.realmId === activeRealmId ? (snapshot.inbox?.[0]?.id ?? 0) : 0;
  const todayOpen = !leftCollapsed && leftTab === 'today';
  const [lastSeenId, setLastSeenId] = useState(0);
  const greetedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!seenKey || newestInboxId === 0 || greetedRef.current === seenKey) return;
    greetedRef.current = seenKey;
    const seen = readSeen(seenKey);
    setLastSeenId(seen);
    const happenedWhileAway = (snapshot?.inbox?.[0]?.timestamp ?? 0) < PAGE_LOADED_AT;
    if (happenedWhileAway && newestInboxId > seen) {
      setLeftTab('today');
      setLeftCollapsed(false);
    }
  }, [seenKey, newestInboxId]);

  useEffect(() => {
    if (!hasStronghold || snapshot?.realmId !== activeRealmId) return;
    try {
      localStorage.setItem(HOME_SHARD_KEY, String(activeRealmId));
    } catch {
      // without storage the next visit simply starts on the suggested shard
    }
  }, [hasStronghold, snapshot?.realmId, activeRealmId]);

  // Remember what was shown, but keep it marked as new until the panel closes.
  useEffect(() => {
    if (!seenKey || !todayOpen || newestInboxId === 0) return;
    try {
      localStorage.setItem(seenKey, String(newestInboxId));
    } catch {
      // storage is full or blocked; entries simply stay marked as new
    }
  }, [seenKey, todayOpen, newestInboxId]);
  useEffect(() => {
    if (seenKey && !todayOpen && greetedRef.current === seenKey) setLastSeenId(readSeen(seenKey));
  }, [seenKey, todayOpen]);

  // News for a tab in the background: a count in the title, and notifications if the player wants them.
  const unseenCount = (snapshot?.inbox ?? []).filter((e) => e.id > lastSeenId).length;
  const underSiege = agenda.some((a) => a.tone === 'danger');
  useEffect(() => {
    document.title = underSiege ? `Under attack! · ${PAGE_TITLE}` : unseenCount > 0 ? `(${unseenCount}) ${PAGE_TITLE}` : PAGE_TITLE;
  }, [underSiege, unseenCount]);

  const alertedRef = useRef<{ key: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    if (!seenKey || snapshot?.realmId !== activeRealmId) return;
    const news = [
      ...agenda.filter((a) => a.tone !== 'wait' && !a.id.startsWith('seal:')).map((a) => ({ id: `${a.id}:${a.tone}`, text: a.title })),
      ...(snapshot.inbox ?? []).map((e) => ({ id: `event:${e.id}`, text: e.summary })),
    ];
    const known = alertedRef.current;
    if (known?.key === seenKey && document.hidden && alertState() === 'on') {
      for (const n of news.filter((x) => !known.ids.has(x.id)).slice(0, 3)) notify(n.text, n.id);
    }
    alertedRef.current = { key: seenKey, ids: new Set(news.map((n) => n.id)) };
  }, [agenda, seenKey, snapshot, activeRealmId]);

  const showTutorialCoach = Boolean(hasStronghold && tutorial.enabled && !tutorial.dismissed);
  // With the left panel open on a laptop, the full card would sit on top of the map's middle.
  const coachCramped = onePanel && !isPhone && !leftCollapsed;
  const coachMinimized = tutorial.minimized || coachCramped;
  // Where Auto-Scan looks only matters while it runs, or while the guide points at it
  const showScanMode = Boolean(
    snapshot?.fogMode &&
      hasStronghold &&
      (autoExplore || (showTutorialCoach && !coachMinimized && tutorial.activeStep === 'hunt_rift')),
  );
  const showTutorialSpotlight = Boolean(showTutorialCoach && !coachMinimized && !tutorialAllComplete);

  // 5-stage progression hint guiding players from Keep drop all the way to Crown Victory
  const nextStepHint = useMemo(() => {
    if (!snapshot) return null;
    if (myTiles.length === 0) {
      return 'Drop your Critter Keep in the lit clearing.';
    }
    if (myTiles.length === 1) {
      return 'Scan a glowing mist edge or capture a nearby hex (+10% Gold Link).';
    }
    const myAddr = wallet?.address ?? null;
    const hasSealedTrap = myAddr
      ? myTiles.some((t) => {
          const w = getGarrisonWitness(myAddr, t.q, t.r);
          return Boolean(t.garrisonCommitment && w && w.trap > 0);
        })
      : false;
    if (myTiles.length === 2 && !hasSealedTrap) {
      return 'Open Secret Defense to hide your squad & arm a trap.';
    }
    const hasClaimedRift = Boolean(
      myAddr && snapshot.rifts.some((r) => r.status === 'claimed' && r.claimer === myAddr),
    );
    if (!hasClaimedRift) {
      return 'Follow Rift Seismic Echoes (Auto-Scan) to find & raid a Rift Dungeon!';
    }
    return `Delve claimed Rifts & upgrade Keep/Vault to race for the Crown : ${crownGoal(snapshot).text}.`;
  }, [snapshot, myTiles, wallet?.address]);

  const handleBattleReport = useCallback(
    (report: BattleReportPayload) => {
      setActiveBattleReport(report);
      recordBattleChronicle(report);
    },
    [recordBattleChronicle],
  );

  const extSnapshot = snapshot as (RealmSnapshot & {
    crownTargetEssence?: number;
    crownWinner?: CrownWinnerInfo | null;
    seasonNumber?: number;
  }) | null;
  const seasonNumber = extSnapshot?.seasonNumber ?? 1;
  const crownWinner = extSnapshot?.crownWinner ?? null;
  const winnerKey = crownWinner
    ? `${activeRealmId}:${seasonNumber}:${crownWinner.address}:${crownWinner.crownedAt}`
    : null;
  const showVictoryModal = Boolean(crownWinner && winnerKey && dismissedWinnerKey !== winnerKey);

  const topPodium = useMemo(() => {
    if (!snapshot) return [];
    const winnerAddr = crownWinner?.address ?? null;
    return Object.values(snapshot.lords)
      .sort((a, b) => {
        if (winnerAddr) {
          if (a.address === winnerAddr && b.address !== winnerAddr) return -1;
          if (b.address === winnerAddr && a.address !== winnerAddr) return 1;
        }
        return b.essence - a.essence || b.victories - a.victories || b.gold - a.gold;
      })
      .slice(0, 3);
  }, [snapshot, crownWinner?.address]);

  const handleResetSeason = async () => {
    sound.play('click');
    setBusy(true);
    try {
      const res = await realmApi.resetSeason({ realmId: activeRealmId });
      if (res.snapshot) setSnapshot(res.snapshot);
      else await refreshRealm();
      setActiveBattleReport(null);
      setTargetingFrom(null);
      setPickedTarget(null);
      setDismissedWinnerKey(null);
      inFlightRevealsRef.current.clear();
      sound.play('claim');
      const nextSeason =
        (res.snapshot as (RealmSnapshot & { seasonNumber?: number }) | undefined)?.seasonNumber ??
        seasonNumber + 1;
      pushToast('success', `Season ${nextSeason} started! Fresh drand seed & Rifts ready.`);
    } catch (err) {
      sound.play('error');
      pushToast('error', err instanceof Error ? err.message : 'Failed to start next season');
    } finally {
      setBusy(false);
    }
  };

  const handleEscapeKey = useCallback(() => {
    if (showFieldGuide) {
      setShowFieldGuide(false);
      return;
    }
    if (showVictoryModal && winnerKey) {
      setDismissedWinnerKey(winnerKey);
      return;
    }
    setTargetingFrom(null);
    setActiveBattleReport(null);
  }, [showFieldGuide, showVictoryModal, winnerKey]);

  const handleQuickRightClick = (targetQ: number, targetR: number) => {
    if (!snapshot || !wallet || !selectedCoord || busy) return;
    const origin = snapshot.tiles.find(
      (t) => t.q === selectedCoord.q && t.r === selectedCoord.r && t.owner === wallet.address,
    );
    if (!origin || origin.reserveUnits < 2) return;
    const dist = hexDistance(origin.q, origin.r, targetQ, targetR);
    if (dist < 1 || dist > maxMarchRange) return;
    const count = Math.min(origin.reserveUnits, Math.max(2, Math.floor(origin.reserveUnits * 0.75)));
    const squad: Squad = { vanguard: 0, ranger: 0, arcanist: 0, raider: 0 };
    const cycle: UnitKey[] = ['vanguard', 'raider', 'ranger', 'arcanist'];
    for (let i = 0; i < count; i++) squad[cycle[i % cycle.length]] += 1;
    void handleLaunchStealthMarch(origin.q, origin.r, targetQ, targetR, squad, origin.reserveUnits);
  };

  return (
    <div className="app-shell">
      {/* Full-Viewport Interactive Multi-Shard Pixel-Art Hex Continent */}
      <HexAtlasCanvas
        snapshot={snapshot}
        myAddress={wallet?.address ?? null}
        selectedCoord={selectedCoord}
        onSelectTile={handleSelectTile}
        targetingFrom={targetingFrom}
        pickedTarget={pickedTarget}
        targetingMaxRange={maxMarchRange}
        onPickTarget={(q, r) => {
          sound.play('click');
          setPickedTarget({ q, r });
          stopTargeting();
          if (isPhone) setFocusRequest({ q, r, nonce: Date.now(), zoom: 'keep' });
        }}
        onTargetOutOfRange={(dist, max) => pushToast('info', `Too far: ${dist} hexes away, and marches reach ${max}.`)}
        focusRequest={focusRequest}
        onBattleReport={handleBattleReport}
        leftCollapsed={leftCollapsed}
        rightCollapsed={rightCollapsed}
        onEscapeKey={handleEscapeKey}
        onQuickRightClick={handleQuickRightClick}
        autoExplore={autoExplore}
        onToggleAutoExplore={handleToggleAutoExplore}
        scanningCoord={scanningCoord}
        onExploreTile={(q, r) => void handleExploreTile(q, r)}
        hasStronghold={hasStronghold}
        onExportMapChart={handleExportMapChart}
        onImportMapChart={handleImportMapChart}
      />

      {/* Top Playful Game HUD */}
      <HeaderHUD
        snapshot={snapshot}
        wsConnected={wsConnected}
        hasConnectedOnce={hasConnectedOnce}
        wallet={wallet}
        sfxMuted={sfxMuted}
        onToggleMute={handleToggleMute}
        bgmEnabled={bgmEnabled}
        onToggleBgm={handleToggleBgm}
        onOpenGuide={() => {
          sound.play('click');
          setShowFieldGuide(true);
        }}
        onOpenToday={() => {
          sound.play('click');
          setLeftTab('today');
          setLeftCollapsed(false);
        }}
        onQuickPlay={handleQuickPlay}
        onConnectWallet={handleConnectWallet}
        walletNeedsSignIn={needsWalletSignIn(wallet)}
        onSwitchLord={(address) => void handleSwitchLord(address)}
        onImportSecret={handleImportSecret}
        onHarvestAll={() => void handleHarvestAll()}
        realms={realms}
        recommendedRealmId={recommendedRealmId}
        activeRealmId={activeRealmId}
        onSwitchRealm={handleSwitchRealm}
        onSpawnRealm={handleSpawnRealm}
        autoReveal={autoReveal}
        onToggleAutoReveal={handleToggleAutoReveal}
        onChainMode={onChainMode}
        onToggleOnChainMode={handleToggleOnChainMode}
        testnetXlmBalance={testnetXlmBalance}
        testnetGldBalance={testnetGldBalance}
        testnetNftBalance={testnetNftBalance}
        testnetOnChainDeeds={testnetOnChainDeeds}
        testnetBalanceLoading={testnetBalanceLoading}
        fundingTestnet={fundingTestnet}
        onFundTestnet={() => void handleFundTestnet()}
        onRefreshTestnetBalance={() => void refreshTestnetBalance()}
        selectedCoord={selectedCoord}
        onEquipRelic={handleEquipRelic}
        onFocusTile={handleFocusTile}
        nowMs={nowMs}
        busy={busy}
      />

      {/* Center Top Viewport Dock — Targeting banner, persistent Rift Seismic Echo trail, Warband Beacon & Exposed Jump Strip */}
      {(targetingFrom || riftEchoLog.length > 0 || activeBeacons.length > 0 || activeExposedHexes.length > 0) && (
        <div
          className={`center-top-dock ${leftCollapsed ? 'left-collapsed' : ''} ${rightCollapsed ? 'right-collapsed' : ''}`}
          style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}
        >
          {targetingFrom ? (
            <div className="targeting-banner">
              <Crosshair size={17} style={{ flexShrink: 0 }} />
              <span>
                Tap a target up to {maxMarchRange} hexes away.{' '}
                <span className="targeting-legend">Green: reinforce. Pink: Rift. Amber or red: conquer.</span>
              </span>
              <button
                className="btn-chunky btn-slate btn-sm"
                onClick={stopTargeting}
              >
                <X size={13} /> Cancel
              </button>
            </div>
          ) : riftEchoLog.length > 0 ? (() => {
            const latest = riftEchoLog[0];
            const prevEchoes = riftEchoLog.slice(1);
            return (
              <div
                key={latest.ts}
                className={`rift-echo-toast ${latest.hint.intensity === 'strong' ? 'is-strong' : ''}`}
                role="status"
                style={{ flexDirection: 'column', alignItems: 'center', gap: 3, borderRadius: prevEchoes.length > 0 ? 14 : 999, padding: prevEchoes.length > 0 ? '7px 14px' : undefined }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Radar size={16} className="spin-slow" color={latest.hint.intensity === 'strong' ? '#f472b6' : '#5eead4'} style={{ flexShrink: 0 }} />
                  <span>
                    {latest.hint.intensity === 'strong' ? 'Strong echo' : 'Seismic echo'} at ({latest.q},{latest.r}) — hidden Rift{' '}
                    <b>~{latest.hint.distance} hex{latest.hint.distance === 1 ? '' : 'es'} {latest.hint.direction}</b>
                  </span>
                  <button
                    type="button"
                    className="rift-echo-close"
                    aria-label="Dismiss Rift echo"
                    onClick={() => {
                      if (riftEchoTimerRef.current !== null) {
                        window.clearTimeout(riftEchoTimerRef.current);
                        riftEchoTimerRef.current = null;
                      }
                      setRiftEchoLog([]);
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>
                {prevEchoes.length > 0 && (
                  <div
                    className="mono"
                    style={{
                      fontSize: 11.5,
                      color: 'rgba(226, 232, 240, 0.85)',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <span style={{ color: '#94a3b8' }}>Prev:</span>
                    {prevEchoes.map((e, idx) => (
                      <span key={`${e.q},${e.r},${e.ts}-${idx}`}>
                        ({e.q},{e.r}) {e.hint.direction} ~{e.hint.distance}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })() : null}

          {(activeBeacons.length > 0 || activeExposedHexes.length > 0) && (
            <div
              role="region"
              aria-label="Active Tactical Beacons and Exposed Locations"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'center',
                gap: 5,
                pointerEvents: 'auto',
              }}
            >
              {activeBeacons.slice(0, 5).map((b) => {
                const secsLeft = Math.max(1, Math.ceil((b.expiresAt - nowMs) / 1000));
                const isRally = b.kind === 'rally';
                const isRift = b.kind === 'rift';
                const color = isRally ? '#fde68a' : isRift ? '#f5d0fe' : '#fecdd3';
                const border = isRally ? '#fbbf24' : isRift ? '#e879f9' : '#fb7185';
                const bg = isRally
                  ? 'rgba(120, 53, 15, 0.9)'
                  : isRift
                    ? 'rgba(112, 26, 117, 0.9)'
                    : 'rgba(136, 19, 55, 0.9)';
                const kindLabel = isRally ? 'RALLY' : isRift ? 'RIFT' : 'DANGER';
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      sound.play('click');
                      handleFocusTile(b.q, b.r);
                    }}
                    title={`${kindLabel} ping by ${b.authorCallsign}${b.note ? `: ${b.note}` : ''} — click to jump`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '4px 9px',
                      borderRadius: 999,
                      border: `1.5px solid ${border}`,
                      background: bg,
                      color,
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                      boxShadow: '0 2px 0 #0e0a20, 0 0 12px rgba(0,0,0,0.4)',
                    }}
                  >
                    {isRally ? (
                      <Flag size={11} color="#fbbf24" />
                    ) : isRift ? (
                      <Flame size={11} color="#e879f9" />
                    ) : (
                      <AlertTriangle size={11} color="#fb7185" />
                    )}
                    <span className="mono">
                      {kindLabel} ({b.q},{b.r}) · {formatDuration(secsLeft * 1000)}
                    </span>
                  </button>
                );
              })}

              {activeExposedHexes.slice(0, 5).map((e) => {
                const secsLeft = Math.max(1, Math.ceil((e.expiresAt - nowMs) / 1000));
                return (
                  <button
                    key={`exposed-${e.q},${e.r}`}
                    type="button"
                    onClick={() => {
                      sound.play('click');
                      handleFocusTile(e.q, e.r);
                    }}
                    title={`Exposed to the entire Realm by ${e.exposedByCallsign} — click to jump`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '4px 9px',
                      borderRadius: 999,
                      border: '1.5px solid #fb7185',
                      background: 'linear-gradient(135deg, rgba(159, 18, 57, 0.94) 0%, rgba(146, 64, 14, 0.92) 100%)',
                      color: '#fef3c7',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                      boxShadow: '0 2px 0 #0e0a20, 0 0 14px rgba(244, 63, 94, 0.4)',
                    }}
                  >
                    <Radio size={11} color="#fda4af" />
                    <span className="mono">
                      EXPOSED ({e.q},{e.r}) · {formatDuration(secsLeft * 1000)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Compact Floating Strip above bottom-left map bar: In-Flight March Pill + Explore Mode Cycle Pill */}
      {(myActiveMarches.length > 0 || showScanMode) && (
        <div
          className="status-strip"
          style={{
            position: 'fixed',
            bottom: 62,
            left: leftCollapsed ? 16 : 364,
            zIndex: 22,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            flexWrap: 'wrap',
            pointerEvents: 'none',
            transition: 'left 220ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          {showScanMode && (() => {
            const mMeta = EXPLORE_MODE_META[exploreMode];
            return (
              <button
                type="button"
                className={showTutorialSpotlight && tutorial.activeStep === 'hunt_rift' ? 'tutorial-spotlight-pulse' : undefined}
                onClick={handleCycleExploreMode}
                title={`${mMeta.desc} (Click to cycle Echo / Core / Spiral)`}
                style={{
                  pointerEvents: 'auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '4px 9px',
                  borderRadius: 999,
                  border: `1.5px solid ${mMeta.color}`,
                  background: 'rgba(20, 15, 43, 0.94)',
                  color: mMeta.color,
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  boxShadow: '0 2px 0 #0e0a20',
                }}
              >
                {exploreMode === 'echo' ? (
                  <Radar size={12} color={mMeta.color} />
                ) : exploreMode === 'core' ? (
                  <Compass size={12} color={mMeta.color} />
                ) : (
                  <Orbit size={12} color={mMeta.color} />
                )}
                <span>Scan: {mMeta.label}</span>
              </button>
            );
          })()}

          {myActiveMarches.length > 0 && (() => {
            const primary = myActiveMarches[0];
            const witness = wallet ? getMarchWitness(wallet.address, primary.id, primary.marchCommitment) : null;
            const targetQ = primary.revealedTargetQ ?? witness?.targetQ;
            const targetR = primary.revealedTargetR ?? witness?.targetR;
            const hasTarget = typeof targetQ === 'number' && typeof targetR === 'number';
            const secsToImpact = Math.max(0, Math.ceil((primary.etaAt - nowMs) / 1000));
            const revealReady = primary.status === 'marching' && secsToImpact === 0;
            const defSecs = primary.revealDeadlineAt
              ? Math.max(0, Math.ceil((primary.revealDeadlineAt - nowMs) / 1000))
              : 0;
            const forceReady = primary.status === 'awaiting_defender_reveal' && defSecs === 0;
            const countPrefix =
              myActiveMarches.length === 1 ? '1 March' : `${myActiveMarches.length} Marches`;
            const targetText = hasTarget ? ` → (${targetQ},${targetR})` : '';
            const statusText = revealReady
              ? 'Reveal Ready!'
              : primary.status === 'awaiting_defender_reveal'
                ? forceReady
                  ? 'Resolve Ready!'
                  : `Defender has ${formatDuration(defSecs * 1000)}`
                : formatDuration(secsToImpact * 1000);
            return (
              <div
                style={{
                  pointerEvents: 'auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 6px 4px 10px',
                  borderRadius: 999,
                  border: `1.5px solid ${revealReady || forceReady ? '#fbbf24' : '#fdba74'}`,
                  background: revealReady || forceReady
                    ? 'rgba(120, 53, 15, 0.94)'
                    : 'rgba(20, 15, 43, 0.94)',
                  color: '#fef3c7',
                  fontSize: 11.5,
                  fontWeight: 700,
                  boxShadow: '0 2px 0 #0e0a20',
                }}
              >
                <Swords size={12} color={revealReady || forceReady ? '#fde047' : '#fdba74'} />
                <span className="mono">
                  {countPrefix}
                  {targetText} · {statusText}
                </span>
                {revealReady ? (
                  <button
                    type="button"
                    disabled={busy}
                    className="btn-chunky btn-gold btn-sm"
                    style={{ padding: '2px 7px', fontSize: 11.5, borderRadius: 999 }}
                    onClick={() => void handleRevealMarch(primary)}
                  >
                    Reveal
                  </button>
                ) : forceReady ? (
                  <button
                    type="button"
                    disabled={busy}
                    className="btn-chunky btn-pink btn-sm"
                    style={{ padding: '2px 7px', fontSize: 11.5, borderRadius: 999 }}
                    onClick={() => void handleResolveBattle(primary, false)}
                  >
                    Resolve
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-chunky btn-slate btn-sm"
                    style={{ padding: '2px 7px', fontSize: 11.5, borderRadius: 999 }}
                    onClick={() => {
                      sound.play('click');
                      handleFocusTile(hasTarget ? targetQ : primary.fromQ, hasTarget ? targetR : primary.fromR);
                    }}
                  >
                    Jump
                  </button>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {/* Zero-Confusion 1-Click Bottom-Center Onboarding Card */}
      {snapshot && !hasStronghold && !targetingFrom && !showVictoryModal && (
        <OnboardingOverlay
          snapshot={snapshot}
          busy={busy}
          proving={isClaimingKeep}
          leftCollapsed={leftCollapsed}
          rightCollapsed={rightCollapsed}
          onDropKeep={() => void handleDropBestKeep()}
          signInAs={needsWalletSignIn(wallet) ? wallet!.callsign : null}
          onSignIn={() => void handleConnectWallet()}
        />
      )}

      {/* Interactive 6-Step Play-By-Doing Tutorial Coach */}
      {showTutorialCoach && !showVictoryModal && !(isPhone && (!leftCollapsed || !rightCollapsed || targetingFrom || activeBattleReport)) && (
        <TutorialCoach
          activeStep={tutorial.activeStep}
          completedSteps={tutorial.completedSteps}
          minimized={coachMinimized}
          leftCollapsed={leftCollapsed}
          hasTopBanner={Boolean(targetingFrom)}
          allComplete={tutorialAllComplete}
          onSelectStep={(step) => {
            sound.play('click');
            setTutorial((prev) => ({ ...prev, activeStep: step }));
          }}
          onRunStepAction={(step) => void handleTutorialAction(step)}
          onToggleMinimize={() => {
            sound.play('click');
            if (coachCramped) setLeftCollapsed(true);
            setTutorial((prev) => ({ ...prev, minimized: coachCramped ? false : !prev.minimized }));
          }}
          onSkip={handleDismissTutorial}
          onFinish={handleFinishTutorial}
          onOpenFieldGuide={() => {
            sound.play('click');
            setShowFieldGuide(true);
          }}
        />
      )}

      {/* Left Compact 52px Icon Rail / Expandable Tabs */}
      <LeftSidebarTabs
        snapshot={snapshot}
        myAddress={wallet?.address ?? null}
        selectedCoord={selectedCoord}
        nowMs={nowMs}
        busy={busy}
        onFocusTile={handleFocusTile}
        onFocusLord={handleFocusLord}
        onSpawnRift={handleSpawnRift}
        onCreateWarband={handleCreateWarband}
        onJoinWarband={handleJoinWarband}
        onSignTreaty={handleSignTreaty}
        onAcceptTreaty={handleAcceptTreaty}
        onDeclineTreaty={handleDeclineTreaty}
        onPostBounty={handlePostBounty}
        onClaimBounty={handleClaimBounty}
        onCancelBounty={handleCancelBounty}
        onAnchorProofOnChain={handleAnchorProofOnChain}
        onAnchorDrandPulse={
          onChainMode && Number(testnetXlmBalance ?? 0) > 0 ? () => void handleAnchorDrandPulse() : undefined
        }
        anchoringDrand={anchoringDrand}
        anchoringProofId={anchoringProofId}
        battleChronicle={battleChronicle}
        onOpenBattleReport={(report) => {
          sound.play('click');
          setActiveBattleReport(report);
        }}
        onStartArenaDemo={handleStartArenaDemo}
        startingArenaDemo={startingArenaDemo}
        arenaAgents={arenaAgentsByRealm[activeRealmId] ?? []}
        collapsed={leftCollapsed}
        onCollapsedChange={setLeftCollapsed}
        tab={leftTab}
        onTabChange={setLeftTab}
        agenda={agenda}
        lastSeenId={lastSeenId}
      />

      {/* Right Contextual Action Drawer */}
      <TileDrawer
        snapshot={snapshot}
        myAddress={wallet?.address ?? null}
        selectedTile={selectedTile}
        nowMs={nowMs}
        busy={busy}
        targetingFrom={targetingFrom}
        pickedTarget={pickedTarget}
        onStartTargeting={(fromQ, fromR) => {
          sound.play('click');
          startTargeting(fromQ, fromR);
        }}
        onCancelTargeting={stopTargeting}
        onSelectTile={handleFocusTile}
        onQuickTargetTile={handleQuickTargetTile}
        onClaimStronghold={handleClaimStronghold}
        onUpgradeStructure={handleUpgradeStructure}
        onRecruit={handleRecruit}
        onHarvest={onChainMode ? handleHarvest : undefined}
        onCommitGarrison={handleCommitGarrison}
        onLaunchStealthMarch={handleLaunchStealthMarch}
        onRequestScout={handleRequestScout}
        onRespondScout={handleRespondScout}
        onRevealMarch={handleRevealMarch}
        onResolveBattle={handleResolveBattle}
        onClaimRiftCollapse={handleClaimRiftCollapse}
        onDelveRift={handleDelveRift}
        onEquipRelic={handleEquipRelic}
        onExploreTile={(q, r) => void handleExploreTile(q, r)}
        onPlaceBeacon={handlePlaceBeacon}
        onBroadcastLocation={handleBroadcastLocation}
        onDropKeepNearby={() => void handleDropBestKeep()}
        isFrontierSelected={Boolean(
          selectedCoord && frontierKeySet.has(coordKey(selectedCoord.q, selectedCoord.r)),
        )}
        scanningCoord={scanningCoord}
        nextStepHint={showTutorialCoach && !coachMinimized ? null : nextStepHint}
        activeTutorialStep={showTutorialSpotlight ? tutorial.activeStep : null}
        requestedTab={requestedDrawerTab}
        collapsed={rightCollapsed}
        onCollapsedChange={setRightCollapsed}
      />

      {/* Dismissible Tactical Battle Report Card */}
      {activeBattleReport && (
        <BattleReportCard
          report={activeBattleReport}
          myAddress={wallet?.address ?? null}
          myCallsign={(wallet && snapshot?.lords[wallet.address]?.callsign) || wallet?.callsign || null}
          leftCollapsed={leftCollapsed}
          rightCollapsed={rightCollapsed}
          onClose={() => setActiveBattleReport(null)}
          onFocusTile={handleFocusTile}
        />
      )}

      {/* Live ZK Proving Banner & Toast Notifications */}
      <ZkProvingToast
        provingLabel={provingLabel}
        toasts={toasts}
        leftCollapsed={leftCollapsed}
        hasBattleReport={Boolean(activeBattleReport)}
        onDismiss={dismissToast}
      />

      {/* Joyful Dismissible Shard Crowned! Victory Podium Modal */}
      {showVictoryModal && crownWinner && winnerKey && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Shard Crowned Victory"
          onClick={() => setDismissedWinnerKey(winnerKey)}
        >
          <div className="game-panel modal-card victory-modal" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="btn-chunky btn-slate btn-sm victory-close-btn"
              style={{ padding: '5px 7px' }}
              onClick={() => setDismissedWinnerKey(winnerKey)}
              aria-label="Close victory modal"
            >
              <X size={15} />
            </button>

            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 6 }}>
              <img
                src={RELIC_ICONS.crown_of_shards}
                alt="Shard Crown"
                className="pixel-art float-bob victory-crown-sprite"
              />
              <span className="badge" style={{ background: '#854d0e', color: '#fef08a', fontSize: 11.5 }}>
                <Trophy size={11} /> Season {seasonNumber} Complete
              </span>
              <h2 className="font-display victory-title">Shard Crowned!</h2>
              <div
                className="font-display"
                style={{
                  fontSize: 20,
                  fontWeight: 700,
                  color: snapshot?.lords[crownWinner.address]?.color || '#5eead4',
                }}
              >
                {crownWinner.callsign}
              </div>
              {(() => {
                const winnerWarbandName =
                  crownWinner.warbandName ??
                  (() => {
                    const wbId = snapshot?.lords[crownWinner.address]?.warbandId;
                    if (!wbId) return null;
                    return snapshot?.warbands.find((wb) => wb.id === wbId)?.name ?? null;
                  })();
                return winnerWarbandName ? (
                  <div
                    className="badge"
                    style={{
                      background: 'rgba(13, 148, 136, 0.25)',
                      color: '#5eead4',
                      borderColor: '#2dd4bf',
                      fontSize: 12,
                    }}
                  >
                    Crowned with {winnerWarbandName}
                  </div>
                ) : null;
              })()}
              {crownWinner.reason && (
                <div style={{ fontSize: 12, color: '#cbd5e1' }}>{crownWinner.reason}</div>
              )}
            </div>

            <div className="victory-stats-grid">
              <div className="victory-stat-box">
                <div className="mono victory-stat-val" style={{ color: '#f9a8d4' }}>
                  {Math.floor(crownWinner.essence)}
                </div>
                <div className="victory-stat-label">Essence</div>
              </div>
              <div className="victory-stat-box">
                <div className="mono victory-stat-val" style={{ color: '#5eead4' }}>
                  {crownWinner.tiles}
                </div>
                <div className="victory-stat-label">Deeds</div>
              </div>
              <div className="victory-stat-box">
                <div className="mono victory-stat-val" style={{ color: '#d8b4fe' }}>
                  {crownWinner.relics}
                </div>
                <div className="victory-stat-label">Relics</div>
              </div>
              <div className="victory-stat-box">
                <div className="mono victory-stat-val" style={{ color: '#fde047' }}>
                  {crownWinner.victories}
                </div>
                <div className="victory-stat-label">Victories</div>
              </div>
            </div>

            {topPodium.length > 0 && (
              <div className="game-card" style={{ padding: 9 }}>
                <div className="font-display" style={{ fontSize: 12, fontWeight: 700, color: '#fde047', marginBottom: 6 }}>
                  Top 3 Podium
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {topPodium.map((lord, idx) => {
                    const deeds = snapshot?.tiles.filter((t) => t.owner === lord.address).length ?? 0;
                    const rankColor = idx === 0 ? '#fde047' : idx === 1 ? '#e2e8f0' : '#fdba74';
                    const isCrownWinner = lord.address === crownWinner.address;
                    return (
                      <div key={lord.address} className={`victory-podium-row rank-${idx + 1}`}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                          <span
                            className="victory-rank-pill mono"
                            style={{
                              background: rankColor,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 2,
                            }}
                          >
                            {isCrownWinner && (
                              <Crown size={11} color="#78350f" fill="#78350f" aria-label="Crown Winner" />
                            )}
                            #{idx + 1}
                          </span>
                          <span
                            style={{
                              width: 9,
                              height: 9,
                              borderRadius: 99,
                              background: lord.color,
                              flexShrink: 0,
                            }}
                          />
                          <span
                            className="font-display"
                            style={{
                              fontSize: 13,
                              fontWeight: 700,
                              color: '#fff9f0',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {lord.callsign}
                          </span>
                        </span>
                        <span className="mono" style={{ fontSize: 12, color: '#f9a8d4', flexShrink: 0 }}>
                          {Math.floor(lord.essence)} Ess · {deeds}T
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
              <button
                type="button"
                className="btn-chunky btn-gold"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() => void handleResetSeason()}
              >
                <RotateCcw size={15} /> Start Season {seasonNumber + 1}
              </button>
              <button
                type="button"
                className="btn-chunky btn-slate"
                onClick={() => setDismissedWinnerKey(winnerKey)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Rules & RPS Cheat-Sheet Field Guide Modal */}
      {showFieldGuide && (
        <FieldGuideModal
          snapshot={snapshot}
          onClose={() => setShowFieldGuide(false)}
          onStartTutorial={handleStartTutorial}
        />
      )}
    </div>
  );
}

export default App;
