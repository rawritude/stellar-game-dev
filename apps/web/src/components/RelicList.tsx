import React from 'react';
import { RELIC_CATALOG, type RelicNFT, type TileState } from '@hex-and-dagger/game-core';
import { ShieldCheck } from 'lucide-react';
import { RELIC_ICONS } from '../lib/sprites';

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

interface RelicListProps {
  relics: RelicNFT[];
  tiles: TileState[];
  /** The keep a relic would be equipped on: the selected hex if it is yours, else your stronghold. */
  targetKeepTile: TileState | null;
  busy?: boolean;
  onEquipRelic?: (q: number, r: number, tokenId: number) => Promise<void>;
  onFocusTile?: (q: number, r: number) => void;
  onClose: () => void;
}

export const RelicList: React.FC<RelicListProps> = ({
  relics,
  tiles,
  targetKeepTile,
  busy,
  onEquipRelic,
  onFocusTile,
  onClose,
}) =>
  relics.length > 0 ? (
    <div className="relic-vault-list">
      {relics.map((rel) => {
        const rarity = getRelicRarity(rel);
        const equippedTile = tiles.find((t) => t.equippedRelicId === rel.tokenId) ?? null;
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
                  <span className="mono" style={{ fontSize: 11.5, color: '#94a3b8' }}>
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
                      fontSize: 11.5,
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
                        fontSize: 11.5,
                        padding: '0 5px',
                      }}
                    >
                      Empowered
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 11.5, color: '#d8b4fe', marginTop: 3, lineHeight: 1.25 }}>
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
                    onClose();
                  }}
                  title={`Jump to Keep (${equippedTile.q},${equippedTile.r})`}
                >
                  <ShieldCheck size={10} color="#5eead4" />
                  <span>Equipped on ({equippedTile.q},{equippedTile.r})</span>
                </button>
              ) : (
                <span style={{ fontSize: 11.5, color: '#94a3b8' }}>In Vault (unequipped)</span>
              )}

              {targetKeepTile && onEquipRelic && (
                <button
                  type="button"
                  className={`btn-chunky btn-sm ${isEquippedOnTarget ? 'btn-mint' : 'btn-gold'}`}
                  style={{ padding: '3px 8px', fontSize: 11.5 }}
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
    <details className="fold">
      <summary>No relics yet: win one from a Rift</summary>
      <div className="relic-vault-pool-grid">
        {RELIC_CATALOG.map((cat) => (
          <div key={cat.kind} className="relic-vault-pool-card">
            <img src={RELIC_ICONS[cat.kind]} alt="" className="relic-icon" style={{ width: 24, height: 24 }} />
            <div style={{ minWidth: 0 }}>
  <div className="font-display" style={{ fontSize: 11.5, fontWeight: 700, color: getRelicRarity(cat).color }}>
    {cat.name}
  </div>
  <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.2 }}>{cat.bonusText}</div>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
