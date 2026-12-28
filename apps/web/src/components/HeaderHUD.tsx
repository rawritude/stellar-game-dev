import React, { useEffect, useMemo, useState } from 'react';
import { type LordProfile, type RealmSnapshot, previewHoldings, type SeasonPace } from '@hex-and-dagger/game-core';
import {
  CalendarDays,
  ChevronDown,
  CircleUser,
  Coins,
  Globe,
  HelpCircle,
  KeyRound,
  MapPin,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { crownGoal, rate, seasonStatus, until } from '../lib/season';
import { type WalletIdentity } from '../lib/wallet';
import { CATACLYSM_ICONS, EMBLEM_SPRITE } from '../lib/sprites';
import type { RealmSummary } from '../lib/api';
import { RelicList } from './RelicList';
import { WalletMenu, type OnChainProps } from './WalletMenu';

const DEFAULT_REALM_ASSETS_TESTNET = 'CDAJ76EJB2N6L4SMHR5KRBXVY2Q7WL5WW4CSPMJU66MCQBTYB2KGKDI7';

type SnapshotWithContracts = RealmSnapshot & {
  deployedContracts?: { contracts?: { realm_assets?: string } } | null;
};

interface HeaderHUDProps extends OnChainProps {
  snapshot: RealmSnapshot | null;
  wsConnected: boolean;
  hasConnectedOnce?: boolean;
  wallet: WalletIdentity | null;
  sfxMuted: boolean;
  onToggleMute: () => void;
  bgmEnabled: boolean;
  onToggleBgm: () => void;
  onOpenGuide: () => void;
  onOpenToday: () => void;
  onQuickPlay: () => void;
  onConnectWallet: () => void;
  /** The connected wallet still has to approve this browser, so nothing can be played yet. */
  walletNeedsSignIn: boolean;
  onSwitchLord: (address: string) => void;
  onImportSecret: (secret: string) => Promise<void>;
  onHarvestAll: () => void;
  realms: RealmSummary[];
  recommendedRealmId?: number;
  activeRealmId: number;
  onSwitchRealm: (realmId: number) => void;
  onSpawnRealm: (name?: string, highStakes?: boolean, gridSize?: 16 | 24, pace?: SeasonPace) => Promise<void>;
  autoReveal: boolean;
  onToggleAutoReveal: () => void;
  selectedCoord?: { q: number; r: number } | null;
  onEquipRelic?: (q: number, r: number, tokenId: number) => Promise<void>;
  onFocusTile?: (q: number, r: number) => void;
  nowMs?: number;
  busy?: boolean;
}

function compactShardLabel(name: string, realmId: number): string {
  const m = name.match(/^(Shard\s+[IVX0-9]+)/i);
  if (m) return m[1];
  return name.length > 14 ? `${name.slice(0, 13)}…` : name || `Shard ${realmId}`;
}

const MenuSwitch: React.FC<{ label: string; note?: string; on: boolean; onToggle: () => void }> = ({
  label,
  note,
  on,
  onToggle,
}) => (
  <div className="menu-row">
    <div style={{ minWidth: 0 }}>
      <div className="menu-label">{label}</div>
      {note && <div className="menu-note">{note}</div>}
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`toggle-switch ${on ? 'on' : ''}`}
      onClick={onToggle}
    >
      <span className="toggle-knob" />
    </button>
  </div>
);

type Menu = 'shards' | 'realm' | 'settings' | 'lord';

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
  onOpenToday,
  onQuickPlay,
  onConnectWallet,
  walletNeedsSignIn,
  onSwitchLord,
  onImportSecret,
  onHarvestAll,
  realms,
  recommendedRealmId,
  activeRealmId,
  onSwitchRealm,
  onSpawnRealm,
  autoReveal,
  onToggleAutoReveal,
  selectedCoord = null,
  onEquipRelic,
  onFocusTile,
  nowMs = Date.now(),
  busy,
  ...onChain
}) => {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [spawnHighStakes, setSpawnHighStakes] = useState(false);
  const [spawnGridSize, setSpawnGridSize] = useState<16 | 24>(16);
  const [spawnPace, setSpawnPace] = useState<SeasonPace>('blitz');
  const [spawningShard, setSpawningShard] = useState(false);
  const closeMenu = () => setMenu(null);
  const toggleMenu = (next: Menu) => setMenu((current) => (current === next ? null : next));

  // Every menu sits in the same wrapper as its button, so a press anywhere else closes it
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.(`[data-menu="${menu}"]`)) setMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMenu(null);
      document.querySelector<HTMLElement>(`[data-menu="${menu}"] > button, [data-menu="${menu}"] > div > button`)?.focus();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  const me: LordProfile | null = (wallet && snapshot?.lords[wallet.address]) || null;
  const myTiles = useMemo(
    () => (wallet && snapshot ? snapshot.tiles.filter((t) => t.owner === wallet.address) : []),
    [wallet, snapshot],
  );
  const myRelics = useMemo(
    () => (wallet && snapshot ? snapshot.relics.filter((r) => r.owner === wallet.address) : []),
    [wallet, snapshot],
  );
  const targetKeepTile =
    myTiles.find((t) => t.q === selectedCoord?.q && t.r === selectedCoord?.r) ??
    myTiles.find((t) => t.isStronghold) ??
    myTiles[0] ??
    null;

  const holdings = useMemo(
    () => (snapshot && wallet ? previewHoldings(snapshot, wallet.address, nowMs) : null),
    [snapshot, wallet, nowMs],
  );
  const accruedGold = holdings?.gold ?? 0;
  const netGoldPerMin = (holdings?.goldPerMin ?? 0) - (holdings?.upkeepPerMin ?? 0);
  const goal = crownGoal(snapshot);
  const season = snapshot ? seasonStatus(snapshot, nowMs) : null;
  const event = snapshot?.activeCataclysm ?? null;
  const essence = Math.floor(me?.essence ?? 0);

  const active = realms.find((r) => r.realmId === activeRealmId);
  const activeName = active?.name ?? snapshot?.name ?? '';
  const callsign = me?.callsign || wallet?.callsign || '';

  const handleSpawnClick = async () => {
    setSpawningShard(true);
    try {
      await onSpawnRealm(undefined, spawnHighStakes, spawnGridSize, spawnPace);
      closeMenu();
    } finally {
      setSpawningShard(false);
    }
  };

  return (
    <header className="game-panel hud-header header-hud">
      <div className="brand-group">
        <img src={EMBLEM_SPRITE} alt="HEX & DAGGER" className="brand-emblem" />
        <div className="brand-title" aria-hidden="true">
          HEX &amp; DAGGER
        </div>

        <div className="menu-anchor" data-menu="shards">
          <button
            type="button"
            className="shard-pill"
            onClick={() => toggleMenu('shards')}
            aria-expanded={menu === 'shards'}
            title={activeName ? `${activeName}: switch shard` : 'Switch shard'}
          >
            <Globe size={12} color="#d8b4fe" />
            <span className="menu-ellipsis">{compactShardLabel(activeName, activeRealmId)}</span>
            <ChevronDown size={12} color="#c4b5fd" />
          </button>

          {menu === 'shards' && (
            <div className="game-panel hud-popover shard-popover" role="dialog" aria-label="Shards">
              <div className="shard-list">
                {realms.map((r) => {
                  const softCap = r.softCap ?? 24;
                  const isCrowded = Boolean(r.isCrowded || r.lordCount >= softCap);
                  const isCrowned = Boolean(r.isCrowned || r.crownWinner);
                  const tag = isCrowned ? 'Crowned' : r.realmId === recommendedRealmId ? 'Recommended' : null;
                  return (
                    <button
                      key={r.realmId}
                      type="button"
                      className={`shard-row ${r.realmId === activeRealmId ? 'active' : ''}`}
                      aria-current={r.realmId === activeRealmId}
                      onClick={() => {
                        onSwitchRealm(r.realmId);
                        closeMenu();
                      }}
                    >
                      <span className="menu-row">
                        <span className="menu-label menu-ellipsis">{r.name}</span>
                        {tag && <span className={`shard-tag ${isCrowned ? 'crowned' : ''}`}>{tag}</span>}
                      </span>
                      <span className="menu-row menu-note">
                        <span className="menu-ellipsis">
                          {r.pace === 'campaign'
                            ? `Two weeks${r.seasonEndsAt && !isCrowned ? `, ${until(r.seasonEndsAt, nowMs)} left` : ''}`
                            : 'Blitz, ~10 min'}
                          {(r.bondCost ?? 60) > 60 ? ' · High stakes' : ''}
                        </span>
                        <span style={{ color: isCrowded ? '#fda4af' : undefined, flexShrink: 0 }}>
                          {isCrowded ? 'Full: ' : r.online ? `${r.online} online · ` : ''}
                          {r.lordCount}/{softCap} lords
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <details className="fold">
                <summary>Open a new shard</summary>
                <div className="fold-body">
                  {(
                    [
                      ['Pace', [['blitz', 'Blitz, ~10 min'], ['campaign', 'Season, 2 weeks']], spawnPace, setSpawnPace],
                      ['Size', [[16, '16×16'], [24, '24×24']], spawnGridSize, setSpawnGridSize],
                      ['Stakes', [[false, 'Standard'], [true, 'High stakes']], spawnHighStakes, setSpawnHighStakes],
                    ] as Array<[string, Array<[string | number | boolean, string]>, unknown, (v: never) => void]>
                  ).map(([name, options, value, choose]) => (
                    <div key={name} role="group" aria-label={name} className="menu-row">
                      {options.map(([option, label]) => (
                        <button
                          key={label}
                          type="button"
                          className={`btn-chunky btn-sm ${value === option ? 'btn-gold' : 'btn-slate'}`}
                          style={{ flex: 1 }}
                          aria-pressed={value === option}
                          onClick={() => choose(option as never)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  ))}
                  <button
                    type="button"
                    className="btn-chunky btn-purple btn-sm"
                    disabled={spawningShard || busy || realms.length >= 64}
                    onClick={() => void handleSpawnClick()}
                  >
                    <Plus size={13} />
                    {spawningShard ? 'Opening…' : realms.length >= 64 ? 'All 64 shards are open' : 'Open shard'}
                  </button>
                </div>
              </details>
            </div>
          )}
        </div>

        {hasConnectedOnce && !wsConnected && (
          <div role="status" className="reconnecting-pill">
            <RefreshCw size={11} className="spin-slow" /> <span>Reconnecting…</span>
          </div>
        )}
      </div>

      <div className="hud-pills">
        {myTiles.length > 0 && (
          <div className="menu-anchor" data-menu="realm">
            <div className="stat-pill treasury-pill">
              <button
                type="button"
                className="treasury-open"
                onClick={() => toggleMenu('realm')}
                aria-expanded={menu === 'realm'}
                aria-label={`Your realm: ${Math.floor(me?.gold ?? 0)} gold, ${essence} of ${goal.essence} essence, ${myTiles.length} deeds`}
                title="Income, Crown progress and relics"
              >
                <Coins size={13} color="#fbbf24" />
                <span style={{ color: '#fde047' }}>{Math.floor(me?.gold ?? 0).toLocaleString()}</span>
                <Sparkles size={12} color="#f472b6" />
                <span style={{ color: '#f9a8d4' }}>{essence.toLocaleString()}</span>
                <MapPin size={13} color="#2dd4bf" />
                <span style={{ color: '#5eead4' }}>{myTiles.length}</span>
                <ChevronDown size={11} color="#c4b5fd" />
              </button>
              {accruedGold >= 1 && (
                <button
                  type="button"
                  className="collect-pill-btn"
                  disabled={busy}
                  onClick={onHarvestAll}
                  title="Collect the gold and essence waiting on all your hexes"
                >
                  Collect {accruedGold.toLocaleString()}
                </button>
              )}
            </div>

            {menu === 'realm' && (
              <div className="game-panel hud-popover realm-popover" role="dialog" aria-label="Your realm">
                <div className="menu-row">
                  <span className="menu-label">Income</span>
                  <span className="mono" style={{ color: netGoldPerMin >= 0 ? '#86efac' : '#fda4af' }}>
                    {netGoldPerMin >= 0 ? '+' : ''}
                    {rate(netGoldPerMin, snapshot)} gold
                  </span>
                </div>
                <div className="menu-note">
                  Earns {rate(holdings?.goldPerMin ?? 0, snapshot)}, upkeep {rate(holdings?.upkeepPerMin ?? 0, snapshot)}.
                  Essence +{rate(holdings?.essencePerMin ?? 0, snapshot)}. Upkeep grows with every hex and critter, faster
                  past 4 hexes.
                </div>
                <div className="menu-row">
                  <span className="menu-label">Crown</span>
                  <span className="mono" style={{ color: '#fde047' }}>
                    {essence.toLocaleString()} / {goal.essence.toLocaleString()} essence
                  </span>
                </div>
                <progress className="crown-progress" value={Math.min(essence, goal.essence)} max={goal.essence} aria-label="Crown progress" />
                <div className="menu-note">
                  Or {goal.deeds} hexes and {goal.deedsEssence.toLocaleString()} essence. Rifts bring the most.
                </div>
                <details className="fold">
                  <summary>Your hexes ({myTiles.length})</summary>
                  <div className="hex-chips">
                    {myTiles.map((t) => (
                      <button
                        key={`${t.q},${t.r}`}
                        type="button"
                        className="badge"
                        onClick={() => {
                          onFocusTile?.(t.q, t.r);
                          closeMenu();
                        }}
                      >
                        ({t.q},{t.r})
                      </button>
                    ))}
                  </div>
                </details>
                <div className="menu-label">Relics{myRelics.length > 0 ? ` (${myRelics.length})` : ''}</div>
                <RelicList
                  relics={myRelics}
                  tiles={snapshot?.tiles ?? []}
                  targetKeepTile={targetKeepTile}
                  busy={busy}
                  onEquipRelic={onEquipRelic}
                  onFocusTile={onFocusTile}
                  onClose={closeMenu}
                />
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          className={`stat-pill ${event ? 'cataclysm-pill' : ''}`}
          onClick={onOpenToday}
          title={[season?.long, event && `${event.name}: ${event.desc}`].filter(Boolean).join(' · ') || 'Season'}
        >
          <CalendarDays size={13} color="#fde047" />
          <span style={{ color: '#fef08a' }}>{season?.short ?? 'Season'}</span>
          {event && <img src={CATACLYSM_ICONS[event.kind]} alt={event.name} className="pixel-art" width={16} height={16} />}
        </button>
      </div>

      <div className="hud-right-group">
        <div className="menu-anchor" data-menu="settings">
          <button
            type="button"
            className="btn-chunky btn-slate btn-sm mute-icon-btn"
            onClick={() => toggleMenu('settings')}
            aria-expanded={menu === 'settings'}
            aria-label={autoReveal ? 'Settings and help' : 'Settings and help (Auto-Battle is off)'}
            title="Settings and help"
          >
            <Settings size={15} color="#c4b5fd" />
            {!autoReveal && <span className="attention-dot" />}
          </button>
          {menu === 'settings' && (
            <div className="game-panel hud-popover settings-popover" role="dialog" aria-label="Settings and help">
              <MenuSwitch
                label="Auto-Battle"
                note={
                  autoReveal
                    ? 'Marches strike and your defenses answer by themselves while the game is open.'
                    : 'You must reveal marches and answer attacks yourself.'
                }
                on={autoReveal}
                onToggle={onToggleAutoReveal}
              />
              <MenuSwitch label="Sound effects" on={!sfxMuted} onToggle={onToggleMute} />
              <MenuSwitch label="Music" on={bgmEnabled} onToggle={onToggleBgm} />
              <button
                type="button"
                className="btn-chunky btn-slate btn-sm"
                onClick={() => {
                  closeMenu();
                  onOpenGuide();
                }}
              >
                <HelpCircle size={13} color="#fde047" /> How to play
              </button>
            </div>
          )}
        </div>

        {!wallet ? (
          <>
            <button type="button" className="btn-chunky btn-gold btn-sm" onClick={onQuickPlay} disabled={busy}>
              <KeyRound size={12} /> Play
            </button>
            <button
              type="button"
              className="btn-chunky btn-purple btn-sm mute-icon-btn"
              onClick={onConnectWallet}
              disabled={busy}
              aria-label="Connect a Stellar wallet"
              title="Connect a Stellar wallet"
            >
              <Wallet size={14} />
            </button>
          </>
        ) : (
          <>
            {walletNeedsSignIn && (
              <button type="button" className="btn-chunky btn-gold btn-sm" onClick={onConnectWallet} disabled={busy}>
                <Wallet size={12} /> Sign in
              </button>
            )}
            <div className="menu-anchor" data-menu="lord">
              <button
                type="button"
                className={`wallet-pill ${onChain.onChainMode ? 'onchain-active' : ''}`}
                onClick={() => {
                  if (menu !== 'lord') onChain.onRefreshTestnetBalance();
                  toggleMenu('lord');
                }}
                aria-expanded={menu === 'lord'}
                aria-label={`Your lord: ${callsign}`}
                style={{ borderColor: onChain.onChainMode ? '#22d3ee' : wallet.color }}
                title={callsign + (onChain.onChainMode ? ' (recording on Stellar testnet)' : '')}
              >
                <CircleUser size={15} color={wallet.color} />
                <span className="wallet-name">{callsign}</span>
              </button>
              {menu === 'lord' && (
                <WalletMenu
                  {...onChain}
                  wallet={wallet}
                  callsign={callsign}
                  realmAssetsContractId={
                    (snapshot as SnapshotWithContracts | null)?.deployedContracts?.contracts?.realm_assets ||
                    DEFAULT_REALM_ASSETS_TESTNET
                  }
                  busy={busy}
                  onConnectWallet={onConnectWallet}
                  onQuickPlay={onQuickPlay}
                  onSwitchLord={onSwitchLord}
                  onImportSecret={onImportSecret}
                  onClose={closeMenu}
                />
              )}
            </div>
          </>
        )}
      </div>
    </header>
  );
};
