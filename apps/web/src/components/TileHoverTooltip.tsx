import React from 'react';
import { Radar, Radio } from 'lucide-react';
import {
  BIOME_META,
  SPACE_ZONE_META,
  getSpaceZone,
  hexDistance,
  hexNeighbors,
  totalSquadUnits,
  type ExposedHex,
  type RealmSnapshot,
  type RiftDungeon,
  type TileState,
  formatDuration,
} from '@hex-and-dagger/game-core';
import { getTileVisibility, type FogAwareSnapshotLike, type FogAwareTileLike } from '../lib/fogRenderer';
import {
  BIOME_PROPS,
  UNIT_PORTRAITS,
  getDominantUnit,
  getKeepSprite,
  getRiftSprite,
  hashToUnitKey,
} from '../lib/sprites';
import { shortAddress } from '../lib/wallet';
import type { ScaledTileState } from '../lib/api';

export type TargetKind = 'reinforce' | 'rift' | 'conquer';

export function classifyTargetTile(
  tile: TileState,
  rift: RiftDungeon | undefined,
  snap: RealmSnapshot,
  myAddr: string | null,
): TargetKind {
  const myLord = myAddr ? snap.lords[myAddr] : null;
  const tileOwnerLord = tile.owner ? snap.lords[tile.owner] : null;
  const isMyTile = Boolean(myAddr && tile.owner === myAddr);
  const isWarbandAlly = Boolean(
    myLord?.warbandId && tileOwnerLord?.warbandId && myLord.warbandId === tileOwnerLord.warbandId,
  );
  const isMyClaimedRift = Boolean(
    myAddr && rift && rift.status === 'claimed' && rift.claimer === myAddr,
  );
  if (isMyTile || isWarbandAlly || isMyClaimedRift) return 'reinforce';
  if (rift && rift.status !== 'collapsed') return 'rift';
  return 'conquer';
}

export interface TileHoverTooltipProps {
  hoverInfo: {
    x: number;
    y: number;
    tile: ScaledTileState & FogAwareTileLike;
    rift?: RiftDungeon;
    isFrontier?: boolean;
  };
  snapshot: RealmSnapshot;
  myAddress: string | null;
  targetingFrom: { q: number; r: number } | null;
  targetingMaxRange: number;
}

export const TileHoverTooltip: React.FC<TileHoverTooltipProps> = ({
  hoverInfo,
  snapshot,
  myAddress,
  targetingFrom,
  targetingMaxRange,
}) => {
  const liveTile =
    (snapshot.tiles.find(
      (t) => t.q === hoverInfo.tile.q && t.r === hoverInfo.tile.r,
    ) as (ScaledTileState & FogAwareTileLike) | undefined) ?? hoverInfo.tile;
  const liveRift = snapshot.rifts.find(
    (r) => r.q === liveTile.q && r.r === liveTile.r && r.status !== 'collapsed',
  );
  const isFoggedHover =
    Boolean((snapshot as RealmSnapshot & FogAwareSnapshotLike).fogMode) &&
    getTileVisibility(liveTile) === 'unexplored';
  const liveIsFrontier = isFoggedHover
    ? hexNeighbors(liveTile.q, liveTile.r, snapshot.gridSize).some((n) => {
        const nb = snapshot.tiles.find((t) => t.q === n.q && t.r === n.r) as
          | (ScaledTileState & FogAwareTileLike)
          | undefined;
        return nb ? getTileVisibility(nb) !== 'unexplored' : false;
      })
    : false;

  if (isFoggedHover) {
    return (
      <div
        className="game-panel"
        style={{
          position: 'fixed',
          left: Math.min(window.innerWidth - 235, hoverInfo.x + 16),
          top: Math.min(window.innerHeight - 96, hoverInfo.y + 16),
          zIndex: 40,
          padding: '8px 11px',
          pointerEvents: 'none',
          minWidth: 190,
          fontSize: 12,
          display: 'flex',
          alignItems: 'center',
          gap: 9,
          borderColor: liveIsFrontier ? '#2dd4bf' : 'rgba(139, 92, 246, 0.45)',
        }}
      >
        <div
          style={{
            width: 30,
            height: 30,
            borderRadius: 9,
            background: liveIsFrontier ? 'rgba(45, 212, 191, 0.16)' : 'rgba(91, 33, 182, 0.24)',
            border: `1.5px solid ${liveIsFrontier ? '#2dd4bf' : '#7c3aed'}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Radar size={16} color={liveIsFrontier ? '#5eead4' : '#a78bfa'} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span
              className="font-display"
              style={{ fontWeight: 700, color: liveIsFrontier ? '#99f6e4' : '#c4b5fd' }}
            >
              Uncharted Mist
            </span>
            <span className="mono" style={{ fontSize: 12, color: '#94a3b8' }}>
              ({liveTile.q}, {liveTile.r})
            </span>
          </div>
          <div style={{ fontSize: 12, color: liveIsFrontier ? '#5eead4' : '#94a3b8', marginTop: 2 }}>
            {liveIsFrontier ? 'Click to scan & reveal' : 'Explore an adjacent tile first'}
          </div>
        </div>
      </div>
    );
  }

  const hoverUnit = liveRift
    ? getDominantUnit(liveRift.guardians, 'arcanist')
    : liveTile.owner
      ? hashToUnitKey(`${liveTile.owner}:${liveTile.q},${liveTile.r}`)
      : getDominantUnit(liveTile.neutralGuards, 'vanguard');
  const hoverIcon = liveRift
    ? getRiftSprite(liveRift.tier)
    : liveTile.owner
      ? getKeepSprite(liveTile.structures.keep)
      : BIOME_PROPS[liveTile.biome];
  const targetDist = targetingFrom
    ? hexDistance(targetingFrom.q, targetingFrom.r, liveTile.q, liveTile.r)
    : 0;
  const targetInRange = Boolean(targetingFrom && targetDist >= 1 && targetDist <= targetingMaxRange);
  const targetKind = targetingFrom
    ? classifyTargetTile(liveTile, liveRift, snapshot, myAddress)
    : null;
  const spaceZone = getSpaceZone(liveTile.q, liveTile.r, snapshot.gridSize);
  const spaceZoneMeta = SPACE_ZONE_META[spaceZone];
  const spaceZoneLabel =
    spaceZone === 'core'
      ? `${spaceZoneMeta.name} · +${spaceZoneMeta.goldBonusPct}% Gold${spaceZoneMeta.essencePerMin > 0 ? ' · extra Essence' : ''}`
      : spaceZone === 'mid'
        ? `${spaceZoneMeta.name} · +${spaceZoneMeta.goldBonusPct}%g`
        : spaceZoneMeta.name;
  const spaceZoneStyle: React.CSSProperties =
    spaceZone === 'core'
      ? {
          color: '#fef08a',
          background: 'linear-gradient(90deg, rgba(168, 85, 247, 0.34) 0%, rgba(250, 204, 21, 0.2) 100%)',
          border: '1px solid rgba(216, 180, 254, 0.65)',
        }
      : spaceZone === 'mid'
        ? {
            color: '#7dd3fc',
            background: 'rgba(56, 189, 248, 0.16)',
            border: '1px solid rgba(56, 189, 248, 0.45)',
          }
        : {
            color: '#6ee7b7',
            background: 'rgba(16, 185, 129, 0.14)',
            border: '1px solid rgba(52, 211, 153, 0.4)',
          };

  const nowMs = Date.now();
  const activeExposed: ExposedHex | undefined = (snapshot.exposedHexes ?? []).find(
    (e) => e.q === liveTile.q && e.r === liveTile.r && e.expiresAt > nowMs,
  );
  const exposedSecsRem = activeExposed
    ? Math.max(0, Math.ceil((activeExposed.expiresAt - nowMs) / 1000))
    : 0;

  return (
    <div
      className="game-panel"
      style={{
        position: 'fixed',
        left: Math.min(window.innerWidth - 265, hoverInfo.x + 16),
        top: Math.min(window.innerHeight - (activeExposed ? 172 : 148), hoverInfo.y + 16),
        zIndex: 40,
        padding: '8px 11px',
        pointerEvents: 'none',
        minWidth: 215,
        fontSize: 12,
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        ...(activeExposed ? { borderColor: '#fb7185' } : {}),
      }}
    >
      <img
        src={hoverIcon}
        alt="Tile icon"
        className="pixel-art"
        style={{ width: 34, height: 34, flexShrink: 0, filter: 'drop-shadow(0 2px 0 #0e0a20)' }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <span
            className="font-display"
            style={{ fontWeight: 700, color: BIOME_META[liveTile.biome].accent }}
          >
            {BIOME_META[liveTile.biome].name}
          </span>
          <span className="mono" style={{ fontSize: 12, color: '#b8b0d8' }}>
            ({liveTile.q}, {liveTile.r})
          </span>
        </div>
        <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 2 }}>
          {BIOME_META[liveTile.biome].bonus}
        </div>
        <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
          <span
            style={{
              ...spaceZoneStyle,
              display: 'inline-block',
              fontSize: 11.5,
              fontWeight: 700,
              lineHeight: '14px',
              padding: '1px 6px',
              borderRadius: 999,
              letterSpacing: '0.01em',
              whiteSpace: 'nowrap',
            }}
          >
            {spaceZoneLabel}
          </span>
          {activeExposed && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                color: '#fecdd3',
                background: 'linear-gradient(90deg, rgba(190, 18, 60, 0.48) 0%, rgba(217, 119, 6, 0.3) 100%)',
                border: '1px solid rgba(251, 113, 133, 0.78)',
                fontSize: 11.5,
                fontWeight: 700,
                lineHeight: '14px',
                padding: '1px 6px',
                borderRadius: 999,
                letterSpacing: '0.01em',
                whiteSpace: 'nowrap',
              }}
            >
              <Radio size={10} color="#fda4af" />
              <span>
                EXPOSED TO REALM · {formatDuration(exposedSecsRem * 1000)}
                {activeExposed.exposedByCallsign ? ` by ${activeExposed.exposedByCallsign}` : ''}
              </span>
            </span>
          )}
        </div>
        {liveTile.owner ? (
          <div style={{ marginTop: 4, fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
            <img
              src={UNIT_PORTRAITS[hoverUnit]}
              alt={hoverUnit}
              className="monster-avatar-sm"
              style={{ width: 16, height: 16 }}
            />
            <span style={{ color: snapshot.lords[liveTile.owner]?.color || '#fff' }}>
              {snapshot.lords[liveTile.owner]?.callsign || shortAddress(liveTile.owner)}
            </span>
            <span>• Lv{liveTile.structures.keep} • T{liveTile.threatTier}</span>
          </div>
        ) : (
          <div style={{ marginTop: 4, fontSize: 12, color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 4 }}>
            <img
              src={UNIT_PORTRAITS[hoverUnit]}
              alt={hoverUnit}
              className="monster-avatar-sm"
              style={{ width: 16, height: 16 }}
            />
            <span>Unclaimed • {totalSquadUnits(liveTile.neutralGuards)} critters</span>
          </div>
        )}
        {liveRift && (
          <div style={{ marginTop: 4, fontSize: 12, color: '#f472b6', fontWeight: 700 }}>
            {liveRift.name} ({liveRift.status.toUpperCase()})
          </div>
        )}
        {targetingFrom && (
          <div
            style={{
              marginTop: 4,
              fontSize: 12,
              fontWeight: 700,
              color: !targetInRange
                ? '#94a3b8'
                : targetKind === 'reinforce'
                  ? '#34d399'
                  : targetKind === 'rift'
                    ? '#f472b6'
                    : '#fb923c',
            }}
          >
            {targetInRange
              ? `${targetKind === 'reinforce' ? 'REINFORCE' : targetKind === 'rift' ? 'RAID RIFT' : 'CONQUER'} • ${targetDist} hex${targetDist === 1 ? '' : 'es'}`
              : `Out of range (${targetDist} / max ${targetingMaxRange})`}
          </div>
        )}
      </div>
    </div>
  );
};
