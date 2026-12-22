import React, { useState } from 'react';
import type { RealmSnapshot } from '@hex-and-dagger/game-core';
import {
  Coins,
  KeyRound,
  MapPin,
  Radio,
  RefreshCw,
  Sparkles,
  Trophy,
  Volume2,
  VolumeX,
  Wallet,
} from 'lucide-react';
import { hasFreighterExtension, shortAddress, type WalletIdentity } from '../lib/wallet';
import { CATACLYSM_ICONS, EMBLEM_SPRITE } from '../lib/sprites';

interface HeaderHUDProps {
  snapshot: RealmSnapshot | null;
  wsConnected: boolean;
  wallet: WalletIdentity | null;
  sfxMuted: boolean;
  onToggleMute: () => void;
  onQuickPlay: () => void;
  onConnectFreighter: () => void;
  onOpenWalletMenu?: () => void;
  busy?: boolean;
}

export const HeaderHUD: React.FC<HeaderHUDProps> = ({
  snapshot,
  wsConnected,
  wallet,
  sfxMuted,
  onToggleMute,
  onQuickPlay,
  onConnectFreighter,
  busy,
}) => {
  const [showWalletPop, setShowWalletPop] = useState(false);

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

  return (
    <header className="game-panel hud-header">
      {/* Brand Emblem + Title */}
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

      {/* Right Audio + Wallet Controls */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, position: 'relative' }}>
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
              onClick={() => setShowWalletPop((v) => !v)}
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
