import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CROWN_DEEDS_ESSENCE_TARGET,
  CROWN_DEEDS_TARGET,
  CROWN_ESSENCE_TARGET,
  RELIC_CATALOG,
  type CataclysmEvent,
  type LordProfile,
  type RealmSnapshot,
  type RelicNFT,
} from '@hex-and-dagger/game-core';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Coins,
  Copy,
  Crown,
  Droplets,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  HelpCircle,
  Info,
  KeyRound,
  MapPin,
  Music,
  Plus,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trophy,
  Upload,
  Users,
  Volume2,
  VolumeX,
  Wallet,
  Zap,
} from 'lucide-react';
import { hasFreighterExtension, shortAddress, type WalletIdentity } from '../lib/wallet';
import { CATACLYSM_ICONS, EMBLEM_SPRITE, LOOT_CHEST_SPRITE, RELIC_ICONS } from '../lib/sprites';
import type { OnChainDeedInfo, RealmSummary } from '../lib/api';

const DEFAULT_REALM_ASSETS_TESTNET = 'CDAJ76EJB2N6L4SMHR5KRBXVY2Q7WL5WW4CSPMJU66MCQBTYB2KGKDI7';

function getRelicRarity(relic: { kind: RelicNFT['kind']; powerBonusBps: number }): {
  label: 'Legendary' | 'Epic' | 'Rare';
  bg: string;
  color: string;
  border: string;
} {
  if (relic.kind === 'crown_of_shards' || relic.powerBonusBps >= 1800) {
    return { label: 'Legendary', bg: '#78350f', color: '#fef08a', border: '#fbbf24' };
  }
  if (relic.kind === 'rift_dagger' || relic.kind === 'siege_horn' || relic.powerBonusBps >= 1500) {
    return { label: 'Epic', bg: '#581c87', color: '#e9d5ff', border: '#c084fc' };
  }
  return { label: 'Rare', bg: '#0c4a6e', color: '#bae6fd', border: '#38bdf8' };
}

type ExtendedLordProfile = LordProfile & {
  upkeepPerMin?: number;
  grossYieldPerMin?: number;
  netIncomePerMin?: number;
};

type ExtendedSnapshotForContracts = RealmSnapshot & {
  deployedContracts?: {
    contracts?: {
      realm_assets?: string;
    };
  } | null;
};

interface HeaderHUDProps {
  snapshot: RealmSnapshot | null;
  wsConnected: boolean;
  hasConnectedOnce?: boolean;
  wallet: WalletIdentity | null;
  sfxMuted: boolean;
  onToggleMute: () => void;
  bgmEnabled: boolean;
  onToggleBgm: () => void;
  onOpenGuide?: () => void;
  onQuickPlay: () => void;
  onConnectFreighter: () => void;
  onImportSecret: (secret: string) => Promise<void>;
  onHarvestAll: () => void;
  onOpenWalletMenu?: () => void;
  realms: RealmSummary[];
  recommendedRealmId?: number;
  activeRealmId: number;
  onSwitchRealm: (realmId: number) => void;
  onSpawnRealm: (name?: string, highStakes?: boolean, gridSize?: 16 | 24) => Promise<void>;
  autoReveal: boolean;
  onToggleAutoReveal: () => void;
  onChainMode: boolean;
  onToggleOnChainMode: () => void;
  testnetXlmBalance: string | null;
  testnetGldBalance?: string | null;
  testnetNftBalance?: number | null;
  testnetOnChainDeeds?: OnChainDeedInfo[];
  testnetBalanceLoading: boolean;
  fundingTestnet: boolean;
  onFundTestnet: () => void;
  onRefreshTestnetBalance: () => void;
  onAnchorDrandPulse?: () => void;
  anchoringDrand?: boolean;
  selectedCoord?: { q: number; r: number } | null;
  onEquipRelic?: (q: number, r: number, tokenId: number) => Promise<void>;
  onFocusTile?: (q: number, r: number) => void;
  nowMs?: number;
  busy?: boolean;
}

const CATACLYSM_SHORT: Record<CataclysmEvent['kind'], string> = {
  blood_moon: 'Blood Moon',
  eclipse_veil: 'Eclipse',
  gilded_tide: 'Gilded',
  rift_tempest: 'Tempest',
};

function compactShardLabel(name: string, realmId: number): string {
  const m = name.match(/^(Shard\s+[IVX0-9]+)/i);
  if (m) return m[1];
  return name.length > 14 ? `${name.slice(0, 13)}…` : name || `Shard ${realmId}`;
}

export const HeaderHUD: React.FC<HeaderHUDProps> = ({
  snapshot,
  wsConnected,
  hasConnectedOnce = false,
  wallet,
  sfxMuted,
  onToggleMute,
  bgmEnabled,
  onToggleBgm,
  onOpenGuide,
  onQuickPlay,
  onConnectFreighter,
  onImportSecret,
  onHarvestAll,
  realms,
  recommendedRealmId,
  activeRealmId,
  onSwitchRealm,
  onSpawnRealm,
  autoReveal,
  onToggleAutoReveal,
  onChainMode,
  onToggleOnChainMode,
  testnetXlmBalance,
  testnetGldBalance = null,
  testnetNftBalance = null,
  testnetOnChainDeeds = [],
  testnetBalanceLoading,
  fundingTestnet,
  onFundTestnet,
  onRefreshTestnetBalance,
  onAnchorDrandPulse,
  anchoringDrand = false,
  selectedCoord = null,
  onEquipRelic,
  onFocusTile,
  nowMs,
  busy,
}) => {
  const [showWalletPop, setShowWalletPop] = useState(false);
  const [showShardPop, setShowShardPop] = useState(false);
  const [showRelicVault, setShowRelicVault] = useState(false);
  const [showDrandPop, setShowDrandPop] = useState(false);
  const [showUpkeepHover, setShowUpkeepHover] = useState(false);
  const [showUpkeepPinned, setShowUpkeepPinned] = useState(false);
  const [spawnHighStakes, setSpawnHighStakes] = useState(false);
  const [spawnGridSize, setSpawnGridSize] = useState<16 | 24>(16);
  const [spawningShard, setSpawningShard] = useState(false);

  // Backup / Import S... key UI state
  const [showKeySection, setShowKeySection] = useState(false);
  const [revealSecret, setRevealSecret] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedPub, setCopiedPub] = useState(false);
  const [importInput, setImportInput] = useState('');
  const [showImportSecret, setShowImportSecret] = useState(false);
  const [importingKey, setImportingKey] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [confirmNewLord, setConfirmNewLord] = useState(false);
  const confirmNewLordTimerRef = useRef<number | null>(null);

  const shardPopRef = useRef<HTMLDivElement | null>(null);
  const walletPopRef = useRef<HTMLDivElement | null>(null);
  const relicVaultRef = useRef<HTMLDivElement | null>(null);
  const drandPopRef = useRef<HTMLDivElement | null>(null);
  const upkeepRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showShardPop && !showWalletPop && !showRelicVault && !showDrandPop && !showUpkeepPinned) return;
    const onDocDown = (e: MouseEvent) => {
      if (shardPopRef.current && !shardPopRef.current.contains(e.target as Node)) {
        setShowShardPop(false);
      }
      if (walletPopRef.current && !walletPopRef.current.contains(e.target as Node)) {
        setShowWalletPop(false);
      }
      if (relicVaultRef.current && !relicVaultRef.current.contains(e.target as Node)) {
        setShowRelicVault(false);
      }
      if (drandPopRef.current && !drandPopRef.current.contains(e.target as Node)) {
        setShowDrandPop(false);
      }
      if (upkeepRef.current && !upkeepRef.current.contains(e.target as Node)) {
        setShowUpkeepPinned(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowShardPop(false);
        setShowWalletPop(false);
        setShowRelicVault(false);
        setShowDrandPop(false);
        setShowUpkeepPinned(false);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showShardPop, showWalletPop, showRelicVault, showDrandPop, showUpkeepPinned]);

  // Reset secret reveal & New Lord confirmation whenever popover closes or wallet changes
  useEffect(() => {
    if (!showWalletPop) {
      setRevealSecret(false);
      setImportError(null);
      setConfirmNewLord(false);
      if (confirmNewLordTimerRef.current !== null) {
        window.clearTimeout(confirmNewLordTimerRef.current);
        confirmNewLordTimerRef.current = null;
      }
    }
  }, [showWalletPop, wallet?.address]);

  useEffect(() => {
    return () => {
      if (confirmNewLordTimerRef.current !== null) {
        window.clearTimeout(confirmNewLordTimerRef.current);
      }
    };
  }, []);

  const me = (wallet && snapshot ? snapshot.lords[wallet.address] : null) as ExtendedLordProfile | null;
  const myTiles = useMemo(
    () => (wallet && snapshot ? snapshot.tiles.filter((t) => t.owner === wallet.address) : []),
    [wallet, snapshot],
  );
  const myDeeds = myTiles.length;
  const hasStronghold = myDeeds > 0;
  const myRelicsList = useMemo(
    () => (wallet && snapshot ? snapshot.relics.filter((r) => r.owner === wallet.address) : []),
    [wallet, snapshot],
  );
  const myRelics = myRelicsList.length;

  const targetKeepTile = useMemo(() => {
    if (myTiles.length === 0) return null;
    if (selectedCoord) {
      const match = myTiles.find((t) => t.q === selectedCoord.q && t.r === selectedCoord.r);
      if (match) return match;
    }
    return myTiles.find((t) => t.isStronghold) ?? myTiles[0];
  }, [myTiles, selectedCoord]);

  const realmAssetsContractId =
    (snapshot as ExtendedSnapshotForContracts | null)?.deployedContracts?.contracts?.realm_assets ||
    DEFAULT_REALM_ASSETS_TESTNET;

  const handleImportSubmit = async () => {
    setImportError(null);
    setImportingKey(true);
    try {
      await onImportSecret(importInput);
      setImportInput('');
      setShowKeySection(false);
      setRevealSecret(false);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Invalid secret key');
    } finally {
      setImportingKey(false);
    }
  };

  // Estimate accrued harvestable RealmGold across owned tiles so +Collect appears cleanly
  const { accruedGold, grossYieldPerMin, upkeepPerMin, netIncomePerMin } = useMemo(() => {
    if (!snapshot || !wallet || myTiles.length === 0) {
      return {
        accruedGold: 0,
        grossYieldPerMin: Math.round(me?.grossYieldPerMin ?? 0),
        upkeepPerMin: Math.round(me?.upkeepPerMin ?? 0),
        netIncomePerMin: Math.round(me?.netIncomePerMin ?? 0),
      };
    }
    const refNow = nowMs ?? snapshot.serverTime ?? Date.now();
    const hasCrown = snapshot.relics.some((r) => r.owner === wallet.address && r.kind === 'crown_of_shards');
    const isHighStakes = Boolean(snapshot.stakesLabel && /high/i.test(snapshot.stakesLabel));
    const yieldMult = isHighStakes ? 1.35 : 1;
    let total = 0;
    let grossTotal = 0;
    let totalReserve = 0;
    for (const tile of myTiles) {
      totalReserve += tile.reserveUnits;
      let goldPerMin = (24 + tile.structures.vault * 12 + (tile.isStronghold ? 10 : 0)) * yieldMult;
      if (tile.biome === 'meadow') goldPerMin *= 1.25;
      if (snapshot.activeCataclysm?.kind === 'gilded_tide') goldPerMin *= 1.4;
      if (hasCrown) goldPerMin *= 1.2;
      grossTotal += goldPerMin;

      const elapsedSec = Math.max(0, (refNow - tile.lastHarvestAt) / 1000);
      if (elapsedSec < 2) continue;
      const netTilePerMin = Math.max(6, goldPerMin - tile.reserveUnits * 0.15);
      total += Math.floor((netTilePerMin * elapsedSec) / 60);
    }

    const fallbackGross = Math.round(grossTotal);
    const fallbackUpkeep =
      myTiles.length <= 2 ? 0 : (myTiles.length - 2) * 3 + Math.floor(totalReserve * 0.2);
    const gross =
      typeof me?.grossYieldPerMin === 'number' ? Math.round(me.grossYieldPerMin) : fallbackGross;
    const upkeep =
      typeof me?.upkeepPerMin === 'number' ? Math.round(me.upkeepPerMin) : fallbackUpkeep;
    const net =
      typeof me?.netIncomePerMin === 'number' ? Math.round(me.netIncomePerMin) : gross - upkeep;

    return {
      accruedGold: total,
      grossYieldPerMin: gross,
      upkeepPerMin: upkeep,
      netIncomePerMin: net,
    };
  }, [snapshot, wallet, myTiles, nowMs, me?.grossYieldPerMin, me?.upkeepPerMin, me?.netIncomePerMin]);

  const passiveEssencePerMin = useMemo(() => {
    let total = myTiles.length;
    for (const tile of myTiles) {
      if (tile.structures.keep >= 2) total += 3;
      if (tile.structures.vault >= 2) total += 3;
    }
    return total;
  }, [myTiles]);

  const showUpkeepTip = showUpkeepHover || showUpkeepPinned;

  const canCollectAll = myDeeds >= 1 && accruedGold >= 1;
  const freighterAvailable = hasFreighterExtension();

  const displayedRealms: RealmSummary[] =
    realms.length > 0
      ? realms
      : snapshot
        ? [
            {
              realmId: snapshot.realmId ?? activeRealmId,
              name: snapshot.name || `Shard ${activeRealmId}`,
              gridSize: snapshot.gridSize,
              speedMultiplier: snapshot.speedMultiplier,
              stakesLabel: `${snapshot.speedMultiplier}× Blitz`,
              lordCount: Object.keys(snapshot.lords).length,
              ownedTileCount: snapshot.tiles.filter((t) => t.owner !== null).length,
              totalTiles: snapshot.tiles.length,
              activeRiftCount: snapshot.rifts.filter((r) => r.status !== 'collapsed').length,
            },
          ]
        : [];

  const activeSummary =
    displayedRealms.find((r) => r.realmId === activeRealmId) ?? displayedRealms[0] ?? null;

  const handleSpawnClick = async () => {
    setSpawningShard(true);
    try {
      await onSpawnRealm(undefined, spawnHighStakes, spawnGridSize);
      setShowShardPop(false);
    } finally {
      setSpawningShard(false);
    }
  };

  return (
    <header className="game-panel hud-header header-hud">
      {/* Pill 1: Brand + Live Dot + Compact Shard Switcher */}
      <div className="brand-group">
        <img src={EMBLEM_SPRITE} alt="HEX & DAGGER" className="brand-emblem" />
        <div className="brand-title-wrap">
          <div className="brand-title">HEX &amp; DAGGER</div>
          <span
            className="live-dot"
            title={wsConnected ? 'Live WebSocket Connected' : 'Connecting to World Node…'}
            style={{
              background: wsConnected ? '#4ade80' : '#fbbf24',
              boxShadow: wsConnected ? '0 0 7px #4ade80' : 'none',
            }}
          />
        </div>

        <div ref={shardPopRef} style={{ position: 'relative' }}>
          <button
            className="shard-pill"
            onClick={() => {
              setShowShardPop((v) => !v);
              setShowWalletPop(false);
              setShowRelicVault(false);
              setShowDrandPop(false);
            }}
            title={activeSummary ? `${activeSummary.name} (${activeSummary.gridSize}×${activeSummary.gridSize})` : 'Switch Continent Shard'}
          >
            <Globe size={12} color="#d8b4fe" style={{ flexShrink: 0 }} />
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {activeSummary ? compactShardLabel(activeSummary.name, activeSummary.realmId) : `Shard ${activeRealmId}`}
            </span>
            <span className="shard-size-tag" style={{ flexShrink: 0 }}>
              {activeSummary?.gridSize ?? snapshot?.gridSize ?? 16}×{activeSummary?.gridSize ?? snapshot?.gridSize ?? 16}
            </span>
            <ChevronDown size={12} color="#c4b5fd" style={{ flexShrink: 0 }} />
          </button>

          {showShardPop && (
            <div className="game-panel shard-popover">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="font-display" style={{ fontSize: 12.5, fontWeight: 700, color: '#fef08a' }}>
                  Continent Shards ({displayedRealms.length})
                </span>
                <span style={{ fontSize: 10, color: '#99f6e4' }}>Multi-Shard Live</span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 260, overflowY: 'auto' }}>
                {displayedRealms.map((r) => {
                  const isActive = r.realmId === activeRealmId;
                  const softCap = r.softCap ?? 24;
                  const isCrowded = Boolean(r.isCrowded || r.lordCount >= softCap);
                  const isRecommended =
                    recommendedRealmId !== undefined && r.realmId === recommendedRealmId;
                  return (
                    <button
                      key={r.realmId}
                      className={`shard-row ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        onSwitchRealm(r.realmId);
                        setShowShardPop(false);
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span className="font-display" style={{ fontSize: 12.5, fontWeight: 700, color: isActive ? '#5eead4' : '#f3e8ff', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {r.name}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                          {isRecommended && (
                            <span
                              className="badge"
                              style={{
                                fontSize: 9,
                                padding: '1px 5px',
                                background: '#0f766e',
                                color: '#ccfbf1',
                                borderColor: '#2dd4bf',
                              }}
                            >
                              Recommended
                            </span>
                          )}
                          {(r.isCrowned || r.crownWinner) && (
                            <span
                              className="badge"
                              style={{
                                fontSize: 9,
                                padding: '1px 5px',
                                background: '#854d0e',
                                color: '#fef08a',
                              }}
                            >
                              Crowned
                            </span>
                          )}
                          <span
                            className="badge"
                            style={{
                              fontSize: 9.5,
                              padding: '1px 6px',
                              background: isActive ? '#0f766e' : '#3b1c7a',
                              color: '#fff',
                            }}
                          >
                            {r.gridSize}×{r.gridSize}
                          </span>
                        </span>
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 9,
                          marginTop: 4,
                          fontSize: 10.5,
                          color: '#cbd5e1',
                        }}
                      >
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            color: isCrowded ? '#fda4af' : '#e0f2fe',
                            fontWeight: isCrowded ? 700 : 500,
                          }}
                          title={`Shard capacity: ${r.lordCount} of ${softCap} soft cap`}
                        >
                          <Users size={11} color={isCrowded ? '#fb7185' : '#7dd3fc'} />
                          {r.lordCount}/{softCap}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          <Sparkles size={11} color="#f472b6" /> {r.activeRiftCount} Rifts
                        </span>
                        <span style={{ color: '#fde68a', fontWeight: 600 }}>
                          {r.ownedTileCount}/{r.totalTiles}
                        </span>
                        <span style={{ marginLeft: 'auto', fontSize: 9.5, color: '#c4b5fd' }}>
                          {r.stakesLabel}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div
                style={{
                  borderTop: '1px solid rgba(255,255,255,0.1)',
                  paddingTop: 7,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', gap: 5 }}>
                  <button
                    type="button"
                    className={`btn-chunky btn-sm ${spawnGridSize === 16 ? 'btn-sky' : 'btn-slate'}`}
                    style={{ flex: 1, fontSize: 10.5, padding: '4px 6px' }}
                    onClick={() => setSpawnGridSize(16)}
                  >
                    16×16 Blitz
                  </button>
                  <button
                    type="button"
                    className={`btn-chunky btn-sm ${spawnGridSize === 24 ? 'btn-sky' : 'btn-slate'}`}
                    style={{ flex: 1, fontSize: 10.5, padding: '4px 6px' }}
                    onClick={() => setSpawnGridSize(24)}
                  >
                    24×24 Frontier
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button
                    type="button"
                    className={`btn-chunky btn-sm ${!spawnHighStakes ? 'btn-mint' : 'btn-slate'}`}
                    style={{ flex: 1, fontSize: 10.5, padding: '4px 6px' }}
                    onClick={() => setSpawnHighStakes(false)}
                  >
                    Standard 2×
                  </button>
                  <button
                    type="button"
                    className={`btn-chunky btn-sm ${spawnHighStakes ? 'btn-pink' : 'btn-slate'}`}
                    style={{ flex: 1, fontSize: 10.5, padding: '4px 6px' }}
                    onClick={() => setSpawnHighStakes(true)}
                  >
                    High-Stakes 2×
                  </button>
                </div>
                <button
                  className="btn-chunky btn-purple btn-sm"
                  style={{ width: '100%' }}
                  disabled={spawningShard || busy || displayedRealms.length >= 64}
                  onClick={handleSpawnClick}
                >
                  <Plus size={13} />
                  {spawningShard
                    ? `Spawning ${spawnGridSize}×${spawnGridSize} Shard…`
                    : displayedRealms.length >= 64
                      ? 'Max 64 Shards Active'
                      : `Spawn ${spawnGridSize === 24 ? '24×24 Frontier' : '16×16 Blitz'} Shard`}
                </button>
              </div>
            </div>
          )}
        </div>

        {hasConnectedOnce && !wsConnected && (
          <div
            role="status"
            aria-live="polite"
            title="WebSocket disconnected — attempting automatic reconnect and state re-sync…"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '3px 8px',
              borderRadius: 99,
              background: 'rgba(180, 83, 9, 0.28)',
              border: '1px solid rgba(251, 191, 36, 0.65)',
              color: '#fde68a',
              fontSize: 10.5,
              fontWeight: 700,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            <RefreshCw size={11} className="spin-slow" color="#fbbf24" />
            <span>Reconnecting…</span>
          </div>
        )}
      </div>

      {/* Center Unified Resource & World Pulse Pills (calm on cold start!) */}
      <div className="hud-pills">
        {/* Pill 2: Unified Treasury Pill (Gold + Essence + Upkeep Tooltip + glowing +Collect button) */}
        {hasStronghold && (
          <div
            ref={upkeepRef}
            style={{ position: 'relative' }}
            onMouseEnter={() => setShowUpkeepHover(true)}
            onMouseLeave={() => setShowUpkeepHover(false)}
          >
            <div
              className="stat-pill treasury-pill"
              title={`SEP-41 RealmGold, Rift Essence & Crown Goal (${CROWN_ESSENCE_TARGET}E or ${CROWN_DEEDS_TARGET} Deeds + ${CROWN_DEEDS_ESSENCE_TARGET}E)`}
            >
              <Coins size={13} color="#fbbf24" />
              <span style={{ color: '#fde047' }}>{me ? `${Math.floor(me.gold)}g` : '—'}</span>
              <span className="pill-sep">·</span>
              <Sparkles size={12} color="#f472b6" />
              <span style={{ color: '#f9a8d4' }}>
                {me ? `${Math.floor(me.essence)}/${CROWN_ESSENCE_TARGET}E` : '—'}
              </span>
              <span
                title={`Crown Victory: reach ${CROWN_ESSENCE_TARGET}E OR ${CROWN_DEEDS_TARGET} Deeds + ${CROWN_DEEDS_ESSENCE_TARGET}E`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 2,
                  color: '#fde047',
                  fontSize: 10,
                  fontWeight: 700,
                }}
              >
                <Crown size={11} color="#fbbf24" />
              </span>
              <button
                type="button"
                className={`treasury-info-btn ${showUpkeepPinned ? 'active' : ''}`}
                onClick={() => setShowUpkeepPinned((v) => !v)}
                title="Toggle Empire Upkeep & Crown Goal breakdown"
                aria-label="Empire Upkeep breakdown"
              >
                <Info size={11} />
              </button>
              {canCollectAll && (
                <button
                  className="collect-pill-btn"
                  disabled={busy}
                  onClick={onHarvestAll}
                  title={`Harvest ~+${accruedGold}g across all ${myDeeds} owned tile${myDeeds === 1 ? '' : 's'}!`}
                >
                  +Collect
                </button>
              )}
            </div>

            {showUpkeepTip && (
              <div className="game-panel upkeep-tooltip" role="tooltip">
                <div className="font-display upkeep-tooltip-title">
                  <Coins size={12} color="#fbbf24" />
                  <span>Empire Economy</span>
                  <span className="mono" style={{ marginLeft: 'auto', fontSize: 9.5, color: '#94a3b8' }}>
                    {myDeeds} {myDeeds === 1 ? 'Deed' : 'Deeds'}
                  </span>
                </div>
                <div className="upkeep-row">
                  <span className="upkeep-label">Gross Yield</span>
                  <span className="mono upkeep-val gross">+{grossYieldPerMin}g / min</span>
                </div>
                <div className="upkeep-row">
                  <span className="upkeep-label">Empire Upkeep</span>
                  <span className="mono upkeep-val upkeep">-{upkeepPerMin}g / min</span>
                </div>
                <div className="upkeep-divider" />
                <div className="upkeep-row">
                  <span className="upkeep-label" style={{ color: '#fff9f0', fontWeight: 700 }}>Net Income</span>
                  <span className={`mono upkeep-val ${netIncomePerMin >= 0 ? 'net-pos' : 'net-neg'}`}>
                    {netIncomePerMin >= 0 ? '+' : ''}
                    {netIncomePerMin}g / min
                  </span>
                </div>
                <div className="upkeep-row" style={{ marginTop: 2 }}>
                  <span className="upkeep-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Sparkles size={10} color="#f472b6" /> Passive Essence
                  </span>
                  <span className="mono upkeep-val" style={{ color: '#f9a8d4' }}>
                    +{passiveEssencePerMin}E / min
                  </span>
                </div>
                <div className="upkeep-divider" />
                <div className="upkeep-row">
                  <span className="upkeep-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#fde047' }}>
                    <Crown size={10} color="#fbbf24" /> Crown Goal
                  </span>
                  <span className="mono upkeep-val" style={{ color: '#fde047', fontSize: 10 }}>
                    {CROWN_ESSENCE_TARGET}E or {CROWN_DEEDS_TARGET}D+{CROWN_DEEDS_ESSENCE_TARGET}E
                  </span>
                </div>
                <div className="upkeep-footnote">
                  {myDeeds <= 2
                    ? 'Upkeep is 0g for ≤2 Deeds. Claim Rifts & upgrade Keep/Vault to race for the Crown!'
                    : 'Upkeep scales with 3+ Deeds & army. Claim Rifts & upgrade Keep/Vault for Essence!'}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Pill 3: Unified Assets Pill (Deeds + clickable Relic Vault trigger) */}
        {hasStronghold && (
          <div ref={relicVaultRef} style={{ position: 'relative' }}>
            <div
              className="stat-pill"
              title={`Owned SEP-50 Land Deeds (${myDeeds}/${CROWN_DEEDS_TARGET} for Dominion Crown) & Relic NFTs`}
            >
              <MapPin size={13} color="#2dd4bf" />
              <span style={{ color: '#5eead4' }}>{myDeeds}</span>
              <span className="label">{myDeeds === 1 ? 'Deed' : 'Deeds'}</span>
              <span className="pill-sep">·</span>
              <button
                type="button"
                className={`relics-pill-trigger ${showRelicVault ? 'active' : ''}`}
                onClick={() => {
                  setShowRelicVault((v) => !v);
                  setShowShardPop(false);
                  setShowWalletPop(false);
                  setShowDrandPop(false);
                }}
                title="Open Relic Vault & Loadout Popover"
                aria-expanded={showRelicVault}
              >
                <Trophy size={12} color="#c084fc" />
                <span style={{ color: '#d8b4fe' }}>{myRelics}</span>
                <span className="label">{myRelics === 1 ? 'Relic' : 'Relics'}</span>
                <ChevronDown size={10} color="#c4b5fd" />
              </button>
            </div>

          {showRelicVault && (
            <div className="game-panel relic-vault-popover" role="dialog" aria-label="Relic Vault">
              <div className="relic-vault-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                  <img
                    src={LOOT_CHEST_SPRITE}
                    alt="Relic Vault"
                    className="pixel-art"
                    style={{ width: 26, height: 26, flexShrink: 0, filter: 'drop-shadow(0 2px 0 #0e0a20)' }}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div className="font-display" style={{ fontSize: 13.5, fontWeight: 700, color: '#fef08a', lineHeight: 1.1 }}>
                      Relic Vault ({myRelics})
                    </div>
                    <div style={{ fontSize: 9.5, color: '#c4b5fd' }}>
                      {targetKeepTile
                        ? `Equip target: Keep (${targetKeepTile.q},${targetKeepTile.r})`
                        : 'Claim a Keep to equip SEP-50 Relics'}
                    </div>
                  </div>
                </div>
                <span className="badge" style={{ background: '#581c87', color: '#e9d5ff', fontSize: 9.5, padding: '1px 6px' }}>
                  SEP-50
                </span>
              </div>

              {myRelicsList.length > 0 ? (
                <div className="relic-vault-list">
                  {myRelicsList.map((rel) => {
                    const rarity = getRelicRarity(rel);
                    const equippedTile = snapshot?.tiles.find((t) => t.equippedRelicId === rel.tokenId) ?? null;
                    const isEquippedOnTarget = Boolean(
                      targetKeepTile && targetKeepTile.equippedRelicId === rel.tokenId,
                    );
                    const isEmpowered = /empowered/i.test(rel.bonusText);
                    return (
                      <div key={rel.tokenId} className={`relic-vault-item ${isEquippedOnTarget ? 'equipped' : ''}`}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                          <div className="relic-vault-sprite-box" style={{ borderColor: rarity.border }}>
                            <img src={RELIC_ICONS[rel.kind]} alt={rel.name} className="relic-icon" />
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                              <span className="font-display" style={{ fontSize: 12, fontWeight: 700, color: '#fff9f0' }}>
                                {rel.name}
                              </span>
                              <span className="mono" style={{ fontSize: 9.5, color: '#94a3b8' }}>
                                #{rel.tokenId}
                              </span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 3, flexWrap: 'wrap' }}>
                              <span
                                className="badge"
                                style={{
                                  background: rarity.bg,
                                  color: rarity.color,
                                  borderColor: rarity.border,
                                  fontSize: 8.5,
                                  padding: '0 5px',
                                }}
                              >
                                {rarity.label}
                              </span>
                              {isEmpowered && (
                                <span
                                  className="badge"
                                  style={{
                                    background: '#9d174d',
                                    color: '#fbcfe8',
                                    borderColor: '#f472b6',
                                    fontSize: 8.5,
                                    padding: '0 5px',
                                  }}
                                >
                                  Empowered
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 10.5, color: '#d8b4fe', marginTop: 3, lineHeight: 1.25 }}>
                              {rel.bonusText}
                            </div>
                          </div>
                        </div>

                        <div className="relic-vault-actions">
                          {equippedTile ? (
                            <button
                              type="button"
                              className="relic-equipped-chip"
                              onClick={() => {
                                onFocusTile?.(equippedTile.q, equippedTile.r);
                                setShowRelicVault(false);
                              }}
                              title={`Jump to Keep (${equippedTile.q},${equippedTile.r})`}
                            >
                              <ShieldCheck size={10} color="#5eead4" />
                              <span>Equipped on ({equippedTile.q},{equippedTile.r})</span>
                            </button>
                          ) : (
                            <span style={{ fontSize: 9.5, color: '#94a3b8' }}>In Vault (unequipped)</span>
                          )}

                          {targetKeepTile && onEquipRelic && (
                            <button
                              type="button"
                              className={`btn-chunky btn-sm ${isEquippedOnTarget ? 'btn-mint' : 'btn-gold'}`}
                              style={{ padding: '3px 8px', fontSize: 10 }}
                              disabled={busy || isEquippedOnTarget}
                              onClick={() => {
                                void onEquipRelic(targetKeepTile.q, targetKeepTile.r, rel.tokenId);
                              }}
                            >
                              {isEquippedOnTarget
                                ? 'Active Here'
                                : `Equip (${targetKeepTile.q},${targetKeepTile.r})`}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <div style={{ fontSize: 11, color: '#cbd5e1', lineHeight: 1.35 }}>
                    No Relics yet — raid a Rift and hit <b>Extract Loot Chest</b> to earn SEP-50 Relics!
                  </div>
                  <div className="relic-vault-pool-grid">
                    {RELIC_CATALOG.map((cat) => {
                      const rarity = getRelicRarity(cat);
                      return (
                        <div key={cat.kind} className="relic-vault-pool-card">
                          <img src={RELIC_ICONS[cat.kind]} alt={cat.name} className="relic-icon" style={{ width: 24, height: 24 }} />
                          <div style={{ minWidth: 0 }}>
                            <div className="font-display" style={{ fontSize: 10.5, fontWeight: 700, color: rarity.color, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {cat.name}
                            </div>
                            <div style={{ fontSize: 9, color: '#cbd5e1', lineHeight: 1.2 }}>{cat.bonusText}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
          </div>
        )}

        {/* Pill 4: Unified World Pulse Pill (drand # + Cataclysm icon & short name + clickable popover) */}
        <div ref={drandPopRef} style={{ position: 'relative', flexShrink: 0 }}>
          <button
            type="button"
            className={`stat-pill ${snapshot?.activeCataclysm ? 'cataclysm-pill' : ''}`}
            style={{
              cursor: 'pointer',
              border: showDrandPop ? '1.5px solid #38bdf8' : undefined,
              flexShrink: 0,
            }}
            onClick={() => {
              setShowDrandPop((v) => !v);
              setShowShardPop(false);
              setShowWalletPop(false);
              setShowRelicVault(false);
            }}
            aria-expanded={showDrandPop}
            title={
              snapshot
                ? `drand #${snapshot.latestDrand.round} (${snapshot.latestDrand.source})${
                    snapshot.activeCataclysm
                      ? ` · ${snapshot.activeCataclysm.name}: ${snapshot.activeCataclysm.desc}`
                      : ''
                  } — click for beacon details & on-chain anchor`
                : 'drand randomness beacon'
            }
          >
            <Radio size={12} color="#38bdf8" style={{ flexShrink: 0 }} />
            <span className="mono" style={{ fontSize: 11, color: '#7dd3fc', flexShrink: 0 }}>
              #{snapshot?.latestDrand.round ?? '—'}
            </span>
            {snapshot?.activeCataclysm && (
              <>
                <span className="pill-sep cataclysm-label">·</span>
                <img
                  src={CATACLYSM_ICONS[snapshot.activeCataclysm.kind]}
                  alt={snapshot.activeCataclysm.name}
                  className="pixel-art"
                  style={{ width: 16, height: 16, flexShrink: 0, filter: 'drop-shadow(0 1px 0 #0e0a20)' }}
                />
                <span
                  className="cataclysm-label"
                  style={{
                    color: '#fbcfe8',
                    fontSize: 11,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {CATACLYSM_SHORT[snapshot.activeCataclysm.kind]}
                </span>
              </>
            )}
          </button>

          {showDrandPop && (
            <div
              className="game-panel"
              role="dialog"
              aria-label="drand Randomness Beacon"
              style={{
                position: 'absolute',
                right: 48,
                top: 'calc(100% + 8px)',
                width: 268,
                padding: 11,
                zIndex: 60,
                whiteSpace: 'normal',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span className="font-display" style={{ fontSize: 12.5, fontWeight: 700, color: '#7dd3fc', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Radio size={13} color="#38bdf8" />
                  <span>drand BLS12-381 Beacon</span>
                </span>
                <span className="badge mono" style={{ fontSize: 9, padding: '1px 5px', background: '#0c4a6e', color: '#bae6fd' }}>
                  {snapshot?.latestDrand.source === 'drand-quicknet' ? 'Quicknet' : 'Local BLS'}
                </span>
              </div>

              {snapshot ? (
                <>
                  <div
                    className="game-card mono"
                    style={{
                      padding: '6px 8px',
                      fontSize: 10,
                      color: '#cbd5e1',
                      background: 'rgba(10,7,24,0.72)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: '#94a3b8' }}>Round</span>
                      <span style={{ color: '#7dd3fc', fontWeight: 700 }}>#{snapshot.latestDrand.round}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ color: '#94a3b8' }}>Signature</span>
                      <span style={{ color: '#e2e8f0' }}>
                        {snapshot.latestDrand.signature
                          ? `${snapshot.latestDrand.signature.slice(0, 10)}…${snapshot.latestDrand.signature.slice(-6)}`
                          : '—'}
                      </span>
                    </div>
                  </div>

                  {snapshot.activeCataclysm && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '5px 7px',
                        borderRadius: 8,
                        background: 'rgba(157, 23, 77, 0.22)',
                        border: '1px solid rgba(244, 114, 182, 0.45)',
                        fontSize: 10.5,
                        color: '#fbcfe8',
                      }}
                    >
                      <img
                        src={CATACLYSM_ICONS[snapshot.activeCataclysm.kind]}
                        alt={snapshot.activeCataclysm.name}
                        className="pixel-art"
                        style={{ width: 18, height: 18, flexShrink: 0 }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, color: '#fef08a' }}>{snapshot.activeCataclysm.name}</div>
                        <div style={{ fontSize: 9.5, color: '#e2e8f0', lineHeight: 1.25 }}>
                          {snapshot.activeCataclysm.desc}
                        </div>
                      </div>
                    </div>
                  )}

                  {onChainMode && onAnchorDrandPulse && (
                    testnetXlmBalance !== null && Number(testnetXlmBalance) > 0 ? (
                      <button
                        type="button"
                        className="btn-chunky btn-sky btn-sm"
                        style={{ width: '100%', fontSize: 11, padding: '6px 9px' }}
                        disabled={anchoringDrand || busy}
                        onClick={() => {
                          onAnchorDrandPulse();
                        }}
                      >
                        {anchoringDrand ? (
                          <RefreshCw size={12} className="spin-slow" />
                        ) : (
                          <ShieldCheck size={12} />
                        )}
                        {anchoringDrand ? 'Anchoring Pulse…' : 'Anchor drand Pulse'}
                      </button>
                    ) : (
                      <div style={{ fontSize: 9.5, color: '#fde68a', textAlign: 'center' }}>
                        Fund your Testnet wallet to anchor drand pulses on rift_oracle.
                      </div>
                    )
                  )}
                </>
              ) : (
                <div style={{ fontSize: 10.5, color: '#94a3b8' }}>Waiting for live beacon pulse…</div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right Group: Pill 5 (Auto + Mute toggles) & Pill 6 (Compact Wallet Pill) */}
      <div className="hud-right-group" ref={walletPopRef}>
        <button
          className={`auto-reveal-pill ${autoReveal ? 'on' : ''}`}
          onClick={onToggleAutoReveal}
          title={
            autoReveal
              ? 'Auto-Reveal ON: arriving marches auto-strike & reinforce (separate from bottom Auto-Scan fog explorer).'
              : 'Auto-Reveal OFF: reveal arriving marches manually (separate from bottom Auto-Scan fog explorer).'
          }
        >
          <Zap size={12} />
          <span>Auto-Reveal</span>
        </button>

        <button
          className="btn-chunky btn-slate btn-sm mute-icon-btn"
          onClick={onToggleMute}
          title={sfxMuted ? 'Unmute 8-bit Sound FX' : 'Mute 8-bit Sound FX'}
          aria-label={sfxMuted ? 'Unmute sound' : 'Mute sound'}
        >
          {sfxMuted ? <VolumeX size={14} color="#94a3b8" /> : <Volume2 size={14} color="#5eead4" />}
        </button>

        <button
          className={`btn-chunky btn-slate btn-sm mute-icon-btn ${bgmEnabled ? 'bgm-on' : 'bgm-off'}`}
          onClick={onToggleBgm}
          title={bgmEnabled ? 'Pause Cozy Chiptune BGM' : 'Play Cozy Chiptune BGM'}
          aria-label={bgmEnabled ? 'Pause background music' : 'Play background music'}
          aria-pressed={bgmEnabled}
        >
          <Music size={14} color={bgmEnabled ? '#fde047' : '#94a3b8'} />
        </button>

        {onOpenGuide && (
          <button
            className="btn-chunky btn-slate btn-sm mute-icon-btn"
            onClick={onOpenGuide}
            title="Field Guide: Quick Rules, RPS Counters & Controls (?)"
            aria-label="Open Field Guide"
          >
            <HelpCircle size={14} color="#fde047" />
          </button>
        )}

        {!wallet ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
            <button
              className="btn-chunky btn-gold btn-sm"
              style={{ padding: '5px 9px', fontSize: 11.5 }}
              onClick={onQuickPlay}
              disabled={busy}
            >
              <KeyRound size={12} /> Play
            </button>
            <button
              className="btn-chunky btn-purple btn-sm"
              style={{ padding: '5px 8px' }}
              onClick={onConnectFreighter}
              disabled={busy}
              title={freighterAvailable ? 'Connect Freighter or Varial Wallet' : 'Install Freighter/Varial or use Quick Play'}
            >
              <Wallet size={13} />
            </button>
          </div>
        ) : (
          <div style={{ position: 'relative', flexShrink: 0 }}>
            <button
              className={`wallet-pill ${onChainMode ? 'onchain-active' : ''}`}
              onClick={() => {
                const opening = !showWalletPop;
                setShowWalletPop(opening);
                setShowShardPop(false);
                setShowRelicVault(false);
                setShowDrandPop(false);
                if (opening) onRefreshTestnetBalance();
              }}
              style={{ borderColor: onChainMode ? '#22d3ee' : wallet.color }}
              title={`${me?.callsign || wallet.callsign} (${shortAddress(wallet.address)})${onChainMode ? ' · On-Chain Testnet Mode ON' : ''}`}
            >
              <span
                className="wallet-dot"
                style={{ background: wallet.color }}
              />
              <span className="wallet-name">{me?.callsign || wallet.callsign}</span>
              {onChainMode && (
                <span className="wallet-onchain-chip" title="Anchoring actions live on Stellar Testnet">
                  <span className="wallet-onchain-dot" />
                  ON-CHAIN
                </span>
              )}
            </button>

            {showWalletPop && (
              <div
                className="game-panel wallet-popover"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 'calc(100% + 8px)',
                  width: 312,
                  maxHeight: '78vh',
                  overflowY: 'auto',
                  padding: 12,
                  zIndex: 60,
                  whiteSpace: 'normal',
                }}
              >
                <div style={{ fontSize: 11, color: '#b8b0d8', fontWeight: 700, textTransform: 'uppercase' }}>
                  Stellar {wallet.mode === 'freighter' ? 'Freighter / Varial' : 'Ed25519 Quick Play'} Wallet
                </div>
                <div
                  className="mono"
                  style={{
                    marginTop: 6,
                    fontSize: 10,
                    wordBreak: 'break-all',
                    background: 'rgba(10,7,24,0.75)',
                    padding: 7,
                    borderRadius: 8,
                    color: '#5eead4',
                  }}
                >
                  {wallet.address}
                </div>

                {/* On-Chain Stellar Testnet Mode + XLM/GLD Balances + SEP-50 Deeds Shelf */}
                <div className={`onchain-panel ${onChainMode ? 'active' : ''}`}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="font-display" style={{ fontSize: 12, fontWeight: 700, color: onChainMode ? '#67e8f9' : '#e2e8f0', display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span className={`onchain-status-dot ${onChainMode ? 'on' : ''}`} />
                        <span>On-Chain Testnet Mode</span>
                      </div>
                      <div style={{ fontSize: 9.5, color: '#94a3b8', marginTop: 1 }}>
                        Auto-anchor ZK proofs, Keeps &amp; Relics
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={onChainMode}
                      aria-label="Toggle On-Chain Testnet Mode"
                      className={`toggle-switch ${onChainMode ? 'on' : ''}`}
                      onClick={onToggleOnChainMode}
                    >
                      <span className="toggle-knob" />
                    </button>
                  </div>

                  {/* Side-by-side Testnet XLM & SEP-41 GLD balance */}
                  <div className="onchain-balance-row">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                      <span style={{ fontSize: 9, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                        Testnet XLM · SEP-41 GLD
                      </span>
                      <span
                        className="mono"
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: testnetXlmBalance && Number(testnetXlmBalance) > 0 ? '#67e8f9' : '#fde68a',
                        }}
                      >
                        {testnetBalanceLoading
                          ? 'Loading balances…'
                          : testnetXlmBalance !== null
                            ? `${Number(testnetXlmBalance).toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM · ${
                                testnetGldBalance !== null
                                  ? `${Number(testnetGldBalance).toLocaleString(undefined, { maximumFractionDigits: 1 })} GLD`
                                  : '— GLD'
                              }`
                            : 'Not funded'}
                      </span>
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="onchain-mini-icon-btn"
                        disabled={testnetBalanceLoading}
                        onClick={onRefreshTestnetBalance}
                        title="Refresh Testnet XLM, GLD & SEP-50 NFT balances"
                        aria-label="Refresh Testnet balances"
                      >
                        <RefreshCw size={10} className={testnetBalanceLoading ? 'spin-slow' : ''} />
                      </button>
                      <a
                        href={`https://stellar.expert/explorer/testnet/account/${wallet.address}`}
                        target="_blank"
                        rel="noreferrer"
                        className="onchain-mini-icon-btn"
                        title="View account on Stellar Expert Testnet"
                        aria-label="View account on Stellar Expert Testnet"
                      >
                        <ExternalLink size={10} />
                      </a>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn-chunky btn-sky btn-sm"
                    style={{ width: '100%', fontSize: 11, padding: '6px 10px' }}
                    disabled={fundingTestnet || busy}
                    onClick={onFundTestnet}
                  >
                    <Droplets size={13} />
                    {fundingTestnet
                      ? 'Funding XLM + GLD…'
                      : 'Fund Testnet (10k XLM + 500 GLD)'}
                  </button>

                  {/* Verified On-Chain SEP-50 Deeds Shelf */}
                  <div className="onchain-nft-shelf">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 9.5, fontWeight: 700, color: '#99f6e4', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <ShieldCheck size={11} color="#2dd4bf" />
                        On-Chain SEP-50 Deeds
                      </span>
                      <a
                        href={`https://stellar.expert/explorer/testnet/contract/${realmAssetsContractId}`}
                        target="_blank"
                        rel="noreferrer"
                        className="mono testnet-contract-link"
                        style={{ fontSize: 9 }}
                        title="Inspect realm_assets SEP-50 NFT contract on Stellar Expert"
                      >
                        <span>
                          {testnetNftBalance !== null ? `${testnetNftBalance} NFT${testnetNftBalance === 1 ? '' : 's'}` : `${testnetOnChainDeeds.length} verified`}
                        </span>
                        <ExternalLink size={9} />
                      </a>
                    </div>
                    {testnetOnChainDeeds.length > 0 ? (
                      <div className="onchain-deeds-badges">
                        {testnetOnChainDeeds.map((deed) => (
                          <a
                            key={`${deed.realmId}-${deed.tokenId}`}
                            href={`https://stellar.expert/explorer/testnet/contract/${realmAssetsContractId}`}
                            target="_blank"
                            rel="noreferrer"
                            className="onchain-deed-chip mono"
                            title={`Verified SEP-50 Deed #${deed.tokenId} at (${deed.q},${deed.r}) on Shard ${deed.realmId}`}
                          >
                            <span>Deed #{deed.tokenId} ({deed.q},{deed.r})</span>
                            <ExternalLink size={8.5} />
                          </a>
                        ))}
                      </div>
                    ) : (
                      <div style={{ fontSize: 9.5, color: '#94a3b8' }}>
                        {testnetBalanceLoading
                          ? 'Checking realm_assets owner_of…'
                          : 'No verified Testnet Deeds on this shard yet. Fund & enable On-Chain Mode to mint!'}
                      </div>
                    )}
                  </div>
                </div>

                {/* Collapsible Backup / Import Key (S...) Section */}
                <div className="key-vault-section">
                  <button
                    type="button"
                    className="key-vault-toggle"
                    onClick={() => {
                      setShowKeySection((v) => !v);
                      setImportError(null);
                    }}
                    aria-expanded={showKeySection}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <KeyRound size={12} color="#fde047" />
                      <span>Backup / Import Key (S...)</span>
                    </span>
                    <ChevronRight
                      size={13}
                      style={{
                        transform: showKeySection ? 'rotate(90deg)' : 'rotate(0deg)',
                        transition: 'transform 140ms ease',
                      }}
                    />
                  </button>

                  {showKeySection && (
                    <div className="key-vault-body">
                      {wallet.secret && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                            <span style={{ fontSize: 9.5, fontWeight: 700, color: '#fde68a' }}>
                              Local Secret Key (Backup)
                            </span>
                            <span style={{ fontSize: 8.5, color: '#fda4af' }}>
                              Testnet only
                            </span>
                          </div>
                          <div className="key-secret-row">
                            <span className="mono key-secret-value">
                              {revealSecret ? wallet.secret : '••••••••••••••••••••••••••••'}
                            </span>
                            <button
                              type="button"
                              className="onchain-mini-icon-btn"
                              onClick={() => setRevealSecret((v) => !v)}
                              title={revealSecret ? 'Hide secret key' : 'Reveal secret key'}
                              aria-label={revealSecret ? 'Hide secret key' : 'Reveal secret key'}
                            >
                              {revealSecret ? <EyeOff size={10} /> : <Eye size={10} />}
                            </button>
                            <button
                              type="button"
                              className="onchain-mini-icon-btn"
                              onClick={() => {
                                if (!wallet.secret) return;
                                void navigator.clipboard?.writeText(wallet.secret);
                                setCopiedSecret(true);
                                window.setTimeout(() => setCopiedSecret(false), 1600);
                              }}
                              title="Copy S... secret key"
                              aria-label="Copy secret key"
                            >
                              {copiedSecret ? <Check size={10} color="#6ee7b7" /> : <Copy size={10} />}
                            </button>
                          </div>
                        </div>
                      )}

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span style={{ fontSize: 9.5, fontWeight: 700, color: '#cbd5e1' }}>
                          Import S... Secret
                        </span>
                        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                          <input
                            type={showImportSecret ? 'text' : 'password'}
                            className="game-input mono"
                            style={{ fontSize: 10, padding: '5px 7px' }}
                            placeholder="SB... (56-char Testnet seed)"
                            value={importInput}
                            onChange={(e) => {
                              setImportInput(e.target.value);
                              if (importError) setImportError(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && importInput.trim()) {
                                void handleImportSubmit();
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="onchain-mini-icon-btn"
                            style={{ width: 26, height: 26 }}
                            onClick={() => setShowImportSecret((v) => !v)}
                            title={showImportSecret ? 'Mask input' : 'Show input'}
                            aria-label={showImportSecret ? 'Mask input' : 'Show input'}
                          >
                            {showImportSecret ? <EyeOff size={11} /> : <Eye size={11} />}
                          </button>
                        </div>
                        {importError && (
                          <div style={{ fontSize: 9.5, color: '#fda4af', lineHeight: 1.3 }}>
                            {importError}
                          </div>
                        )}
                        <button
                          type="button"
                          className="btn-chunky btn-gold btn-sm"
                          style={{ width: '100%', fontSize: 10.5, padding: '4px 8px' }}
                          disabled={importingKey || busy || !importInput.trim()}
                          onClick={() => void handleImportSubmit()}
                        >
                          <Upload size={11} />
                          {importingKey ? 'Importing…' : 'Import & Switch Lord'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 6, marginTop: 9 }}>
                  <button
                    className="btn-chunky btn-mint btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      void navigator.clipboard?.writeText(wallet.address);
                      setCopiedPub(true);
                      window.setTimeout(() => setCopiedPub(false), 1400);
                    }}
                  >
                    {copiedPub ? <Check size={12} /> : <Copy size={12} />}
                    {copiedPub ? 'Copied G...' : 'Copy G...'}
                  </button>
                  <button
                    className={`btn-chunky btn-sm ${confirmNewLord ? 'btn-pink' : 'btn-gold'}`}
                    style={{ flex: 1 }}
                    onClick={() => {
                      if (!confirmNewLord) {
                        setConfirmNewLord(true);
                        if (confirmNewLordTimerRef.current !== null) {
                          window.clearTimeout(confirmNewLordTimerRef.current);
                        }
                        confirmNewLordTimerRef.current = window.setTimeout(() => {
                          setConfirmNewLord(false);
                          confirmNewLordTimerRef.current = null;
                        }, 6000);
                        return;
                      }
                      if (confirmNewLordTimerRef.current !== null) {
                        window.clearTimeout(confirmNewLordTimerRef.current);
                        confirmNewLordTimerRef.current = null;
                      }
                      setConfirmNewLord(false);
                      setShowWalletPop(false);
                      onQuickPlay();
                    }}
                    title={confirmNewLord ? 'Click again to replace your local Lord keypair' : 'Create a brand new local Lord wallet'}
                  >
                    <RefreshCw size={12} /> {confirmNewLord ? 'Confirm' : 'New Lord'}
                  </button>
                </div>
                {confirmNewLord && (
                  <div
                    role="alert"
                    style={{
                      marginTop: 6,
                      padding: '5px 8px',
                      borderRadius: 8,
                      background: 'rgba(159, 18, 57, 0.34)',
                      border: '1px solid rgba(251, 113, 133, 0.65)',
                      color: '#fecdd3',
                      fontSize: 10,
                      lineHeight: 1.3,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span>Wipe local Lord? Backup S... key first</span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        onClick={() => {
                          setShowKeySection(true);
                          setRevealSecret(true);
                        }}
                        style={{
                          background: 'rgba(255,255,255,0.12)',
                          border: '1px solid rgba(255,255,255,0.22)',
                          borderRadius: 5,
                          color: '#fef08a',
                          fontSize: 9.5,
                          fontWeight: 700,
                          padding: '2px 5px',
                          cursor: 'pointer',
                        }}
                      >
                        Backup
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (confirmNewLordTimerRef.current !== null) {
                            window.clearTimeout(confirmNewLordTimerRef.current);
                            confirmNewLordTimerRef.current = null;
                          }
                          setConfirmNewLord(false);
                        }}
                        style={{
                          background: 'rgba(15,23,42,0.45)',
                          border: '1px solid rgba(148,163,184,0.35)',
                          borderRadius: 5,
                          color: '#cbd5e1',
                          fontSize: 9.5,
                          fontWeight: 700,
                          padding: '2px 5px',
                          cursor: 'pointer',
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                <button
                  className="btn-chunky btn-purple btn-sm"
                  style={{ width: '100%', marginTop: 6 }}
                  onClick={() => {
                    setShowWalletPop(false);
                    onConnectFreighter();
                  }}
                >
                  <Wallet size={13} /> Connect Freighter / Varial
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
};
