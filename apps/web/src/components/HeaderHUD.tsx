import React, { useEffect, useRef, useState } from 'react';
import type { RealmSnapshot } from '@hex-and-dagger/game-core';
import {
  ChevronDown,
  Coins,
  Globe,
  KeyRound,
  MapPin,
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

interface HeaderHUDProps {
  snapshot: RealmSnapshot | null;
  wsConnected: boolean;
  wallet: WalletIdentity | null;
  sfxMuted: boolean;
  onToggleMute: () => void;
  onQuickPlay: () => void;
  onConnectFreighter: () => void;
  onOpenWalletMenu?: () => void;
  realms: RealmSummary[];
  activeRealmId: number;
  onSwitchRealm: (realmId: number) => void;
  onSpawnRealm: (name?: string, highStakes?: boolean) => Promise<void>;
  autoReveal: boolean;
  onToggleAutoReveal: () => void;
  busy?: boolean;
}

function compactShardLabel(name: string, realmId: number): string {
  const m = name.match(/^(Shard\s+[IVX0-9]+)/i);
  if (m) return m[1];
  return name.length > 16 ? `${name.slice(0, 15)}…` : name || `Shard #${realmId}`;
}

export const HeaderHUD: React.FC<HeaderHUDProps> = ({
  snapshot,
  wsConnected,
  wallet,
  sfxMuted,
  onToggleMute,
  onQuickPlay,
  onConnectFreighter,
  realms,
  activeRealmId,
  onSwitchRealm,
  onSpawnRealm,
  autoReveal,
  onToggleAutoReveal,
  busy,
}) => {
  const [showWalletPop, setShowWalletPop] = useState(false);
  const [showShardPop, setShowShardPop] = useState(false);
  const [spawnHighStakes, setSpawnHighStakes] = useState(false);
  const [spawningShard, setSpawningShard] = useState(false);
  const shardPopRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showShardPop) return;
    const onDocDown = (e: MouseEvent) => {
      if (shardPopRef.current && !shardPopRef.current.contains(e.target as Node)) {
        setShowShardPop(false);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, [showShardPop]);

  const me = wallet && snapshot ? snapshot.lords[wallet.address] : null;
  const myDeeds =
    wallet && snapshot
      ? snapshot.tiles.filter((t) => t.owner === wallet.address).length
      : 0;
  const myRelics =
    wallet && snapshot
      ? snapshot.relics.filter((r) => r.owner === wallet.address).length
      : 0;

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
    <header className="game-panel hud-header">
      {/* Brand Emblem + Title + Shard Switcher Pill */}
      <div className="brand-group">
        <img src={EMBLEM_SPRITE} alt="HEX & DAGGER Emblem" className="brand-emblem" />
        <div>
          <div className="brand-title">HEX &amp; DAGGER</div>
          <div className="brand-sub" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: 99,
                background: wsConnected ? '#4ade80' : '#fbbf24',
                boxShadow: wsConnected ? '0 0 8px #4ade80' : 'none',
                display: 'inline-block',
              }}
            />
            {wsConnected ? 'LIVE STELLAR REALM' : 'CONNECTING…'}
          </div>
        </div>

        {/* Multi-Shard Switcher Pill */}
        <div ref={shardPopRef} style={{ position: 'relative', marginLeft: 4 }}>
          <button
            className="shard-pill"
            onClick={() => {
              setShowShardPop((v) => !v);
              setShowWalletPop(false);
            }}
            title={activeSummary ? `${activeSummary.name} (${activeSummary.gridSize}×${activeSummary.gridSize})` : 'Switch Continent Shard'}
          >
            <Globe size={13} color="#d8b4fe" />
            <span>
              {activeSummary ? compactShardLabel(activeSummary.name, activeSummary.realmId) : `Shard ${activeRealmId}`}
            </span>
            <span
              style={{
                padding: '1px 5px',
                borderRadius: 99,
                background: 'rgba(14,10,32,0.75)',
                color: '#5eead4',
                fontSize: 9.5,
              }}
            >
              {activeSummary?.gridSize ?? snapshot?.gridSize ?? 16}×{activeSummary?.gridSize ?? snapshot?.gridSize ?? 16}
            </span>
            <ChevronDown size={13} color="#c4b5fd" />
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

      {/* Resource & Protocol Pills */}
      <div className="hud-pills">
        <div className="stat-pill" title="SEP-41 RealmGold Balance">
          <Coins size={15} color="#fbbf24" />
          <span style={{ color: '#fde047' }}>{me ? Math.floor(me.gold) : '—'}</span>
          <span className="label">Gold</span>
        </div>

        <div className="stat-pill" title="Rift Essence Score">
          <Sparkles size={15} color="#f472b6" />
          <span style={{ color: '#f9a8d4' }}>{me ? Math.floor(me.essence) : '—'}</span>
          <span className="label">Essence</span>
        </div>

        <div className="stat-pill" title="Owned SEP-50 Land Deeds">
          <MapPin size={14} color="#2dd4bf" />
          <span style={{ color: '#5eead4' }}>{myDeeds}</span>
          <span className="label">Deeds</span>
        </div>

        <div className="stat-pill" title="Owned SEP-50 Relic NFTs">
          <Trophy size={14} color="#c084fc" />
          <span style={{ color: '#d8b4fe' }}>{myRelics}</span>
          <span className="label">Relics</span>
        </div>

        <div
          className="stat-pill"
          title={
            snapshot
              ? `drand quicknet (${snapshot.latestDrand.source}) — ${snapshot.latestDrand.randomness.slice(0, 16)}…`
              : 'drand randomness beacon'
          }
        >
          <Radio size={14} color="#38bdf8" />
          <span className="mono" style={{ fontSize: 12, color: '#7dd3fc' }}>
            #{snapshot?.latestDrand.round ?? '—'}
          </span>
          <span className="label">drand</span>
        </div>

        {snapshot?.activeCataclysm && (
          <div
            className="stat-pill cataclysm-pill"
            title={snapshot.activeCataclysm.desc}
          >
            <img
              src={CATACLYSM_ICONS[snapshot.activeCataclysm.kind]}
              alt={snapshot.activeCataclysm.name}
              className="pixel-art"
              style={{ width: 20, height: 20, flexShrink: 0, filter: 'drop-shadow(0 1.5px 0 #0e0a20)' }}
            />
            <span style={{ color: '#fbcfe8' }}>{snapshot.activeCataclysm.name}</span>
          </div>
        )}
      </div>

      {/* Right Auto-Reveal + Audio + Wallet Controls */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, position: 'relative' }}>
        <button
          className={`auto-reveal-pill ${autoReveal ? 'on' : ''}`}
          onClick={onToggleAutoReveal}
          title={
            autoReveal
              ? 'Auto-Reveal ON: Marches automatically reveal & strike/reinforce the instant they arrive!'
              : 'Auto-Reveal OFF: Click manually when your stealth march reaches its ETA.'
          }
        >
          <Zap size={13} />
          <span>Auto-Reveal {autoReveal ? 'ON' : 'OFF'}</span>
        </button>

        <button
          className="btn-chunky btn-slate btn-sm"
          onClick={onToggleMute}
          title={sfxMuted ? 'Unmute 8-bit Sound FX' : 'Mute 8-bit Sound FX'}
          style={{ padding: '7px 9px' }}
        >
          {sfxMuted ? <VolumeX size={15} color="#94a3b8" /> : <Volume2 size={15} color="#5eead4" />}
        </button>

        {!wallet ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className="btn-chunky btn-gold btn-sm"
              onClick={onQuickPlay}
              disabled={busy}
            >
              <KeyRound size={14} /> Quick Play
            </button>
            <button
              className="btn-chunky btn-purple btn-sm"
              onClick={onConnectFreighter}
              disabled={busy}
              title={freighterAvailable ? 'Connect Freighter Stellar Wallet' : 'Install Freighter or use Quick Play'}
            >
              <Wallet size={14} /> Freighter
            </button>
          </div>
        ) : (
          <div style={{ position: 'relative' }}>
            <button
              className="btn-chunky btn-slate btn-sm"
              onClick={() => {
                setShowWalletPop((v) => !v);
                setShowShardPop(false);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                padding: '6px 11px',
                borderColor: wallet.color,
              }}
            >
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 99,
                  background: wallet.color,
                  border: '1.5px solid #0e0a20',
                }}
              />
              <span>{me?.callsign || wallet.callsign}</span>
              <span className="mono" style={{ fontSize: 10.5, color: '#c4b5fd' }}>
                {shortAddress(wallet.address)}
              </span>
            </button>

            {showWalletPop && (
              <div
                className="game-panel"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 'calc(100% + 8px)',
                  width: 270,
                  padding: 12,
                  zIndex: 60,
                }}
              >
                <div style={{ fontSize: 11, color: '#b8b0d8', fontWeight: 700, textTransform: 'uppercase' }}>
                  Stellar {wallet.mode === 'freighter' ? 'Freighter' : 'Ed25519 Quick Play'} Wallet
                </div>
                <div
                  className="mono"
                  style={{
                    marginTop: 6,
                    fontSize: 11,
                    wordBreak: 'break-all',
                    background: 'rgba(10,7,24,0.75)',
                    padding: 8,
                    borderRadius: 8,
                    color: '#5eead4',
                  }}
                >
                  {wallet.address}
                </div>
                <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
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
