import React from 'react';
import { TRAP_SPECS, UNIT_SPECS, type TrapType, type UnitKey } from '@hex-and-dagger/game-core';
import { BookOpen, Keyboard, ShieldCheck, Swords, X } from 'lucide-react';
import { FX_ZK_SHIELD, TRAP_ICONS, UNIT_PORTRAITS } from '../lib/sprites';

interface FieldGuideModalProps {
  onClose: () => void;
}

const UNIT_ORDER: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];
const TRAP_ORDER: TrapType[] = [1, 2, 3];

const CONTROLS = [
  { keys: 'WASD / Arrows', desc: 'Pan across the continent (cancels camera glide instantly)' },
  { keys: 'Right-Click', desc: 'Quick March / Reinforce from selected Keep (range <= 4)' },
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

export const FieldGuideModal: React.FC<FieldGuideModalProps> = ({ onClose }) => {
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
              <div style={{ fontSize: 11, color: '#b8b0d8' }}>
                Quick rules, RPS counters, ZK traps, RTS controls &amp; Stellar stack
              </div>
            </div>
          </div>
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

        <div className="field-guide-body">
          {/* Section 1: 4 Playful Monsters & RPS Counters */}
          <section className="game-card field-guide-section">
            <div className="field-guide-section-title" style={{ color: '#fdba74' }}>
              <Swords size={14} /> 4 Monsters &amp; RPS Counters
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
                        <span className="mono" style={{ fontSize: 10, color: '#fde047' }}>
                          {spec.power}P · {spec.cost}g
                        </span>
                      </div>
                      <div style={{ fontSize: 10.5, color: '#cbd5e1', marginTop: 1 }}>{spec.title}</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4, fontSize: 9.5 }}>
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
                        <div className="mono" style={{ fontSize: 9.5, color: '#fde047' }}>
                          {trap.cost}g
                        </div>
                      </div>
                    </div>
                    <div style={{ fontSize: 10.5, color: '#cbd5e1', lineHeight: 1.35, marginTop: 4 }}>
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
                    <span style={{ fontSize: 11, color: '#e2e8f0', lineHeight: 1.3 }}>{c.desc}</span>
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
                        fontSize: 9.5,
                        padding: '1px 6px',
                        flexShrink: 0,
                        marginTop: 1,
                      }}
                    >
                      {s.badge}
                    </span>
                    <span style={{ fontSize: 11, color: '#e2e8f0', lineHeight: 1.3 }}>{s.desc}</span>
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
