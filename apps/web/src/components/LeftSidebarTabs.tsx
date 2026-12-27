import React, { useEffect, useMemo, useState } from 'react';
import {
  RELIC_CATALOG,
  type Bounty,
  type RealmSnapshot,
  type TileState,
} from '@hex-and-dagger/game-core';
import {
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Crosshair,
  Crown,
  ExternalLink,
  Flame,
  Globe,
  Handshake,
  Loader2,
  Radio,
  ScrollText,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Swords,
  Target,
  Trophy,
  X,
  Sun,
} from 'lucide-react';
import { crownGoal, until, type AgendaItem } from '../lib/season';
import { TodayPanel } from './TodayPanel';
import { shortAddress } from '../lib/wallet';
import { verifyProofLiveBrowser } from '../lib/zkClient';
import {
  fetchGrandLadder,
  fetchShardLords,
  realmApi,
  type ArenaDemoAgentInfo,
  type BattleReportPayload,
  type ChronicleEntry,
  type CrownWinnerInfo,
  type GrandLadderEntry,
  type OnChainTxReceipt,
  type ScaledRealmSnapshot,
  type ShardLordEntry,
} from '../lib/api';
import {
  BADGE_OATHBREAKER,
  BADGE_WARBAND,
  FX_ZK_SHIELD,
  getRiftSprite,
  LOOT_CHEST_SPRITE,
  RELIC_ICONS,
  TRAP_ICONS,
} from '../lib/sprites';

function resolveChronicleTrapIcon(trapTriggered?: string | null): string | null {
  if (!trapTriggered) return null;
  const lower = trapTriggered.toLowerCase();
  if (lower.includes('spike') || lower.includes('spiky') || lower.includes('pit')) {
    return TRAP_ICONS[1] ?? null;
  }
  if (lower.includes('snare') || lower.includes('fizzle') || lower.includes('arcane')) {
    return TRAP_ICONS[2] ?? null;
  }
  if (lower.includes('decoy') || lower.includes('banner')) {
    return TRAP_ICONS[3] ?? null;
  }
  return TRAP_ICONS[1] ?? null;
}

const RIFT_STATUS: Record<string, string> = { telegraph: 'opens in', open: 'open for', claimed: 'pays out in', collapsed: 'collapsed' };

export type LeftTab = 'today' | 'feed' | 'pacts' | 'crypto' | 'agent';
type ProofCircuit = 'garrison_commit' | 'scout_response' | 'stealth_march';
type ProofVerifyState = {
  status: 'verifying' | 'valid' | 'invalid' | 'error';
  ms?: number;
  error?: string;
};
type RpcVerifyState = {
  status: 'verifying' | 'valid' | 'invalid' | 'error';
  ledger?: number;
  cpu?: string | number;
  fee?: string | number;
  ms?: number;
  error?: string;
};
type ExtendedRealmSnapshot = ScaledRealmSnapshot & {
  crownTargetEssence?: number;
  crownWinner?: CrownWinnerInfo | null;
  seasonNumber?: number;
  deployedContracts?: DeployedContractsInfo | null;
  futurenetContracts?: DeployedContractsInfo | null;
  recentOnChainTxs?: OnChainTxReceipt[];
};

function formatCpuInstructions(raw?: string | number): string {
  if (raw === undefined || raw === null || raw === '') return '—';
  const n = Number(raw);
  if (!Number.isFinite(n)) return String(raw);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(Math.round(n));
}

interface DeployedContractsInfo {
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

const TESTNET_CONTRACT_META: Array<{
  key: keyof DeployedContractsInfo['contracts'];
  label: string;
  standard: string;
  color: string;
}> = [
  { key: 'realm_gold', label: 'realm_gold', standard: 'SEP-41', color: '#fde047' },
  { key: 'realm_assets', label: 'realm_assets', standard: 'SEP-50', color: '#5eead4' },
  { key: 'rift_oracle', label: 'rift_oracle', standard: 'CAP-59', color: '#7dd3fc' },
  { key: 'zk_veil', label: 'zk_veil', standard: 'CAP-74/75', color: '#d8b4fe' },
  { key: 'realm_core', label: 'realm_core', standard: 'Core', color: '#f9a8d4' },
];

function shortContractId(id: string): string {
  if (!id || id.length <= 13) return id;
  return `${id.slice(0, 6)}…${id.slice(-5)}`;
}

interface LeftSidebarTabsProps {
  snapshot: RealmSnapshot | null;
  myAddress: string | null;
  selectedCoord: { q: number; r: number } | null;
  nowMs: number;
  busy: boolean;
  onFocusTile: (q: number, r: number) => void;
  onFocusLord?: (address: string) => void;
  onSpawnRift: () => Promise<void>;
  onCreateWarband: (name: string) => Promise<void>;
  onJoinWarband: (warbandId: string) => Promise<void>;
  onSignTreaty: (partnerAddress: string, bondEach: number) => Promise<void>;
  onAcceptTreaty: (treatyId: string) => Promise<void>;
  onDeclineTreaty: (treatyId: string) => Promise<void>;
  onPostBounty: (
    kind: Bounty['kind'],
    targetQ: number,
    targetR: number,
    rewardGold: number,
  ) => Promise<void>;
  onClaimBounty: (bountyId: string) => Promise<void>;
  onCancelBounty?: (bountyId: string) => Promise<void>;
  onAnchorProofOnChain?: (
    proofId: string,
    circuit: ProofCircuit,
    publicSignals: string[],
    proof: Record<string, unknown>,
  ) => Promise<void>;
  anchoringProofId?: string | null;
  battleChronicle?: ChronicleEntry[];
  onOpenBattleReport?: (report: BattleReportPayload) => void;
  onStartArenaDemo?: () => Promise<void>;
  startingArenaDemo?: boolean;
  arenaAgents?: ArenaDemoAgentInfo[];
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  tab: LeftTab;
  onTabChange: (tab: LeftTab) => void;
  agenda: AgendaItem[];
  lastSeenId: number;
}

export const LeftSidebarTabs: React.FC<LeftSidebarTabsProps> = ({
  snapshot,
  myAddress,
  selectedCoord,
  nowMs,
  busy,
  onFocusTile,
  onFocusLord,
  onSpawnRift,
  onCreateWarband,
  onJoinWarband,
  onSignTreaty,
  onAcceptTreaty,
  onDeclineTreaty,
  onPostBounty,
  onClaimBounty,
  onCancelBounty,
  onAnchorProofOnChain,
  anchoringProofId,
  battleChronicle = [],
  onOpenBattleReport,
  onStartArenaDemo,
  startingArenaDemo = false,
  arenaAgents = [],
  collapsed: controlledCollapsed,
  onCollapsedChange,
  tab,
  onTabChange: setTab,
  agenda,
  lastSeenId,
}) => {
  const [internalCollapsed, setInternalCollapsed] = useState(true);
  const collapsed = controlledCollapsed ?? internalCollapsed;
  const setCollapsed = (next: boolean) => {
    setInternalCollapsed(next);
    onCollapsedChange?.(next);
  };

  // Pacts form state
  const [warbandName, setWarbandName] = useState('');
  const [treatyPartner, setTreatyPartner] = useState('');
  const [treatyPartnerLabel, setTreatyPartnerLabel] = useState('');
  const [partnerSearch, setPartnerSearch] = useState('');
  const [partnerDropdownOpen, setPartnerDropdownOpen] = useState(false);
  const [remotePartnerLords, setRemotePartnerLords] = useState<ShardLordEntry[] | null>(null);
  const [partnerLoading, setPartnerLoading] = useState(false);
  const [treatyBond, setTreatyBond] = useState(50);
  const [bountyKind, setBountyKind] = useState<Bounty['kind']>('break_rift');
  const [bountyReward, setBountyReward] = useState(60);

  // Rankings / Galaxy Ladder state
  const [ladderMode, setLadderMode] = useState<'shard' | 'galaxy'>('shard');
  const [ladderEntries, setLadderEntries] = useState<GrandLadderEntry[]>([]);
  const [ladderTotal, setLadderTotal] = useState(0);
  const [ladderOffset, setLadderOffset] = useState(0);
  const [ladderSearch, setLadderSearch] = useState('');
  const [ladderLoading, setLadderLoading] = useState(false);
  const [ladderError, setLadderError] = useState<string | null>(null);
  const LADDER_PAGE_SIZE = 10;

  // Copy feedback for Agent SDK snippets
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Live in-browser BN254 Groth16 proof verification state
  const [verifyStates, setVerifyStates] = useState<Record<string, ProofVerifyState>>({});
  // Live Soroban Testnet RPC simulateTransaction verification state
  const [rpcVerifyStates, setRpcVerifyStates] = useState<Record<string, RpcVerifyState>>({});
  // Live deployed contracts network switcher (Testnet / Futurenet)
  const [contractNet, setContractNet] = useState<'testnet' | 'futurenet'>('testnet');

  // Fetch cross-shard Galaxy Ladder when toggled on or search/page changes
  useEffect(() => {
    if (tab !== 'feed' || ladderMode !== 'galaxy' || collapsed) return;
    let cancelled = false;
    setLadderLoading(true);
    setLadderError(null);
    const timer = window.setTimeout(() => {
      void fetchGrandLadder(LADDER_PAGE_SIZE, ladderOffset, ladderSearch)
        .then((res) => {
          if (cancelled) return;
          setLadderEntries(res.entries);
          setLadderTotal(res.total);
        })
        .catch((err) => {
          if (cancelled) return;
          setLadderError(err instanceof Error ? err.message : 'Galaxy Ladder unavailable');
          setLadderEntries([]);
          setLadderTotal(0);
        })
        .finally(() => {
          if (!cancelled) setLadderLoading(false);
        });
    }, ladderSearch ? 220 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab, ladderMode, collapsed, ladderOffset, ladderSearch]);

  // Search paginated shard lords for the Treaties partner combobox (top 15 matches max)
  useEffect(() => {
    if (tab !== 'pacts' || !partnerDropdownOpen || collapsed) return;
    const realmId = snapshot?.realmId ?? 1;
    let cancelled = false;
    setPartnerLoading(true);
    const timer = window.setTimeout(() => {
      void fetchShardLords(realmId, partnerSearch, 15, 0)
        .then((res) => {
          if (cancelled) return;
          setRemotePartnerLords(res.lords.filter((l) => l.address !== myAddress).slice(0, 15));
        })
        .catch(() => {
          if (cancelled) return;
          setRemotePartnerLords(null);
        })
        .finally(() => {
          if (!cancelled) setPartnerLoading(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab, partnerDropdownOpen, collapsed, partnerSearch, snapshot?.realmId, myAddress]);

  const handleVerifyProof = async (
    id: string,
    circuit: ProofCircuit,
    publicSignals: string[],
    proof: Record<string, unknown>,
  ) => {
    setVerifyStates((prev) => ({ ...prev, [id]: { status: 'verifying' } }));
    try {
      const res = await verifyProofLiveBrowser(circuit, publicSignals, proof);
      setVerifyStates((prev) => ({
        ...prev,
        [id]: res.valid
          ? { status: 'valid', ms: res.verifyMs }
          : { status: 'invalid', ms: res.verifyMs },
      }));
    } catch (err) {
      setVerifyStates((prev) => ({
        ...prev,
        [id]: {
          status: 'error',
          error: err instanceof Error ? err.message : 'Verify failed',
        },
      }));
    }
  };

  const handleVerifyOnTestnet = async (proofId: string) => {
    setRpcVerifyStates((prev) => ({ ...prev, [proofId]: { status: 'verifying' } }));
    try {
      const res = await realmApi.verifyOnTestnet({ proofId, realmId: snapshot?.realmId });
      const verified = Boolean(res.verifiedOnSoroban);
      setRpcVerifyStates((prev) => ({
        ...prev,
        [proofId]: {
          status: verified ? 'valid' : 'invalid',
          ledger: res.latestLedger,
          cpu: res.cpuInstructions,
          fee: res.minResourceFee,
          ms: res.latencyMs,
        },
      }));
    } catch (err) {
      setRpcVerifyStates((prev) => ({
        ...prev,
        [proofId]: {
          status: 'error',
          error: err instanceof Error ? err.message : 'Soroban RPC unreachable',
        },
      }));
    }
  };

  const activeRifts = useMemo(
    () => (snapshot ? snapshot.rifts.filter((r) => r.status !== 'collapsed') : []),
    [snapshot],
  );

  // Pre-index owned tile counts and primary Keep per lord once per snapshot (O(T) instead of O(L×T)!)
  const { ownedCountByLord, primaryKeepByLord } = useMemo(() => {
    const counts = new Map<string, number>();
    const keeps = new Map<string, TileState>();
    if (snapshot) {
      for (const tile of snapshot.tiles) {
        if (!tile.owner) continue;
        counts.set(tile.owner, (counts.get(tile.owner) ?? 0) + 1);
        const existing = keeps.get(tile.owner);
        if (!existing || (tile.isStronghold && !existing.isStronghold)) {
          keeps.set(tile.owner, tile);
        }
      }
    }
    return { ownedCountByLord: counts, primaryKeepByLord: keeps };
  }, [snapshot]);

  const sortedLords = useMemo(() => {
    if (!snapshot) return [];
    const extSnap = snapshot as ExtendedRealmSnapshot;
    const winnerAddr = extSnap.crownWinner?.address ?? null;
    return Object.values(snapshot.lords).sort((a, b) => {
      if (winnerAddr) {
        if (a.address === winnerAddr && b.address !== winnerAddr) return -1;
        if (b.address === winnerAddr && a.address !== winnerAddr) return 1;
      }
      return b.essence - a.essence || b.victories - a.victories || b.gold - a.gold;
    });
  }, [snapshot]);

  const totalLordCount = useMemo(() => {
    const ext = snapshot as ExtendedRealmSnapshot | null;
    return Math.max(sortedLords.length, ext?.totalLordCount ?? sortedLords.length);
  }, [snapshot, sortedLords.length]);

  const otherLords = useMemo(
    () => sortedLords.filter((l) => l.address !== myAddress),
    [sortedLords, myAddress],
  );

  // Instant local fallback filter (capped at 15 results) merged smoothly with remote /api/lords search
  const filteredPartnerOptions = useMemo(() => {
    if (remotePartnerLords && remotePartnerLords.length > 0) {
      return remotePartnerLords;
    }
    const q = partnerSearch.trim().toLowerCase();
    const matches = q
      ? otherLords.filter(
          (l) =>
            l.callsign.toLowerCase().includes(q) ||
            l.address.toLowerCase().includes(q),
        )
      : otherLords;
    return matches.slice(0, 15).map((l) => ({
      address: l.address,
      callsign: l.callsign,
      color: l.color,
      isAgent: l.isAgent,
      essence: l.essence,
      victories: l.victories,
    }));
  }, [remotePartnerLords, otherLords, partnerSearch]);

  const myDeeds = useMemo(
    () => (snapshot && myAddress ? snapshot.tiles.filter((t) => t.owner === myAddress) : []),
    [snapshot, myAddress],
  );

  const myRelics = useMemo(
    () => (snapshot && myAddress ? snapshot.relics.filter((r) => r.owner === myAddress) : []),
    [snapshot, myAddress],
  );

  const copySnippet = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1600);
  };

  const pendingTreatyCount = useMemo(() => {
    if (!snapshot) return 0;
    return snapshot.treaties.filter(
      (tr) =>
        tr.status === 'pending' &&
        (!myAddress || tr.lordA === myAddress || tr.lordB === myAddress),
    ).length;
  }, [snapshot, myAddress]);

  const inbox = snapshot?.inbox ?? [];
  const todayCount =
    agenda.filter((a) => a.tone === 'danger').length + inbox.filter((e) => e.id > lastSeenId).length;
  const maxRifts = snapshot?.maxActiveRifts ?? 5;
  const goal = crownGoal(snapshot);

  const railItems: Array<{
    key: LeftTab;
    label: string;
    icon: React.ReactNode;
    activeIcon: React.ReactNode;
    badge?: number;
    badgeTone?: 'pink' | 'mint';
  }> = [
    {
      key: 'today',
      label: 'Today',
      icon: <Sun size={17} color="#fde047" />,
      activeIcon: <Sun size={17} color="#fde047" />,
      badge: todayCount > 0 ? todayCount : undefined,
      badgeTone: 'pink',
    },
    {
      key: 'feed',
      label: 'Rifts',
      icon: <Flame size={17} color="#f472b6" />,
      activeIcon: <Flame size={17} color="#fde047" />,
      badge: activeRifts.length > 0 ? activeRifts.length : undefined,
      badgeTone: 'pink',
    },
    {
      key: 'pacts',
      label: 'Pacts',
      icon: <Handshake size={17} color="#2dd4bf" />,
      activeIcon: <Handshake size={17} color="#fde047" />,
      badge: pendingTreatyCount > 0 ? pendingTreatyCount : undefined,
      badgeTone: 'mint',
    },
    {
      key: 'crypto',
      label: 'ZK Lab',
      icon: <Cpu size={17} color="#c084fc" />,
      activeIcon: <Cpu size={17} color="#fde047" />,
    },
    {
      key: 'agent',
      label: 'Agents',
      icon: <Bot size={17} color="#38bdf8" />,
      activeIcon: <Bot size={17} color="#fde047" />,
    },
  ];

  const handleTabClick = (nextTab: LeftTab) => {
    if (!collapsed && tab === nextTab) {
      setCollapsed(true);
      return;
    }
    setTab(nextTab);
    if (collapsed) {
      setCollapsed(false);
    }
  };

  if (collapsed) {
    return (
      <nav className="game-panel left-dock collapsed left-icon-rail" aria-label="Realm Panels">
        {railItems.map((item) => {
          const isCurrent = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={`rail-icon-btn ${isCurrent ? 'is-last' : ''}`}
              onClick={() => handleTabClick(item.key)}
              title={item.label}
              aria-label={item.badge ? `${item.label} (${item.badge})` : item.label}
            >
              {item.icon}
              <span className="rail-icon-label">{item.label}</span>
              {item.badge !== undefined && (
                <span className={`rail-badge ${item.badgeTone ?? 'pink'}`}>
                  {item.badge > 9 ? '9+' : item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    );
  }

  const cliSnippet = `pnpm --filter @hex-and-dagger/agent-sdk playtest`;
  const sdkSnippet = `import { HexDaggerAgent } from '@hex-and-dagger/agent-sdk';

const agent = new HexDaggerAgent({
  nodeUrl: 'http://localhost:3001',
  callsign: 'My-DAO-Bot',
  isAgent: true,
});

await agent.register();
const realm = await agent.getRealm();
// Forge real BN254 Groth16 proofs & raid Rifts!
await agent.claimStronghold(4, 4);`;
  const mcpSnippet = `{
  "mcpServers": {
    "hex-dagger": {
      "command": "hex-dagger-mcp",
      "env": {
        "HEX_NODE_URL": "http://localhost:3001"
      }
    }
  }
}`;

  return (
    <aside className="game-panel left-dock" style={{ overflow: 'hidden' }}>
      {/* Top 4-Tab Switcher + Collapse Button */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '6px 6px 0 6px' }}>
        <div className="tab-bar" style={{ flex: 1, padding: 3, borderBottom: 'none', borderRadius: 12 }}>
          {railItems.map((item) => {
            const isActive = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className={`tab-btn ${isActive ? 'active' : ''}`}
                style={{ position: 'relative' }}
                onClick={() => handleTabClick(item.key)}
                title={isActive ? `Collapse ${item.label}` : `Open ${item.label}`}
              >
                {isActive ? item.activeIcon : item.icon}
                <span>{item.label}</span>
                {item.badge !== undefined && (
                  <span className={`rail-badge tab-inline-badge ${item.badgeTone ?? 'pink'}`}>
                    {item.badge > 9 ? '9+' : item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="btn-chunky btn-slate btn-sm"
          style={{ padding: '8px 6px' }}
          onClick={() => setCollapsed(true)}
          title="Collapse to Icon Rail"
          aria-label="Collapse sidebar"
        >
          <ChevronLeft size={15} />
        </button>
      </div>

      <div style={{ height: 1.5, background: 'rgba(14,10,32,0.75)', marginTop: 6, flexShrink: 0 }} />

      {/* Scrollable Tab Body */}
      <div className="sidebar-scroll" style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', minWidth: 0, padding: '9px 10px 11px', display: 'flex', flexDirection: 'column', gap: 9 }}>
        {tab === 'today' && snapshot && (
          <TodayPanel
            snapshot={snapshot}
            myAddress={myAddress}
            nowMs={nowMs}
            agenda={agenda}
            inbox={inbox}
            lastSeenId={lastSeenId}
            onFocusTile={onFocusTile}
          />
        )}

        {/* === TAB 1: WORLD FEED & RIFTS === */}
        {tab === 'feed' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#f9a8d4', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <img src={getRiftSprite(2)} alt="Rifts" className="pixel-art" style={{ width: 20, height: 20 }} />
                Active Rifts ({activeRifts.length}/{maxRifts})
              </span>
              <button
                className="btn-chunky btn-pink btn-sm"
                disabled={busy || activeRifts.length >= maxRifts}
                onClick={() => onSpawnRift()}
                title={
                  activeRifts.length >= maxRifts
                    ? `This shard holds at most ${maxRifts} Rifts`
                    : 'Trigger a fresh drand-seeded Rift Dungeon on the map!'
                }
              >
                <Sparkles size={12} /> Open a Rift
              </button>
            </div>

            {activeRifts.length === 0 ? (
              <div className="game-card" style={{ padding: 11, fontSize: 12, color: '#b8b0d8', textAlign: 'center' }}>
                No Rifts in sight. Scan the mist to find one, or open one yourself.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {activeRifts.map((rf) => {
                  const targetTime = rf.status === 'telegraph' ? rf.opensAt : rf.collapsesAt;
                  return (
                    <button
                      key={rf.id}
                      className="game-card"
                      onClick={() => onFocusTile(rf.q, rf.r)}
                      style={{
                        padding: '8px 10px',
                        textAlign: 'left',
                        cursor: 'pointer',
                        color: 'inherit',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 9,
                        borderColor: rf.status === 'claimed' ? '#2dd4bf' : '#f472b6',
                      }}
                    >
                      <img
                        src={getRiftSprite(rf.tier)}
                        alt={`Tier ${rf.tier} Rift`}
                        className="pixel-art"
                        style={{ width: 38, height: 38, flexShrink: 0, filter: 'drop-shadow(0 2px 0 #0e0a20)' }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span className="font-display" style={{ fontSize: 13, fontWeight: 700, color: '#fbcfe8' }}>
                            {rf.name}
                          </span>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 1, color: '#fde047' }} aria-label={`Tier ${rf.tier}`}>
                            {Array.from({ length: rf.tier }).map((_, i) => (
                              <Star key={i} size={11} fill="#fde047" color="#fde047" />
                            ))}
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 2 }}>
                          ({rf.q},{rf.r}) · <b style={{ color: rf.status === 'claimed' ? '#5eead4' : '#fbbf24' }}>{RIFT_STATUS[rf.status]}</b>{' '}
                          {until(targetTime, nowMs)}
                          {rf.accumulatedEssence >= 1 && ` · ${Math.floor(rf.accumulatedEssence)} Essence`}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Leaderboard & Galaxy Ladder */}
            <div className="game-card" style={{ padding: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                <div className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#fde047', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Trophy size={13} />
                  <span>Rankings</span>
                </div>
                <span className="badge" style={{ background: '#3b1c7a', color: '#fef08a', fontSize: 11.5, padding: '1px 6px' }}>
                  {ladderMode === 'shard'
                    ? `Top ${Math.min(20, sortedLords.length)} of ${totalLordCount.toLocaleString()} Lords`
                    : `${ladderTotal.toLocaleString()} Galactic`}
                </span>
              </div>

              <div className="ladder-toggle" role="tablist" aria-label="Leaderboard Scope">
                <button
                  type="button"
                  role="tab"
                  aria-selected={ladderMode === 'shard'}
                  className={`ladder-toggle-btn ${ladderMode === 'shard' ? 'active' : ''}`}
                  onClick={() => setLadderMode('shard')}
                >
                  <Trophy size={11} />
                  <span>This Shard</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={ladderMode === 'galaxy'}
                  className={`ladder-toggle-btn ${ladderMode === 'galaxy' ? 'active' : ''}`}
                  onClick={() => {
                    setLadderMode('galaxy');
                    setLadderOffset(0);
                  }}
                >
                  <Globe size={11} />
                  <span>Galaxy Ladder</span>
                </button>
              </div>

              {(() => {
                const extSnap = snapshot as ExtendedRealmSnapshot | null;
                const crownTarget = goal.essence;
                const seasonNum = extSnap?.seasonNumber ?? 1;
                const winner = extSnap?.crownWinner ?? null;
                const winnerWarbandName = winner
                  ? winner.warbandName ??
                    (() => {
                      const wbId = snapshot?.lords[winner.address]?.warbandId;
                      if (!wbId) return null;
                      return snapshot?.warbands.find((wb) => wb.id === wbId)?.name ?? null;
                    })()
                  : null;
                const leader = sortedLords[0] ?? null;
                const leaderEss = Math.floor(winner?.essence ?? leader?.essence ?? 0);
                const pct = winner ? 100 : Math.min(100, Math.round((leaderEss / crownTarget) * 100));
                return (
                  <div className={`crown-race-bar ${winner ? 'crowned' : ''}`}>
                    <div className="crown-race-top">
                      <span className="crown-race-title">
                        <img
                          src={RELIC_ICONS.crown_of_shards}
                          alt="Shard Crown"
                          className="pixel-art"
                          style={{ width: 18, height: 18, flexShrink: 0, filter: 'drop-shadow(0 1px 0 #0e0a20)' }}
                        />
                        <span>
                          {winner
                            ? `Season ${seasonNum} Crowned · ${winner.callsign}`
                            : `Season ${seasonNum} Crown`}
                        </span>
                      </span>
                      <span className="mono crown-race-metric">
                        {winner
                          ? `${Math.floor(winner.essence).toLocaleString()} Essence`
                          : `${leader ? `${leader.callsign.slice(0, 10)} ` : ''}${leaderEss.toLocaleString()} / ${crownTarget.toLocaleString()}`}
                      </span>
                    </div>
                    <div className="crown-race-track">
                      <div className="crown-race-fill" style={{ width: `${pct}%` }} />
                    </div>
                    <div style={{ fontSize: 11.5, color: winner ? '#fde68a' : '#94a3b8', marginTop: 3 }}>
                      {winner
                        ? winnerWarbandName
                          ? `Crowned with ${winnerWarbandName}`
                          : 'Reigning Shard Champion'
                        : goal.text}
                    </div>
                  </div>
                );
              })()}

              {ladderMode === 'shard' ? (
                sortedLords.length === 0 ? (
                  <div style={{ fontSize: 12, color: '#94a3b8' }}>Waiting for first Lord to enter…</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {sortedLords.slice(0, 20).map((lord, idx) => {
                      const isMe = lord.address === myAddress;
                      const extSnap = snapshot as ExtendedRealmSnapshot | null;
                      const isCrownWinner = Boolean(extSnap?.crownWinner?.address === lord.address);
                      const deedsCount = ownedCountByLord.get(lord.address) ?? 0;
                      const primaryTile = primaryKeepByLord.get(lord.address) ?? null;
                      return (
                        <button
                          type="button"
                          key={lord.address}
                          className={`leaderboard-row ${isMe ? 'is-me' : ''}`}
                          style={
                            isCrownWinner
                              ? {
                                  borderColor: 'rgba(250, 204, 21, 0.75)',
                                  background: 'linear-gradient(90deg, rgba(250,204,21,0.18) 0%, rgba(21,17,44,0.85) 100%)',
                                }
                              : undefined
                          }
                          title={
                            primaryTile
                              ? `Focus ${lord.callsign}'s Keep at (${primaryTile.q},${primaryTile.r})`
                              : `${lord.callsign} has no visible Keep`
                          }
                          onClick={() => {
                            if (onFocusLord) {
                              onFocusLord(lord.address);
                            } else if (primaryTile) {
                              onFocusTile(primaryTile.q, primaryTile.r);
                            }
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                            <span
                              className="mono"
                              style={{
                                fontSize: 11.5,
                                color: isCrownWinner ? '#fde047' : '#94a3b8',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 2,
                                flexShrink: 0,
                              }}
                            >
                              {isCrownWinner && (
                                <Crown
                                  size={12}
                                  color="#facc15"
                                  fill="#facc15"
                                  aria-label="Crown Winner"
                                  style={{ flexShrink: 0 }}
                                />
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
                            <span style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {lord.callsign} {isMe ? '(You)' : ''}
                            </span>
                            {lord.isAgent && (
                              <span title="Autonomous AI Agent" style={{ display: 'inline-flex', flexShrink: 0 }}>
                                <Bot size={12} color="#38bdf8" />
                              </span>
                            )}
                            {lord.warbandId && (
                              <img src={BADGE_WARBAND} alt="Warband" title="Warband Member" className="badge-sprite" />
                            )}
                            {lord.oathbreaker && (
                              <img src={BADGE_OATHBREAKER} alt="Oathbreaker" title="Oathbreaker — broke a staked treaty!" className="badge-sprite" />
                            )}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                            {primaryTile && (
                              <span className="leaderboard-focus-hint">
                                <Crosshair size={10} /> Focus
                              </span>
                            )}
                            <span className="mono" style={{ fontSize: 12, color: '#f9a8d4' }}>
                              {Math.floor(lord.essence).toLocaleString()} · {deedsCount} {deedsCount === 1 ? 'Deed' : 'Deeds'}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div className="partner-search-wrap">
                    <Search size={12} color="#94a3b8" className="partner-search-icon" />
                    <input
                      className="game-input partner-search-input"
                      placeholder="Search all shards by callsign…"
                      value={ladderSearch}
                      onChange={(e) => {
                        setLadderSearch(e.target.value);
                        setLadderOffset(0);
                      }}
                    />
                  </div>
                  {ladderLoading ? (
                    <div style={{ fontSize: 12, color: '#cbd5e1', display: 'flex', alignItems: 'center', gap: 6, padding: '8px 4px' }}>
                      <Loader2 size={13} className="spin-slow" color="#5eead4" />
                      <span>Loading Galaxy Ladder…</span>
                    </div>
                  ) : ladderError ? (
                    <div style={{ fontSize: 12, color: '#fda4af', padding: '6px 4px' }}>
                      {ladderError}
                    </div>
                  ) : ladderEntries.length === 0 ? (
                    <div style={{ fontSize: 12, color: '#94a3b8', padding: '6px 4px' }}>
                      No matching Lords across active shards.
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {ladderEntries.map((entry, idx) => {
                          const isMe = entry.address === myAddress;
                          const displayRank = entry.rank ?? ladderOffset + idx + 1;
                          return (
                            <div
                              key={`${entry.address}-${entry.realmId ?? 0}`}
                              className={`leaderboard-row ${isMe ? 'is-me' : ''}`}
                              style={{ cursor: 'default' }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                                <span className="mono" style={{ fontSize: 11.5, color: displayRank <= 3 ? '#fde047' : '#94a3b8', flexShrink: 0 }}>
                                  #{displayRank}
                                </span>
                                <span
                                  style={{
                                    width: 9,
                                    height: 9,
                                    borderRadius: 99,
                                    background: entry.color || '#38bdf8',
                                    flexShrink: 0,
                                  }}
                                />
                                <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', lineHeight: 1.15 }}>
                                  <span style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                    <span>{entry.callsign}{isMe ? ' (You)' : ''}</span>
                                    {entry.isAgent && <Bot size={11} color="#38bdf8" style={{ flexShrink: 0 }} />}
                                    {Boolean(entry.crownWins && entry.crownWins > 0) && (
                                      <Crown size={11} color="#facc15" fill="#facc15" style={{ flexShrink: 0 }} />
                                    )}
                                  </span>
                                  <span style={{ fontSize: 11.5, color: '#94a3b8' }}>
                                    {entry.shardName || entry.realmName || (entry.realmId ? `Shard ${entry.realmId}` : 'Galaxy')}
                                  </span>
                                </div>
                              </div>
                              <span className="mono" style={{ fontSize: 11.5, color: '#f9a8d4', flexShrink: 0 }}>
                                {Math.floor(entry.essence).toLocaleString()} · {entry.tiles ?? entry.deeds ?? 0} Deeds
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      {ladderTotal > LADDER_PAGE_SIZE && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
                          <button
                            type="button"
                            className="btn-chunky btn-slate btn-sm"
                            style={{ padding: '3px 7px', fontSize: 11.5 }}
                            disabled={ladderOffset <= 0}
                            onClick={() => setLadderOffset((prev) => Math.max(0, prev - LADDER_PAGE_SIZE))}
                          >
                            <ChevronLeft size={12} /> Prev
                          </button>
                          <span className="mono" style={{ fontSize: 11.5, color: '#cbd5e1' }}>
                            {ladderOffset + 1}–{Math.min(ladderTotal, ladderOffset + ladderEntries.length)} / {ladderTotal}
                          </span>
                          <button
                            type="button"
                            className="btn-chunky btn-slate btn-sm"
                            style={{ padding: '3px 7px', fontSize: 11.5 }}
                            disabled={ladderOffset + LADDER_PAGE_SIZE >= ladderTotal}
                            onClick={() => setLadderOffset((prev) => prev + LADDER_PAGE_SIZE)}
                          >
                            Next <ChevronRight size={12} />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Battle Chronicle — Clickable Past Battle Reports */}
            <div className="game-card chronicle-card" style={{ padding: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 6 }}>
                <span className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#fde047', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Swords size={13} color="#fb923c" />
                  Battle Chronicle
                </span>
                <span className="badge" style={{ background: '#3b1c7a', color: '#fef08a', fontSize: 11.5, padding: '1px 6px' }}>
                  {battleChronicle.length}/15
                </span>
              </div>
              {battleChronicle.length === 0 ? (
                <div style={{ fontSize: 12, color: '#94a3b8', lineHeight: 1.35 }}>
                  No recorded clashes on this shard yet. Launch a Stealth March or raid a Rift to log full battle reports!
                </div>
              ) : (
                <div className="chronicle-list">
                  {battleChronicle.map((entry, idx) => {
                    const trapIcon = resolveChronicleTrapIcon(entry.trapTriggered);
                    // Judge the result from the reader's side, not the attacker's.
                    const myName = myAddress ? snapshot?.lords[myAddress]?.callsign : undefined;
                    const defending = Boolean(myName) && entry.defenderName === myName;
                    const won = defending ? !entry.attackerWins : entry.attackerWins;
                    const outcomeLabel = entry.riftClaimed ? 'Rift' : defending ? (won ? 'Held' : 'Lost') : won ? 'Won' : 'Lost';
                    const outcomeClass = entry.riftClaimed ? 'rift' : won ? 'win' : 'loss';
                    return (
                      <button
                        type="button"
                        key={entry.id || `${entry.targetQ}-${entry.targetR}-${entry.drandRound ?? idx}-${idx}`}
                        className="chronicle-row"
                        onClick={() => onOpenBattleReport?.(entry)}
                        title={`Reopen full battle report at (${entry.targetQ},${entry.targetR})`}
                      >
                        <div className="chronicle-row-top">
                          <span className="chronicle-matchup">
                            <span style={{ color: '#fdba74' }}>{entry.attackerName}</span>
                            <span style={{ color: '#94a3b8', fontWeight: 600 }}> vs </span>
                            <span style={{ color: '#7dd3fc' }}>{entry.defenderName}</span>
                          </span>
                          <span className={`chronicle-outcome ${outcomeClass}`}>
                            {outcomeLabel}
                          </span>
                        </div>
                        <div className="chronicle-row-meta mono">
                          <span>({entry.targetQ},{entry.targetR})</span>
                          <span>·</span>
                          <span>{entry.attackerPower} vs {entry.defenderPower}</span>
                          {entry.trapTriggered && (
                            <span className="chronicle-trap-chip" title={`Trap triggered: ${entry.trapTriggered}`}>
                              {trapIcon ? (
                                <img src={trapIcon} alt="Trap" className="pixel-art" style={{ width: 11, height: 11 }} />
                              ) : (
                                <ShieldAlert size={9} />
                              )}
                              <span>TRAP</span>
                            </span>
                          )}
                          {entry.drandRound ? (
                            <span style={{ marginLeft: 'auto', color: '#8279a8' }}>#{entry.drandRound}</span>
                          ) : entry.timestamp ? (
                            <span style={{ marginLeft: 'auto', color: '#8279a8' }}>
                              {new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Live Event Log */}
            <div className="game-card" style={{ padding: 10 }}>
              <div className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#5eead4', marginBottom: 6 }}>
                <ScrollText size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
                Live World Feed
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {(snapshot?.recentEvents ?? []).slice(0, 14).map((ev) => (
                  <div
                    key={ev.id}
                    style={{
                      fontSize: 12,
                      padding: '6px 8px',
                      borderRadius: 8,
                      background: 'rgba(12,9,28,0.6)',
                      lineHeight: 1.35,
                      borderLeft: '3px solid #a855f7',
                    }}
                  >
                    <div style={{ color: '#f8fafc' }}>{ev.summary}</div>
                    <div className="mono" style={{ fontSize: 11.5, color: '#8279a8', marginTop: 2 }}>
                      {until(nowMs, ev.timestamp)} ago
                    </div>
                  </div>
                ))}
                {(snapshot?.recentEvents?.length ?? 0) === 0 && (
                  <div style={{ fontSize: 12, color: '#94a3b8' }}>No events yet — claim a Keep to kick off the realm!</div>
                )}
              </div>
            </div>
          </>
        )}

        {/* === TAB 2: PACTS & BOUNTIES === */}
        {tab === 'pacts' && (
          <>
            {/* Warbands */}
            <div className="game-card" style={{ padding: 11, display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div className="font-display" style={{ fontSize: 14, fontWeight: 700, color: '#5eead4', display: 'flex', alignItems: 'center', gap: 6 }}>
                <img src={BADGE_WARBAND} alt="Warbands" className="pixel-art" style={{ width: 20, height: 20 }} />
                Warbands
              </div>
              <div style={{ display: 'flex', gap: 5 }}>
                <input
                  className="game-input"
                  placeholder="New Warband name…"
                  value={warbandName}
                  onChange={(e) => setWarbandName(e.target.value)}
                />
                <button
                  className="btn-chunky btn-mint btn-sm"
                  disabled={busy || !myAddress || !warbandName.trim()}
                  onClick={() => {
                    void onCreateWarband(warbandName.trim());
                    setWarbandName('');
                  }}
                >
                  Create
                </button>
              </div>
              {(snapshot?.warbands ?? []).map((wb) => {
                const joined = Boolean(myAddress && wb.members.includes(myAddress));
                return (
                  <div
                    key={wb.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '6px 8px',
                      borderRadius: 9,
                      background: 'rgba(12,9,28,0.65)',
                      fontSize: 12,
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                      <img src={BADGE_WARBAND} alt={wb.name} className="pixel-art" style={{ width: 22, height: 22, flexShrink: 0 }} />
                      <div style={{ minWidth: 0 }}>
                        <div className="font-display" style={{ fontWeight: 700, color: '#fef08a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {wb.name}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
                          {wb.members.length} members • Chest {wb.warChestGold}g
                        </div>
                      </div>
                    </div>
                    {joined ? (
                      <span className="badge" style={{ background: '#0f766e', color: '#fff' }}>
                        MEMBER
                      </span>
                    ) : (
                      <button
                        className="btn-chunky btn-slate btn-sm"
                        disabled={busy || !myAddress}
                        onClick={() => onJoinWarband(wb.id)}
                      >
                        Join
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Staked Treaties */}
            <div className="game-card" style={{ padding: 11, display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div className="font-display" style={{ fontSize: 14, fontWeight: 700, color: '#c4b5fd', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Handshake size={14} color="#c4b5fd" />
                Treaties
              </div>
              <div className="partner-combobox">
                <div className="partner-search-wrap">
                  <Search size={12} color="#94a3b8" className="partner-search-icon" />
                  <input
                    className="game-input partner-search-input"
                    placeholder="Search partner Lord by callsign or G…"
                    value={partnerDropdownOpen ? partnerSearch : treatyPartnerLabel || partnerSearch}
                    onFocus={() => {
                      setPartnerDropdownOpen(true);
                    }}
                    onChange={(e) => {
                      setPartnerSearch(e.target.value);
                      setPartnerDropdownOpen(true);
                      if (!e.target.value.trim()) {
                        setTreatyPartner('');
                        setTreatyPartnerLabel('');
                      }
                    }}
                    onBlur={() => {
                      window.setTimeout(() => setPartnerDropdownOpen(false), 160);
                    }}
                    aria-label="Search treaty partner Lord"
                  />
                  {(treatyPartner || partnerSearch) && (
                    <button
                      type="button"
                      className="partner-clear-btn"
                      aria-label="Clear selected partner"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setTreatyPartner('');
                        setTreatyPartnerLabel('');
                        setPartnerSearch('');
                      }}
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>

                {partnerDropdownOpen && (
                  <div className="partner-dropdown" role="listbox" aria-label="Matching Lords">
                    {partnerLoading && filteredPartnerOptions.length === 0 ? (
                      <div className="partner-empty">
                        <Loader2 size={12} className="spin-slow" /> Searching Lords…
                      </div>
                    ) : filteredPartnerOptions.length === 0 ? (
                      <div className="partner-empty">No matching rival Lords</div>
                    ) : (
                      filteredPartnerOptions.slice(0, 15).map((l) => {
                        const selected = treatyPartner === l.address;
                        return (
                          <button
                            key={l.address}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            className={`partner-option ${selected ? 'active' : ''}`}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setTreatyPartner(l.address);
                              const label = `${l.callsign} (${shortAddress(l.address)})`;
                              setTreatyPartnerLabel(label);
                              setPartnerSearch(label);
                              setPartnerDropdownOpen(false);
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                              <span
                                style={{
                                  width: 8,
                                  height: 8,
                                  borderRadius: 99,
                                  background: l.color || '#38bdf8',
                                  flexShrink: 0,
                                }}
                              />
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 700 }}>
                                {l.callsign}
                              </span>
                              {l.isAgent && <Bot size={11} color="#38bdf8" style={{ flexShrink: 0 }} />}
                            </span>
                            <span className="mono" style={{ fontSize: 11.5, color: '#94a3b8', flexShrink: 0 }}>
                              {shortAddress(l.address)}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  type="number"
                  min={5}
                  max={500}
                  className="game-input"
                  value={treatyBond}
                  onChange={(e) => {
                    const raw = Number(e.target.value);
                    setTreatyBond(Number.isFinite(raw) ? Math.min(500, Math.max(5, Math.round(raw))) : 5);
                  }}
                />
                <button
                  className="btn-chunky btn-purple btn-sm"
                  style={{ flexShrink: 0 }}
                  disabled={busy || !myAddress || !treatyPartner}
                  onClick={() => onSignTreaty(treatyPartner, treatyBond)}
                >
                  Propose Treaty ({treatyBond}g)
                </button>
              </div>
              <div style={{ fontSize: 11.5, color: '#a5b4fc', marginTop: -2 }}>
                Active treaties grant +10% Trade Gold; betraying slashes your bond!
              </div>
              {[...(snapshot?.treaties ?? [])]
                .sort((a, b) => {
                  const aPendingMe =
                    (a.status as string) === 'pending' && myAddress && (a.lordB === myAddress || a.lordA === myAddress)
                      ? 0
                      : (a.status as string) === 'pending'
                        ? 1
                        : 2;
                  const bPendingMe =
                    (b.status as string) === 'pending' && myAddress && (b.lordB === myAddress || b.lordA === myAddress)
                      ? 0
                      : (b.status as string) === 'pending'
                        ? 1
                        : 2;
                  return aPendingMe - bPendingMe;
                })
                .slice(0, 6)
                .map((tr) => {
                  const statusStr = tr.status as string;
                  const isPending = statusStr === 'pending';
                  const isIncomingOffer = isPending && Boolean(myAddress && tr.lordB === myAddress);
                  const isOutgoingOffer = isPending && Boolean(myAddress && tr.lordA === myAddress);
                  const statusColor =
                    statusStr === 'broken'
                      ? '#fb7185'
                      : statusStr === 'declined'
                        ? '#94a3b8'
                        : statusStr === 'pending'
                          ? '#fbbf24'
                          : statusStr === 'expired'
                            ? '#cbd5e1'
                            : '#5eead4';

                  return (
                    <div
                      key={tr.id}
                      style={{
                        fontSize: 12,
                        padding: '7px 8px',
                        borderRadius: 8,
                        background: isIncomingOffer
                          ? 'rgba(251,191,36,0.16)'
                          : isPending
                            ? 'rgba(168,85,247,0.14)'
                            : 'rgba(12,9,28,0.65)',
                        border: isIncomingOffer
                          ? '1px solid rgba(251,191,36,0.55)'
                          : isPending
                            ? '1px solid rgba(196,181,253,0.35)'
                            : '1px solid transparent',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                          {statusStr === 'broken' ? (
                            <img src={BADGE_OATHBREAKER} alt="Broken Treaty" className="badge-sprite" />
                          ) : (
                            <Handshake size={12} color={statusColor} style={{ flexShrink: 0 }} />
                          )}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {snapshot?.lords[tr.lordA]?.callsign || shortAddress(tr.lordA)} ·{' '}
                            {snapshot?.lords[tr.lordB]?.callsign || shortAddress(tr.lordB)}
                          </span>
                        </span>
                        <span style={{ color: statusColor, fontWeight: 700, flexShrink: 0 }}>
                          {isPending ? `OFFER (${tr.bondEach}g)` : `${statusStr.toUpperCase()} (${tr.bondEach}g)`}
                        </span>
                      </div>

                      {isIncomingOffer && (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn-chunky btn-mint btn-sm"
                            style={{ flex: 1 }}
                            disabled={busy}
                            onClick={() => onAcceptTreaty(tr.id)}
                          >
                            Accept ({tr.bondEach}g)
                          </button>
                          <button
                            type="button"
                            className="btn-chunky btn-pink btn-sm"
                            style={{ flex: 1 }}
                            disabled={busy}
                            onClick={() => onDeclineTreaty(tr.id)}
                          >
                            Decline
                          </button>
                        </div>
                      )}

                      {isOutgoingOffer && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                          <span
                            className="badge"
                            style={{ background: 'rgba(251,191,36,0.2)', color: '#fde047', fontSize: 11.5 }}
                          >
                            Awaiting partner…
                          </span>
                          <button
                            type="button"
                            className="btn-chunky btn-slate btn-sm"
                            disabled={busy}
                            onClick={() => onDeclineTreaty(tr.id)}
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>

            {/* Permissionless Bounties */}
            <div className="game-card" style={{ padding: 11, display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div className="font-display" style={{ fontSize: 14, fontWeight: 700, color: '#fdba74' }}>
                <Target size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
                Bounties
              </div>
              <div style={{ fontSize: 12, color: '#cbd5e1' }}>
                Target Hex: <b>{selectedCoord ? `(${selectedCoord.q}, ${selectedCoord.r})` : 'Click a hex on map'}</b>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 78px', gap: 6 }}>
                <select
                  className="game-select"
                  value={bountyKind}
                  onChange={(e) => setBountyKind(e.target.value as Bounty['kind'])}
                >
                  <option value="break_rift">Break Rift</option>
                  <option value="conquer_tile">Conquer Tile</option>
                  <option value="scout_tile">ZK Scout Tile</option>
                </select>
                <input
                  type="number"
                  min={15}
                  max={500}
                  className="game-input"
                  value={bountyReward}
                  onChange={(e) => setBountyReward(Math.max(15, Number(e.target.value)))}
                />
              </div>
              <button
                className="btn-chunky btn-orange btn-sm"
                disabled={busy || !myAddress || !selectedCoord}
                onClick={() => {
                  if (!selectedCoord) return;
                  void onPostBounty(bountyKind, selectedCoord.q, selectedCoord.r, bountyReward);
                }}
              >
                Post {bountyReward}g Bounty
              </button>

              {(snapshot?.bounties ?? []).map((b) => (
                <div
                  key={b.id}
                  style={{
                    fontSize: 12,
                    padding: '6px 8px',
                    borderRadius: 9,
                    background: 'rgba(12,9,28,0.65)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, color: '#fde047' }}>
                      {b.kind.replace('_', ' ')} ({b.targetQ},{b.targetR}) · {b.rewardGold}g
                    </div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Status: {b.status}</div>
                  </div>
                  {b.status === 'open' && myAddress && b.poster === myAddress ? (
                    <button
                      type="button"
                      className="btn-chunky btn-slate btn-sm"
                      disabled={busy || !onCancelBounty}
                      onClick={() => onCancelBounty?.(b.id)}
                      title="Cancel bounty and refund escrowed Gold"
                    >
                      Cancel
                    </button>
                  ) : b.status === 'open' ? (
                    <button
                      className="btn-chunky btn-gold btn-sm"
                      disabled={busy || !myAddress}
                      onClick={() => onClaimBounty(b.id)}
                    >
                      Claim
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </>
        )}

        {/* === TAB 3: CRYPTO & STANDARDS LAB === */}
        {tab === 'crypto' && (
          <>
            {/* Protocol Badges */}
            <div className="game-card" style={{ padding: 11 }}>
              <div className="font-display" style={{ fontSize: 14, fontWeight: 700, color: '#fef08a', marginBottom: 7 }}>
                Stellar Protocol 25 Stack
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                <span className="badge" style={{ background: '#854d0e', color: '#fef08a' }}>
                  SEP-41 RealmGold
                </span>
                <span className="badge" style={{ background: '#0f766e', color: '#99f6e4' }}>
                  SEP-50 OZ NFTs
                </span>
                <span className="badge" style={{ background: '#6b21a8', color: '#e9d5ff' }}>
                  CAP-74/75 BN254 + Poseidon
                </span>
                <span className="badge" style={{ background: '#075985', color: '#bae6fd' }}>
                  CAP-59 BLS12-381 drand
                </span>
              </div>
            </div>

            {/* Live on Stellar Deployed Contracts Card (Testnet / Futurenet Switcher) */}
            {(() => {
              const extSnap = snapshot as ExtendedRealmSnapshot | null;
              const testnetDeployed = extSnap?.deployedContracts ?? null;
              const futurenetDeployed = extSnap?.futurenetContracts ?? null;
              const hasTestnet = Boolean(testnetDeployed && testnetDeployed.contracts);
              const hasFuturenet = Boolean(futurenetDeployed && futurenetDeployed.contracts);
              if (!hasTestnet && !hasFuturenet) return null;

              const activeNet: 'testnet' | 'futurenet' =
                contractNet === 'futurenet' && hasFuturenet
                  ? 'futurenet'
                  : hasTestnet
                    ? 'testnet'
                    : 'futurenet';
              const deployed = activeNet === 'futurenet' ? futurenetDeployed! : testnetDeployed!;
              const netTitle = activeNet === 'futurenet' ? 'Futurenet' : 'Testnet';
              const explorerBase = (
                deployed.explorerBase ||
                (activeNet === 'futurenet'
                  ? 'https://stellar.expert/explorer/futurenet'
                  : 'https://stellar.expert/explorer/testnet')
              ).replace(/\/$/, '');
              const accentColor = activeNet === 'futurenet' ? '#c4b5fd' : '#5eead4';
              const borderColor = activeNet === 'futurenet' ? '#a855f7' : '#2dd4bf';
              const cardBg =
                activeNet === 'futurenet'
                  ? 'linear-gradient(135deg, rgba(168, 85, 247, 0.16) 0%, rgba(21, 17, 44, 0.92) 72%)'
                  : 'linear-gradient(135deg, rgba(20, 184, 166, 0.14) 0%, rgba(21, 17, 44, 0.92) 72%)';
              const v = deployed.verifications;
              return (
                <div
                  className="game-card"
                  style={{
                    padding: 11,
                    borderColor,
                    background: cardBg,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      marginBottom: 7,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span
                      className="font-display"
                      style={{
                        fontSize: 13.5,
                        fontWeight: 700,
                        color: accentColor,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <ShieldCheck size={14} color={accentColor} />
                      Live on Stellar {netTitle}
                    </span>

                    {hasTestnet && hasFuturenet ? (
                      <div className="net-switcher" role="tablist" aria-label="Stellar network">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeNet === 'testnet'}
                          className={`net-switch-btn ${activeNet === 'testnet' ? 'active testnet' : ''}`}
                          onClick={() => setContractNet('testnet')}
                        >
                          Testnet
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeNet === 'futurenet'}
                          className={`net-switch-btn ${activeNet === 'futurenet' ? 'active futurenet' : ''}`}
                          onClick={() => setContractNet('futurenet')}
                        >
                          Futurenet
                        </button>
                      </div>
                    ) : (
                      <span
                        className="badge"
                        style={{
                          background: activeNet === 'futurenet' ? '#581c87' : '#065f46',
                          color: activeNet === 'futurenet' ? '#e9d5ff' : '#6ee7b7',
                          fontSize: 11.5,
                          padding: '1px 6px',
                        }}
                      >
                        {deployed.network || activeNet}
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {TESTNET_CONTRACT_META.map((meta) => {
                      const cid = deployed.contracts[meta.key];
                      if (!cid) return null;
                      const copyKey = `contract-${meta.key}`;
                      return (
                        <div key={meta.key} className="testnet-contract-row">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                            <span
                              className="mono"
                              style={{ fontSize: 11.5, fontWeight: 700, color: meta.color }}
                            >
                              {meta.label}
                            </span>
                            <span
                              className="badge"
                              style={{
                                background: 'rgba(14,10,32,0.85)',
                                color: '#cbd5e1',
                                fontSize: 11.5,
                                padding: '0 5px',
                                borderColor: 'rgba(255,255,255,0.12)',
                              }}
                            >
                              {meta.standard}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                            <a
                              href={`${explorerBase}/contract/${cid}`}
                              target="_blank"
                              rel="noreferrer"
                              className="mono testnet-contract-link"
                              title={`Inspect ${meta.label} (${cid}) on Stellar Expert`}
                            >
                              <span>{shortContractId(cid)}</span>
                              <ExternalLink size={10} />
                            </a>
                            <button
                              type="button"
                              className="btn-chunky btn-slate btn-sm"
                              style={{ padding: '2px 5px', borderRadius: 6 }}
                              title={`Copy ${meta.label} contract ID`}
                              onClick={() => copySnippet(copyKey, cid)}
                            >
                              {copiedId === copyKey ? <Check size={10} color="#6ee7b7" /> : <Copy size={10} />}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {(v?.groth16VerifiedOnChain || typeof v?.drandRound === 'number') && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                      {v?.groth16VerifiedOnChain &&
                        (v.groth16TxHash ? (
                          <a
                            href={`${explorerBase}/tx/${v.groth16TxHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="testnet-verify-badge"
                            style={{ background: '#065f46', color: '#6ee7b7' }}
                            title="View BN254 Groth16 verification transaction on Stellar Expert"
                          >
                            <Check size={11} strokeWidth={3} />
                            <span>BN254 Groth16 Verified On-Chain</span>
                            <ExternalLink size={9.5} />
                          </a>
                        ) : (
                          <span
                            className="testnet-verify-badge"
                            style={{ background: '#065f46', color: '#6ee7b7' }}
                          >
                            <Check size={11} strokeWidth={3} />
                            <span>BN254 Groth16 Verified On-Chain</span>
                          </span>
                        ))}

                      {typeof v?.drandRound === 'number' &&
                        (v.drandTxHash ? (
                          <a
                            href={`${explorerBase}/tx/${v.drandTxHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="testnet-verify-badge"
                            style={{ background: '#075985', color: '#bae6fd' }}
                            title="View drand BLS12-381 verification transaction on Stellar Expert"
                          >
                            <Check size={11} strokeWidth={3} />
                            <span>drand BLS12-381 Round #{v.drandRound}</span>
                            <ExternalLink size={9.5} />
                          </a>
                        ) : (
                          <span
                            className="testnet-verify-badge"
                            style={{ background: '#075985', color: '#bae6fd' }}
                          >
                            <Check size={11} strokeWidth={3} />
                            <span>drand BLS12-381 Round #{v.drandRound}</span>
                          </span>
                        ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Live drand Beacon Inspector */}
            <div className="game-card" style={{ padding: 11 }}>
              <div className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#7dd3fc', marginBottom: 5 }}>
                <Radio size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
                Live drand Quicknet Pulse
              </div>
              <div className="mono" style={{ fontSize: 12, color: '#cbd5e1', display: 'flex', flexDirection: 'column', gap: 3 }}>
                <div>Round: <b style={{ color: '#fef08a' }}>#{snapshot?.latestDrand.round ?? '—'}</b></div>
                <div>Source: <span style={{ color: '#5eead4' }}>{snapshot?.latestDrand.source ?? '—'}</span></div>
                <div style={{ wordBreak: 'break-all', fontSize: 11.5, color: '#a5b4fc' }}>
                  Rand: {snapshot?.latestDrand.randomness ?? '—'}
                </div>
              </div>
            </div>

            {/* Owned SEP-50 Deeds & Relics */}
            <div className="game-card" style={{ padding: 11 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 7 }}>
                <img
                  src={LOOT_CHEST_SPRITE}
                  alt="Relic Loot Chest"
                  className="pixel-art float-bob"
                  style={{ width: 38, height: 38, flexShrink: 0, filter: 'drop-shadow(0 2px 0 #0e0a20)' }}
                />
                <div className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#d8b4fe' }}>
                  My SEP-50 Deeds ({myDeeds.length}) &amp; Relics ({myRelics.length})
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {myDeeds.map((d) => (
                  <button
                    key={`${d.q},${d.r}`}
                    className="badge"
                    style={{ background: '#1e1640', color: '#5eead4', cursor: 'pointer' }}
                    onClick={() => onFocusTile(d.q, d.r)}
                  >
                    Deed #{d.deedTokenId ?? '?'} ({d.q},{d.r})
                  </button>
                ))}
                {myDeeds.length === 0 && (
                  <span style={{ fontSize: 12, color: '#94a3b8' }}>No Deeds yet — claim a Stronghold!</span>
                )}
              </div>

              {myRelics.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 9 }}>
                  {myRelics.map((rel) => (
                    <div
                      key={rel.tokenId}
                      style={{
                        padding: '6px 8px',
                        borderRadius: 10,
                        background: 'rgba(168,85,247,0.2)',
                        border: '1.5px solid rgba(216,180,254,0.35)',
                        fontSize: 12,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <img
                        src={RELIC_ICONS[rel.kind]}
                        alt={rel.name}
                        className="relic-icon"
                      />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ color: '#fef08a', fontWeight: 700 }}>
                          #{rel.tokenId} {rel.name}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#e9d5ff' }}>{rel.bonusText}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Relic Vault Showcase (all 4 pixel Relic icons visible!) */}
              <div style={{ marginTop: 9, paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#b8b0d8', marginBottom: 6 }}>
                  Rift Relic Drop Pool
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                  {RELIC_CATALOG.map((cat) => {
                    const ownedCount = myRelics.filter((r) => r.kind === cat.kind).length;
                    return (
                      <div
                        key={cat.kind}
                        title={`${cat.name} — ${cat.bonusText}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '5px 7px',
                          borderRadius: 9,
                          background: ownedCount > 0 ? 'rgba(250,204,21,0.14)' : 'rgba(12,9,28,0.55)',
                          border: ownedCount > 0 ? '1px solid rgba(250,204,21,0.5)' : '1px solid rgba(255,255,255,0.06)',
                          opacity: ownedCount > 0 ? 1 : 0.78,
                        }}
                      >
                        <img
                          src={RELIC_ICONS[cat.kind]}
                          alt={cat.name}
                          className="relic-icon"
                          style={{ width: 24, height: 24 }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: ownedCount > 0 ? '#fde047' : '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {cat.name.replace('Cloak of ', '').replace('Sparkly ', '').replace('Crown of ', '').replace('Honk-o-Matic ', '')}
                          </div>
                          <div style={{ fontSize: 11.5, color: ownedCount > 0 ? '#5eead4' : '#94a3b8' }}>
                            {ownedCount > 0 ? `Owned ×${ownedCount}` : `+${Math.round(cat.powerBonusBps / 100)}%`}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Verified Groth16 Proof Receipts */}
            <div className="game-card" style={{ padding: 11 }}>
              <div className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#86efac', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                <img src={FX_ZK_SHIELD} alt="ZK Shield" className="pixel-art" style={{ width: 20, height: 20 }} />
                Verified Groth16 Proof Receipts ({snapshot?.recentProofs.length ?? 0})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {(snapshot?.recentProofs ?? []).slice(0, 12).map((pr) => {
                  const proofObj = (pr as { proof?: Record<string, unknown> }).proof;
                  const vState = verifyStates[pr.id];
                  const rState = rpcVerifyStates[pr.id];
                  return (
                    <div
                      key={pr.id}
                      style={{
                        padding: '7px 8px',
                        borderRadius: 9,
                        background: 'rgba(12,9,28,0.7)',
                        borderLeft: '3px solid #2dd4bf',
                        fontSize: 12,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                        <span className="mono" style={{ color: '#5eead4' }}>{pr.circuit}</span>
                        <span style={{ color: '#86efac', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          <Check size={11} strokeWidth={3} />
                          {pr.provingMs ? `${pr.provingMs}ms` : 'BN254'}
                        </span>
                      </div>
                      <div className="mono" style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 2 }}>
                        Prover: {shortAddress(pr.prover)} · {pr.publicSignals.length === 0 ? 'Details hidden by the fog' : `Signals: [${pr.publicSignals.slice(0, 2).map((s) => s.length > 10 ? s.slice(0, 8) + '…' : s).join(', ')}]`}
                      </div>
                      {proofObj && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 5 }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 5 }}>
                            {vState?.status === 'valid' ? (
                              <span className="badge" style={{ background: '#065f46', color: '#6ee7b7', fontSize: 11.5, padding: '2px 6px' }}>
                                <Check size={10} strokeWidth={3} /> Verified in {vState.ms}ms
                              </span>
                            ) : vState?.status === 'invalid' ? (
                              <span className="badge" style={{ background: '#881337', color: '#fda4af', fontSize: 11.5, padding: '2px 6px' }}>
                                <X size={10} strokeWidth={3} /> Invalid ({vState.ms}ms)
                              </span>
                            ) : vState?.status === 'error' ? (
                              <span style={{ fontSize: 11.5, color: '#fda4af', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={vState.error}>
                                Verify error
                              </span>
                            ) : (
                              <span style={{ fontSize: 11.5, color: '#94a3b8' }}>Proof attached</span>
                            )}
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                              <button
                                className="btn-chunky btn-mint btn-sm"
                                style={{ padding: '2px 7px', fontSize: 11.5 }}
                                disabled={vState?.status === 'verifying'}
                                onClick={() =>
                                  void handleVerifyProof(pr.id, pr.circuit, pr.publicSignals, proofObj)
                                }
                              >
                                {vState?.status === 'verifying' ? 'Verifying…' : 'Verify (BN254)'}
                              </button>
                              <button
                                className="btn-chunky btn-purple btn-sm"
                                style={{ padding: '2px 7px', fontSize: 11.5 }}
                                disabled={rState?.status === 'verifying'}
                                title="Simulate zk_veil::verify_proof live on Soroban Testnet RPC"
                                onClick={() => void handleVerifyOnTestnet(pr.id)}
                              >
                                {rState?.status === 'verifying' ? 'RPC…' : 'Testnet RPC'}
                              </button>
                              {onAnchorProofOnChain && (
                                <button
                                  type="button"
                                  className="btn-chunky btn-sky btn-sm"
                                  style={{ padding: '2px 7px', fontSize: 11.5 }}
                                  disabled={Boolean(anchoringProofId)}
                                  title="Build, sign, and submit zk_veil::verify_proof LIVE to Stellar Testnet"
                                  onClick={() =>
                                    void onAnchorProofOnChain(pr.id, pr.circuit, pr.publicSignals, proofObj)
                                  }
                                >
                                  {anchoringProofId === pr.id ? 'Anchoring…' : 'Anchor On-Chain'}
                                </button>
                              )}
                            </div>
                          </div>

                          {rState?.status === 'valid' && (
                            <div className="rpc-verify-result ok mono">
                              <Check size={10} strokeWidth={3} style={{ flexShrink: 0 }} />
                              <span>
                                Soroban Testnet: true · CPU {formatCpuInstructions(rState.cpu)} · Ledger #{rState.ledger ?? '—'}
                              </span>
                            </div>
                          )}
                          {rState?.status === 'invalid' && (
                            <div className="rpc-verify-result bad mono">
                              <span>
                                Soroban Testnet: false · Ledger #{rState.ledger ?? '—'}
                              </span>
                            </div>
                          )}
                          {rState?.status === 'error' && (
                            <div className="rpc-verify-result err mono" title={rState.error}>
                              <span>RPC unreachable: {rState.error}</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {(snapshot?.recentProofs.length ?? 0) === 0 && (
                  <div style={{ fontSize: 12, color: '#94a3b8' }}>
                    Claim a Stronghold or Seal a ZK Garrison to generate your first live BN254 proof receipt!
                  </div>
                )}
              </div>
            </div>

            {/* Live On-Chain Stellar Testnet TX Receipts */}
            {(() => {
              const extSnap = snapshot as ExtendedRealmSnapshot | null;
              const onChainTxs = extSnap?.recentOnChainTxs ?? [];
              return (
                <div className="game-card onchain-receipts-card" style={{ padding: 11 }}>
                  <div
                    className="font-display"
                    style={{
                      fontSize: 13.5,
                      fontWeight: 700,
                      color: '#67e8f9',
                      marginBottom: 6,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <ShieldCheck size={14} color="#22d3ee" />
                      Live On-Chain TX Receipts
                    </span>
                    <span className="badge" style={{ background: '#0e7490', color: '#cffafe', fontSize: 11.5, padding: '1px 6px' }}>
                      {onChainTxs.length}
                    </span>
                  </div>
                  {onChainTxs.length === 0 ? (
                    <div style={{ fontSize: 12, color: '#94a3b8', lineHeight: 1.4 }}>
                      No anchored Testnet transactions yet. Fund via Friendbot in your Wallet pill, then enable <b>On-Chain Testnet Mode</b> or click <b>Anchor On-Chain</b> on any proof!
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {onChainTxs.slice(0, 10).map((tx) => (
                        <div key={tx.id || tx.txHash} className="onchain-tx-row">
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                            <span className="mono" style={{ fontSize: 11.5, fontWeight: 700, color: '#67e8f9', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {tx.action}
                            </span>
                            <span className="mono" style={{ fontSize: 11.5, color: '#fde68a', flexShrink: 0 }}>
                              #{tx.ledger}
                            </span>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 2 }}>
                            <span className="mono" style={{ fontSize: 11.5, color: '#94a3b8' }}>
                              {shortAddress(tx.address)} · {new Date(tx.timestamp).toLocaleTimeString()}
                            </span>
                            <a
                              href={tx.explorerUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="mono testnet-contract-link"
                              style={{ fontSize: 11.5 }}
                              title={`Inspect TX ${tx.txHash} on Stellar Expert`}
                            >
                              <span>{tx.txHash.slice(0, 6)}…{tx.txHash.slice(-4)}</span>
                              <ExternalLink size={9.5} />
                            </a>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </>
        )}

        {/* === TAB 4: CONNECT YOUR OWN AGENT === */}
        {tab === 'agent' && (
          <div className="game-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bot size={22} color="#38bdf8" style={{ flexShrink: 0 }} />
              <div style={{ minWidth: 0 }}>
                <div className="font-display" style={{ fontSize: 15, fontWeight: 700, color: '#7dd3fc' }}>
                  Open Agent &amp; DAO Arena
                </div>
                <div style={{ fontSize: 12, color: '#b8b0d8' }}>
                  No privileged bots — every human, AI agent, or DAO uses the exact same Stellar keys &amp; Groth16 proofs!
                </div>
              </div>
            </div>

            {onStartArenaDemo && (
              <div className="arena-demo-box">
                <button
                  type="button"
                  className="btn-chunky btn-orange arena-launch-btn"
                  disabled={startingArenaDemo || busy}
                  onClick={() => void onStartArenaDemo()}
                >
                  {startingArenaDemo ? (
                    <Loader2 size={16} className="spin-slow" />
                  ) : (
                    <Swords size={16} />
                  )}
                  <span>
                    {startingArenaDemo
                      ? 'Spawning Live AI Agents…'
                      : 'Launch 3 Live AI Agents'}
                  </span>
                </button>
                <div style={{ fontSize: 11.5, color: '#fde68a', lineHeight: 1.35, marginTop: 6 }}>
                  Spawns 3 real external Ed25519 wallets proving local Groth16 ZK proofs live on this shard — zero fake NPC shortcuts.
                </div>

                {arenaAgents.length > 0 && (
                  <div className="arena-agents-list">
                    {arenaAgents.map((agent) => {
                      const agentTile =
                        snapshot?.tiles.find((t) => t.owner === agent.address && t.isStronghold) ??
                        snapshot?.tiles.find((t) => t.owner === agent.address) ??
                        null;
                      return (
                        <button
                          key={agent.address}
                          type="button"
                          className="arena-agent-chip"
                          onClick={() => {
                            if (agentTile) onFocusTile(agentTile.q, agentTile.r);
                            else onFocusLord?.(agent.address);
                          }}
                          title={
                            agentTile
                              ? `Jump to ${agent.callsign} (${agentTile.q},${agentTile.r})`
                              : `${agent.callsign} (${shortAddress(agent.address)}) — proving initial Keep…`
                          }
                        >
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: 99,
                              background: agent.color || '#38bdf8',
                              flexShrink: 0,
                            }}
                          />
                          <span className="font-display" style={{ fontWeight: 700, fontSize: 11.5, color: '#fff9f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {agent.callsign}
                          </span>
                          <span className="mono" style={{ marginLeft: 'auto', fontSize: 11.5, color: '#94a3b8' }}>
                            {agentTile ? `(${agentTile.q},${agentTile.r})` : shortAddress(agent.address)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div style={{ minWidth: 0, width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, gap: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#fde047' }}>1. Launch Autonomous Rival Agents</span>
                <button
                  className="btn-chunky btn-slate btn-sm"
                  style={{ padding: '2px 7px', fontSize: 11.5, flexShrink: 0 }}
                  onClick={() => copySnippet('cli', cliSnippet)}
                >
                  {copiedId === 'cli' ? <Check size={11} /> : <Copy size={11} />} Copy
                </button>
              </div>
              <pre className="agent-code-block" style={{ color: '#5eead4' }}>
                <code>{cliSnippet}</code>
              </pre>
            </div>

            <div style={{ minWidth: 0, width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, gap: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#d8b4fe' }}>2. Plug In Your Own Agent SDK</span>
                <button
                  className="btn-chunky btn-slate btn-sm"
                  style={{ padding: '2px 7px', fontSize: 11.5, flexShrink: 0 }}
                  onClick={() => copySnippet('sdk', sdkSnippet)}
                >
                  {copiedId === 'sdk' ? <Check size={11} /> : <Copy size={11} />} Copy
                </button>
              </div>
              <pre className="agent-code-block" style={{ color: '#e9d5ff' }}>
                <code>{sdkSnippet}</code>
              </pre>
            </div>

            <div style={{ minWidth: 0, width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, gap: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#7dd3fc' }}>3. Plug In Any AI Agent via MCP</span>
                <button
                  className="btn-chunky btn-slate btn-sm"
                  style={{ padding: '2px 7px', fontSize: 11.5, flexShrink: 0 }}
                  onClick={() => copySnippet('mcp', mcpSnippet)}
                >
                  {copiedId === 'mcp' ? <Check size={11} /> : <Copy size={11} />} Copy
                </button>
              </div>
              <pre className="agent-code-block" style={{ color: '#7dd3fc' }}>
                <code>{mcpSnippet}</code>
              </pre>
              <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 3 }}>
                Works with Claude Desktop · Cursor · Antigravity · OpenClaw (16 stdio tools)
              </div>
            </div>

            <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.45, overflowWrap: 'anywhere' }}>
              <b>Live World API:</b> <span className="mono" style={{ color: '#fde047' }}>GET /api/realm</span> ·{' '}
              <span className="mono" style={{ color: '#5eead4' }}>WS /ws</span> ·{' '}
              <span className="mono" style={{ color: '#f9a8d4' }}>POST /api/action/*</span>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
