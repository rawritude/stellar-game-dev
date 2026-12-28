import React from 'react';
import {
  RECRUIT_COST,
  ROUTED_DEFENSE_MULT,
  UNSEALED_DEFENSE_MULT,
  formatDuration,
  getPaceRules,
  harvestStorageMs,
  type RealmSnapshot,
  TRAP_SPECS,
  UNIT_SPECS,
  type TrapType,
  type UnitKey,
} from '@hex-and-dagger/game-core';
import { BookOpen, Coins, Compass, Crown, Flag, Footprints, Keyboard, MapPin, Play, Radio, Share2, ShieldCheck, Sparkles, Swords, X } from 'lucide-react';
import { crownGoal } from '../lib/season';
import { FX_ZK_SHIELD, TRAP_ICONS, UNIT_PORTRAITS } from '../lib/sprites';

interface FieldGuideModalProps {
  snapshot: RealmSnapshot | null;
  onClose: () => void;
  onStartTutorial?: () => void;
}

const UNIT_ORDER: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];
const TRAP_ORDER: TrapType[] = [1, 2, 3];

const CONTROLS = [
  { keys: 'WASD / Arrows', desc: 'Pan across the continent (cancels camera glide instantly)' },
  { keys: 'Right-Click', desc: 'Quick March / Reinforce from selected Keep (4 hexes 16×16 / 5 hexes 24×24)' },
  { keys: 'H', desc: 'Glide camera home to your Stronghold Keep' },
  { keys: 'F', desc: 'Fit full continent shard inside the viewport' },
  { keys: 'Esc', desc: 'Cancel targeting or close open overlays' },
];

const STACK = [
  { badge: 'SEP-41', color: '#fde047', bg: '#854d0e', desc: 'RealmGold fungible token, bounties & treaty bonds' },
  { badge: 'SEP-50', color: '#99f6e4', bg: '#0f766e', desc: 'OpenZeppelin Land Deeds & Rift Relic NFTs' },
  { badge: 'CAP-59', color: '#bae6fd', bg: '#075985', desc: 'BLS12-381 drand quicknet crits, Rifts & Cataclysms' },
  { badge: 'CAP-74/75', color: '#e9d5ff', bg: '#6b21a8', desc: 'Protocol 25 BN254 Groth16 + Poseidon ZK fog-of-war' },
];

export const FieldGuideModal: React.FC<FieldGuideModalProps> = ({ snapshot, onClose, onStartTutorial }) => {
  const rules = getPaceRules(snapshot?.pace);
  const goal = crownGoal(snapshot);
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Field Guide"
      onClick={onClose}
    >
      <div className="game-panel modal-card field-guide-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <BookOpen size={20} color="#fde047" />
            <div>
              <h2 className="font-display" style={{ fontSize: 18, fontWeight: 700, color: '#fef08a', lineHeight: 1.1 }}>
                Field Guide
              </h2>
              <div style={{ fontSize: 12, color: '#b8b0d8' }}>
                How to win, RPS counters, secret traps, RTS controls &amp; Stellar stack
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {onStartTutorial && (
              <button
                type="button"
                className="btn-chunky btn-mint btn-sm"
                onClick={() => {
                  onClose();
                  onStartTutorial();
                }}
              >
                <Play size={13} />
                <span>Interactive Tutorial</span>
              </button>
            )}
            <button
              type="button"
              className="btn-chunky btn-slate btn-sm"
              style={{ padding: '5px 7px' }}
              onClick={onClose}
              aria-label="Close Field Guide"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="field-guide-body">
          {/* Section 0: How to Win (Crown Victory) */}
          <section
            className="game-card field-guide-section"
            style={{
              borderColor: 'rgba(253, 224, 71, 0.45)',
              background: 'linear-gradient(135deg, rgba(120, 53, 15, 0.24) 0%, rgba(28, 19, 54, 0.85) 100%)',
            }}
          >
            <div className="field-guide-section-title" style={{ color: '#fde047' }}>
              <Crown size={14} /> How to Win (Crown Victory)
            </div>
            <div style={{ fontSize: 12, color: '#fef9c3', marginBottom: 7, lineHeight: 1.35 }}>
              First Lord to hit{' '}
              <b className="mono" style={{ color: '#fde047' }}>{goal.essence.toLocaleString()} Essence</b>{' '}
              OR{' '}
              <b className="mono" style={{ color: '#5eead4' }}>
                {goal.deeds} Deeds + {goal.deedsEssence.toLocaleString()} Essence
              </b>{' '}
              claims the Shard Crown.
              {rules.seasonMs !== null &&
                ` If nobody gets there in ${formatDuration(rules.seasonMs)}, the lord with the most Essence wins.`}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 6 }}>
              <div className="field-guide-trap-card" style={{ padding: '6px 8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 700, color: '#fde047' }}>
                  <Coins size={12} color="#fbbf24" /> Gold (G)
                </div>
                <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.3, marginTop: 2 }}>
                  Recruit squads, upgrade Keeps &amp; Vaults, arm traps, and send Scouts.
                </div>
              </div>
              <div className="field-guide-trap-card" style={{ padding: '6px 8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 700, color: '#f9a8d4' }}>
                  <Sparkles size={12} color="#f472b6" /> Essence (E)
                </div>
                <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.3, marginTop: 2 }}>
                  Your victory points — earned from Deeds, Keep/Vault Lv.2+, Rift raids &amp; PvP siphons.
                </div>
              </div>
              <div className="field-guide-trap-card" style={{ padding: '6px 8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 700, color: '#5eead4' }}>
                  <MapPin size={12} color="#2dd4bf" /> Deeds (Territory)
                </div>
                <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.3, marginTop: 2 }}>
                  Claimed hexes earn Gold &amp; Essence, unlock adjacent Links, and speed up Crown Victory.
                </div>
              </div>
              <div className="field-guide-trap-card" style={{ padding: '6px 8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 700, color: '#f472b6' }}>
                  <Crown size={12} color="#f472b6" /> Rift Dungeons
                </div>
                <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.3, marginTop: 2 }}>
                  Follow Seismic Echoes in the mist to capture &amp; delve Rifts for huge Essence bursts + Relics!
                </div>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                marginTop: 7,
                paddingTop: 6,
                borderTop: '1px solid rgba(253, 224, 71, 0.22)',
                fontSize: 11.5,
                color: '#e2e8f0',
                lineHeight: 1.35,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Compass size={12} color="#c084fc" style={{ flexShrink: 0 }} />
                <span>
                  <b style={{ color: '#e9d5ff' }}>Space Zones:</b>{' '}
                  <span style={{ color: '#6ee7b7' }}>Outer Rim</span> →{' '}
                  <span style={{ color: '#7dd3fc' }}>Borderlands +15% Gold</span> →{' '}
                  <span style={{ color: '#d8b4fe' }}>Abyssal Core +30% Gold, extra Essence</span>
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Flag size={12} color="#fbbf24" style={{ flexShrink: 0 }} />
                <span>
                  <b style={{ color: '#fde68a' }}>Warband Beacons:</b> Use <b>Ping Rally</b> on explored hexes to coordinate{' '}
                  <b style={{ color: '#86efac' }}>+20% Warband Rally</b> attacks with allies.
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Swords size={12} color="#fdba74" style={{ flexShrink: 0 }} />
                <span>
                  <b style={{ color: '#fdba74' }}>March Range:</b> Stealth marches &amp; Quick March reach{' '}
                  <b>4 hexes (16×16)</b> or <b>5 hexes (24×24)</b>.
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Radio size={12} color="#fb7185" style={{ flexShrink: 0 }} />
                <span>
                  <b style={{ color: '#fda4af' }}>Expose Location (15g):</b> Broadcast any explored rival or Rift to the entire shard for 3 minutes (enables realm-wide bounties while keeping ZK garrisons secret).
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Share2 size={12} color="#38bdf8" style={{ flexShrink: 0 }} />
                <span>
                  <b style={{ color: '#7dd3fc' }}>Map Chart Sharing:</b> Export a server-verified JSON chart of your explored fog and share it with allies or agents to import with 0 Scan Energy.
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Footprints size={12} color="#fbbf24" style={{ flexShrink: 0 }} />
                <span>
                  <b style={{ color: '#fde68a' }}>Long March Logistics:</b> Attacks beyond 2 hexes lose{' '}
                  <b>-5%</b> power per extra hex (dist 3–5); each <b>Barracks</b> level at your launch hex offsets{' '}
                  <b>+5%</b> (friendly reinforcements never suffer fatigue).
                </span>
              </div>
            </div>
          </section>

          {/* Section 1: 4 Playful Monsters & RPS Counters */}
          <section className="game-card field-guide-section">
            <div className="field-guide-section-title" style={{ color: '#fdba74' }}>
              <Swords size={14} /> 4 Monsters &amp; RPS Counters
            </div>
            <div style={{ fontSize: 12, color: '#cbd5e1', marginBottom: 7, lineHeight: 1.35 }}>
              Every recruit costs {RECRUIT_COST}g and joins a shared reserve. You pick classes in secret when you seal or
              march. Seal before a siege lands: an unsealed hex fights at {Math.round(UNSEALED_DEFENSE_MULT * 100)}%, a
              missed reveal at {Math.round(ROUTED_DEFENSE_MULT * 100)}%. Hexes store {formatDuration(harvestStorageMs(1, rules))}
              of income at Vault Lv.1, so harvest regularly. A siege gives you {formatDuration(rules.siegeWindowMs)} to
              answer.
            </div>
            <div className="field-guide-unit-grid">
              {UNIT_ORDER.map((key) => {
                const spec = UNIT_SPECS[key];
                const beats = UNIT_SPECS[spec.counters].name;
                const weak = UNIT_SPECS[spec.weakTo].name;
                return (
                  <div key={key} className="field-guide-unit-card" style={{ borderColor: `${spec.color}66` }}>
                    <img
                      src={UNIT_PORTRAITS[key]}
                      alt={spec.name}
                      className="monster-avatar"
                      style={{ width: 42, height: 42 }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                        <span className="font-display" style={{ fontSize: 13, fontWeight: 700, color: spec.color }}>
                          {spec.name}
                        </span>
                        <span className="mono" style={{ fontSize: 11.5, color: '#fde047' }}>
                          ATK {spec.power} · DEF {spec.defense}
                        </span>
                      </div>
                      <div style={{ fontSize: 11.5, color: '#cbd5e1', marginTop: 1 }}>{spec.title}</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4, fontSize: 11.5 }}>
                        <span className="guide-chip win">Beats {beats}</span>
                        <span className="guide-chip lose">Weak to {weak}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Section 2: 3 Hidden ZK Traps */}
          <section className="game-card field-guide-section">
            <div className="field-guide-section-title" style={{ color: '#f9a8d4' }}>
              <img src={FX_ZK_SHIELD} alt="" className="pixel-art" style={{ width: 16, height: 16 }} />
              3 Hidden ZK Traps (Committed via Groth16)
            </div>
            <div className="field-guide-trap-grid">
              {TRAP_ORDER.map((trapId) => {
                const trap = TRAP_SPECS[trapId];
                const icon = TRAP_ICONS[trapId];
                return (
                  <div key={trapId} className="field-guide-trap-card">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {icon && <img src={icon} alt={trap.name} className="trap-icon" />}
                      <div style={{ minWidth: 0 }}>
                        <div className="font-display" style={{ fontSize: 12, fontWeight: 700, color: '#fbcfe8', lineHeight: 1.1 }}>
                          {trap.name}
                        </div>
                        <div className="mono" style={{ fontSize: 11.5, color: '#fde047' }}>
                          {trap.cost}g
                        </div>
                      </div>
                    </div>
                    <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.35, marginTop: 4 }}>
                      {trap.desc}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Section 3 & 4 side by side: RTS Controls + Stellar Protocol Stack */}
          <div className="field-guide-bottom-grid">
            <section className="game-card field-guide-section">
              <div className="field-guide-section-title" style={{ color: '#5eead4' }}>
                <Keyboard size={14} /> RTS Controls
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {CONTROLS.map((c) => (
                  <div key={c.keys} className="field-guide-control-row">
                    <kbd className="guide-kbd mono">{c.keys}</kbd>
                    <span style={{ fontSize: 12, color: '#e2e8f0', lineHeight: 1.3 }}>{c.desc}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="game-card field-guide-section">
              <div className="field-guide-section-title" style={{ color: '#d8b4fe' }}>
                <ShieldCheck size={14} /> Stellar Protocol Stack
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {STACK.map((s) => (
                  <div key={s.badge} style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
                    <span
                      className="badge"
                      style={{
                        background: s.bg,
                        color: s.color,
                        fontSize: 11.5,
                        padding: '1px 6px',
                        flexShrink: 0,
                        marginTop: 1,
                      }}
                    >
                      {s.badge}
                    </span>
                    <span style={{ fontSize: 12, color: '#e2e8f0', lineHeight: 1.3 }}>{s.desc}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};
