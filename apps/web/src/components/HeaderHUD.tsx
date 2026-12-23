import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CataclysmEvent, LordProfile, RealmSnapshot } from '@hex-and-dagger/game-core';
import {
  ChevronDown,
  Coins,
  Droplets,
  ExternalLink,
  Globe,
  HelpCircle,
  Info,
  KeyRound,
  MapPin,
  Music,
  Plus,
  Radio,
  RefreshCw,
  Sparkles,
  Trophy,
  Users,
  Volume2,
  VolumeX,
  Wallet,
  Zap,
} from 'lucide-react';
import { hasFreighterExtension, shortAddress, type WalletIdentity } from '../lib/wallet';
import { CATACLYSM_ICONS, EMBLEM_SPRITE } from '../lib/sprites';
import type { RealmSummary } from '../lib/api';

type ExtendedLordProfile = LordProfile & {
  upkeepPerMin?: number;
  grossYieldPerMin?: number;
  netIncomePerMin?: number;
};

interface HeaderHUDProps {
  snapshot: RealmSnapshot | null;
  wsConnected: boolean;
  wallet: WalletIdentity | null;
  sfxMuted: boolean;
  onToggleMute: () => void;
  bgmEnabled: boolean;
  onToggleBgm: () => void;
  onOpenGuide?: () => void;
  onQuickPlay: () => void;
  onConnectFreighter: () => void;
  onHarvestAll: () => void;
  onOpenWalletMenu?: () => void;
  realms: RealmSummary[];
  activeRealmId: number;
  onSwitchRealm: (realmId: number) => void;
  onSpawnRealm: (name?: string, highStakes?: boolean) => Promise<void>;
  autoReveal: boolean;
  onToggleAutoReveal: () => void;
  onChainMode: boolean;
  onToggleOnChainMode: () => void;
  testnetXlmBalance: string | null;
  testnetBalanceLoading: boolean;
  fundingTestnet: boolean;
  onFundTestnet: () => void;
  onRefreshTestnetBalance: () => void;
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
  wallet,
  sfxMuted,
  onToggleMute,
  bgmEnabled,
  onToggleBgm,
  onOpenGuide,
  onQuickPlay,
  onConnectFreighter,
  onHarvestAll,
  realms,
  activeRealmId,
  onSwitchRealm,
  onSpawnRealm,
  autoReveal,
  onToggleAutoReveal,
  onChainMode,
  onToggleOnChainMode,
  testnetXlmBalance,
  testnetBalanceLoading,
  fundingTestnet,
  onFundTestnet,
  onRefreshTestnetBalance,
  nowMs,
  busy,
}) => {
  const [showWalletPop, setShowWalletPop] = useState(false);
  const [showShardPop, setShowShardPop] = useState(false);
  const [showUpkeepHover, setShowUpkeepHover] = useState(false);
  const [showUpkeepPinned, setShowUpkeepPinned] = useState(false);
  const [spawnHighStakes, setSpawnHighStakes] = useState(false);
  const [spawningShard, setSpawningShard] = useState(false);
  const shardPopRef = useRef<HTMLDivElement | null>(null);
  const walletPopRef = useRef<HTMLDivElement | null>(null);
  const upkeepRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showShardPop && !showWalletPop && !showUpkeepPinned) return;
    const onDocDown = (e: MouseEvent) => {
      if (shardPopRef.current && !shardPopRef.current.contains(e.target as Node)) {
        setShowShardPop(false);
      }
      if (walletPopRef.current && !walletPopRef.current.contains(e.target as Node)) {
        setShowWalletPop(false);
      }
      if (upkeepRef.current && !upkeepRef.current.contains(e.target as Node)) {
        setShowUpkeepPinned(false);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, [showShardPop, showWalletPop, showUpkeepPinned]);

  const me = (wallet && snapshot ? snapshot.lords[wallet.address] : null) as ExtendedLordProfile | null;
  const myTiles = useMemo(
    () => (wallet && snapshot ? snapshot.tiles.filter((t) => t.owner === wallet.address) : []),
    [wallet, snapshot],
  );
  const myDeeds = myTiles.length;
  const myRelics = useMemo(
    () => (wallet && snapshot ? snapshot.relics.filter((r) => r.owner === wallet.address).length : 0),
    [wallet, snapshot],
  );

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
      await onSpawnRealm(undefined, spawnHighStakes);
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
            }}
            title={activeSummary ? `${activeSummary.name} (${activeSummary.gridSize}×${activeSummary.gridSize})` : 'Switch Continent Shard'}
          >
            <Globe size={12} color="#d8b4fe" />
            <span>
              {activeSummary ? compactShardLabel(activeSummary.name, activeSummary.realmId) : `Shard ${activeRealmId}`}
            </span>
            <span className="shard-size-tag">
              {activeSummary?.gridSize ?? snapshot?.gridSize ?? 16}×{activeSummary?.gridSize ?? snapshot?.gridSize ?? 16}
            </span>
            <ChevronDown size={12} color="#c4b5fd" />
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
                        <span className="font-display" style={{ fontSize: 12.5, fontWeight: 700, color: isActive ? '#5eead4' : '#f3e8ff' }}>
                          {r.name}
                        </span>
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
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          <Users size={11} color="#7dd3fc" /> {r.lordCount}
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
                    className={`btn-chunky btn-sm ${!spawnHighStakes ? 'btn-mint' : 'btn-slate'}`}
                    style={{ flex: 1, fontSize: 10.5, padding: '4px 6px' }}
                    onClick={() => setSpawnHighStakes(false)}
                  >
                    Standard 2×
                  </button>
                  <button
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
                  disabled={spawningShard || busy || displayedRealms.length >= 8}
                  onClick={handleSpawnClick}
                >
                  <Plus size={13} />
                  {spawningShard
                    ? 'Spawning 16×16 Shard…'
                    : displayedRealms.length >= 8
                      ? 'Max 8 Shards Active'
                      : 'Spawn Frontier Shard'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Center Unified Resource & World Pulse Pills (3 Crisp Pills!) */}
      <div className="hud-pills">
        {/* Pill 2: Unified Treasury Pill (Gold + Essence + Upkeep Tooltip + glowing +Collect button) */}
        <div
          ref={upkeepRef}
          style={{ position: 'relative' }}
          onMouseEnter={() => setShowUpkeepHover(true)}
          onMouseLeave={() => setShowUpkeepHover(false)}
        >
          <div className="stat-pill treasury-pill" title="SEP-41 RealmGold, Rift Essence & Empire Upkeep">
            <Coins size={13} color="#fbbf24" />
            <span style={{ color: '#fde047' }}>{me ? `${Math.floor(me.gold)}g` : '—'}</span>
            <span className="pill-sep">·</span>
            <Sparkles size={12} color="#f472b6" />
            <span style={{ color: '#f9a8d4' }}>{me ? `${Math.floor(me.essence)}e` : '—'}</span>
            <button
              type="button"
              className={`treasury-info-btn ${showUpkeepPinned ? 'active' : ''}`}
              onClick={() => setShowUpkeepPinned((v) => !v)}
              title="Toggle Empire Upkeep breakdown"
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
                  {myDeeds} {myDeeds === 1 ? 'Tile' : 'Tiles'}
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
              <div className="upkeep-footnote">
                {myDeeds <= 2
                  ? 'Upkeep is 0g for ≤2 tiles (scales at 3+ tiles).'
                  : 'Anti-snowball upkeep scales with 3+ tiles & army size.'}
              </div>
            </div>
          )}
        </div>

        {/* Pill 3: Unified Assets Pill (Deeds + Relics) */}
        <div className="stat-pill" title="Owned SEP-50 Land Deeds & Relic NFTs">
          <MapPin size={13} color="#2dd4bf" />
          <span style={{ color: '#5eead4' }}>{myDeeds}</span>
          <span className="label">{myDeeds === 1 ? 'Deed' : 'Deeds'}</span>
          <span className="pill-sep">·</span>
          <Trophy size={12} color="#c084fc" />
          <span style={{ color: '#d8b4fe' }}>{myRelics}</span>
          <span className="label">{myRelics === 1 ? 'Relic' : 'Relics'}</span>
        </div>

        {/* Pill 4: Unified World Pulse Pill (drand # + Cataclysm icon & short name) */}
        <div
          className={`stat-pill ${snapshot?.activeCataclysm ? 'cataclysm-pill' : ''}`}
          title={
            snapshot
              ? `drand #${snapshot.latestDrand.round} (${snapshot.latestDrand.source})${snapshot.activeCataclysm ? ` — ${snapshot.activeCataclysm.name}: ${snapshot.activeCataclysm.desc}` : ''}`
              : 'drand randomness beacon'
          }
        >
          <Radio size={12} color="#38bdf8" />
          <span className="mono" style={{ fontSize: 11, color: '#7dd3fc' }}>
            #{snapshot?.latestDrand.round ?? '—'}
          </span>
          {snapshot?.activeCataclysm && (
            <>
              <span className="pill-sep">·</span>
              <img
                src={CATACLYSM_ICONS[snapshot.activeCataclysm.kind]}
                alt={snapshot.activeCataclysm.name}
                className="pixel-art"
                style={{ width: 17, height: 17, flexShrink: 0, filter: 'drop-shadow(0 1px 0 #0e0a20)' }}
              />
              <span style={{ color: '#fbcfe8', fontSize: 11.5 }}>
                {CATACLYSM_SHORT[snapshot.activeCataclysm.kind]}
              </span>
            </>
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
              ? 'Auto-Strike ON: arriving marches auto-reveal & strike/reinforce!'
              : 'Auto-Strike OFF: click manually when your march arrives.'
          }
        >
          <Zap size={12} />
          <span>Auto</span>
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
              title={freighterAvailable ? 'Connect Freighter Stellar Wallet' : 'Install Freighter or use Quick Play'}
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
                  width: 296,
                  padding: 12,
                  zIndex: 60,
                  whiteSpace: 'normal',
                }}
              >
                <div style={{ fontSize: 11, color: '#b8b0d8', fontWeight: 700, textTransform: 'uppercase' }}>
                  Stellar {wallet.mode === 'freighter' ? 'Freighter' : 'Ed25519 Quick Play'} Wallet
                </div>
                <div
                  className="mono"
                  style={{
                    marginTop: 6,
                    fontSize: 10.5,
                    wordBreak: 'break-all',
                    background: 'rgba(10,7,24,0.75)',
                    padding: 8,
                    borderRadius: 8,
                    color: '#5eead4',
                  }}
                >
                  {wallet.address}
                </div>

                {/* Wave 8: On-Chain Stellar Testnet Mode + Balance + 1-Click Friendbot */}
                <div className={`onchain-panel ${onChainMode ? 'active' : ''}`}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="font-display" style={{ fontSize: 12, fontWeight: 700, color: onChainMode ? '#67e8f9' : '#e2e8f0', display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span className={`onchain-status-dot ${onChainMode ? 'on' : ''}`} />
                        <span>On-Chain Testnet Mode</span>
                      </div>
                      <div style={{ fontSize: 9.5, color: '#94a3b8', marginTop: 1 }}>
                        Auto-anchor ZK proofs &amp; Keeps live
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

                  <div className="onchain-balance-row">
                    <span style={{ fontSize: 10.5, color: '#cbd5e1' }}>Testnet XLM:</span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span className="mono" style={{ fontSize: 11.5, fontWeight: 700, color: testnetXlmBalance && Number(testnetXlmBalance) > 0 ? '#67e8f9' : '#fde68a' }}>
                        {testnetBalanceLoading
                          ? 'Loading…'
                          : testnetXlmBalance !== null
                            ? `${Number(testnetXlmBalance).toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM`
                            : 'Not funded'}
                      </span>
                      <button
                        type="button"
                        className="onchain-mini-icon-btn"
                        disabled={testnetBalanceLoading}
                        onClick={onRefreshTestnetBalance}
                        title="Refresh Testnet XLM balance"
                        aria-label="Refresh Testnet XLM balance"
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
                </div>

                <div style={{ display: 'flex', gap: 6, marginTop: 9 }}>
                  <button
                    className="btn-chunky btn-mint btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      void navigator.clipboard?.writeText(wallet.address);
                      setShowWalletPop(false);
                    }}
                  >
                    Copy G...
                  </button>
                  <button
                    className="btn-chunky btn-gold btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      setShowWalletPop(false);
                      onQuickPlay();
                    }}
                  >
                    <RefreshCw size={12} /> New Lord
                  </button>
                </div>
                <button
                  className="btn-chunky btn-purple btn-sm"
                  style={{ width: '100%', marginTop: 6 }}
                  onClick={() => {
                    setShowWalletPop(false);
                    onConnectFreighter();
                  }}
                >
                  <Wallet size={13} /> Connect Freighter
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
};
