import React, { useEffect, useRef, useState } from 'react';
import {
  BIOME_META,
  hexDistance,
  totalSquadUnits,
  type GameEvent,
  type RealmSnapshot,
  type RiftDungeon,
  type Squad,
  type TileState,
  type UnitKey,
} from '@hex-and-dagger/game-core';
import { JuiceEngine, idleBounce } from '@hex-and-dagger/game-juice';
import { getGarrisonWitness, getMarchWitness } from '../lib/zkClient';
import { shortAddress } from '../lib/wallet';
import { sound } from '../lib/sound';
import {
  ALL_SPRITE_URLS,
  BADGE_OATHBREAKER,
  BADGE_WARBAND,
  BIOME_PROPS,
  FX_COMPASS,
  FX_FOG_CLOUD,
  FX_SWORDS,
  FX_ZK_SHIELD,
  getDominantUnit,
  getKeepSprite,
  getNeutralMobKind,
  getNeutralMobSprite,
  getRiftMobKind,
  getRiftSprite,
  hashToUnitKey,
  LOOT_CHEST_SPRITE,
  MOB_SPRITES,
  RELIC_ICONS,
  TRAP_ICONS,
  UNIT_PORTRAITS,
  UNIT_SPRITES,
} from '../lib/sprites';
import type { BattleReportPayload, PinnedZkIntel } from '../lib/api';
import { ChevronUp, Compass, Crosshair, Minus, Plus, RotateCcw } from 'lucide-react';

type ExtendedSnapshotWithIntel = RealmSnapshot & {
  pinnedIntel?: PinnedZkIntel[];
};

interface ActiveClashAnim {
  x: number;
  y: number;
  bornAt: number;
  durationMs: number;
  attackerUrl: string;
  defenderUrl: string;
  attackerWon: boolean;
  callout: string;
  subCallout: string | null;
}

interface ActiveRiftBeamAnim {
  x: number;
  y: number;
  bornAt: number;
  durationMs: number;
  seed: number;
}

function formatPinnedIntelChip(intel: PinnedZkIntel): string {
  if (intel.queryType === 4) {
    return intel.meetsThreshold ? 'ZK: TRAP!' : 'ZK: NO TRAP';
  }
  const unitTag =
    intel.queryType === 0
      ? 'SHL'
      : intel.queryType === 1
        ? 'BOW'
        : intel.queryType === 2
          ? 'WIZ'
          : 'DAG';
  return intel.meetsThreshold
    ? `ZK: ≥${intel.threshold} ${unitTag}`
    : `ZK: <${intel.threshold} ${unitTag}`;
}

interface HexAtlasCanvasProps {
  snapshot: RealmSnapshot | null;
  myAddress: string | null;
  selectedCoord: { q: number; r: number } | null;
  onSelectTile: (q: number, r: number) => void;
  targetingFrom: { q: number; r: number } | null;
  targetingMaxRange?: number;
  onPickTarget?: (q: number, r: number) => void;
  focusRequest: { q: number; r: number; nonce: number } | null;
  onBattleReport?: (report: BattleReportPayload) => void;
  leftCollapsed?: boolean;
  rightCollapsed?: boolean;
  onEscapeKey?: () => void;
  onQuickRightClick?: (targetQ: number, targetR: number) => void;
}

const HEX_SIZE = 48;
const SQRT3 = Math.sqrt(3);
const MIN_ZOOM = 0.24;
const MAX_ZOOM = 2.15;

/**
 * Balanced odd-r offset projection so any N×N logical grid (10×10, 16×16, etc.)
 * renders as a crisp, centered rectangular hex continent archipelago.
 */
function axialToPixel(q: number, r: number): { x: number; y: number } {
  return {
    x: HEX_SIZE * SQRT3 * (q + (r % 2 === 1 ? 0.5 : 0)),
    y: HEX_SIZE * 1.5 * r,
  };
}

/**
 * Visual odd-r hex neighbor offsets ordered strictly to match pointy-top
 * hexCorners edges i=0..5 (edge i connects pts[i] -> pts[(i+1)%6]):
 * 0: East (0°), 1: SE (60°), 2: SW (120°), 3: West (180°), 4: NW (240°), 5: NE (300°).
 */
const ODD_R_EDGE_DIRS_EVEN: ReadonlyArray<[number, number]> = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
];
const ODD_R_EDGE_DIRS_ODD: ReadonlyArray<[number, number]> = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
];

function oddREdgeNeighbor(q: number, r: number, edgeIdx: number): { q: number; r: number } {
  const dirs = r % 2 === 1 ? ODD_R_EDGE_DIRS_ODD : ODD_R_EDGE_DIRS_EVEN;
  const [dq, dr] = dirs[edgeIdx];
  return { q: q + dq, r: r + dr };
}

/** Visual odd-r hex neighbors (used for connected domain road links & frontier checks). */
function oddRNeighbors(q: number, r: number, gridSize = 16): Array<{ q: number; r: number }> {
  const dirs = r % 2 === 1 ? ODD_R_EDGE_DIRS_ODD : ODD_R_EDGE_DIRS_EVEN;
  return dirs
    .map(([dq, dr]) => ({ q: q + dq, r: r + dr }))
    .filter((c) => c.q >= 0 && c.q < gridSize && c.r >= 0 && c.r < gridSize);
}

function hexCorners(cx: number, cy: number, size: number): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    pts.push({
      x: cx + size * Math.cos(angle),
      y: cy + size * Math.sin(angle),
    });
  }
  return pts;
}

function traceHex(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number) {
  const pts = hexCorners(cx, cy, size);
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < 6; i++) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.closePath();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

// Compute exact world-space bounding box of any N×N odd-r rectangular hex continent
function getBoardBounds(gridSize = 16) {
  const minX = -HEX_SIZE * SQRT3 * 0.5 - 16;
  const maxX = HEX_SIZE * SQRT3 * gridSize + 16;
  const minY = -HEX_SIZE - 16;
  const maxY = HEX_SIZE * (1.5 * (gridSize - 1) + 1) + 22;
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: Math.max(100, maxX - minX),
    height: Math.max(100, maxY - minY),
  };
}

// Compute exact geometric center of any N×N odd-r offset rectangular grid
function getBoardCenter(gridSize = 16) {
  const maxX = HEX_SIZE * SQRT3 * (gridSize - 0.5);
  const maxY = HEX_SIZE * 1.5 * (gridSize - 1);
  return { x: maxX / 2, y: maxY / 2 };
}

type TargetKind = 'reinforce' | 'rift' | 'conquer';

function classifyTargetTile(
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
  const isMyClaimedRift = Boolean(myAddr && rift && rift.status === 'claimed' && rift.claimer === myAddr);
  if (isMyTile || isWarbandAlly || isMyClaimedRift) return 'reinforce';
  if (rift && rift.status !== 'collapsed') return 'rift';
  return 'conquer';
}

const MARCH_UNIT_ORDER: ReadonlyArray<UnitKey> = ['vanguard', 'ranger', 'arcanist', 'raider'];

/**
 * Pick 1–3 chunky pixel critter sprites to march together across the hex map.
 * Uses known squad composition when available; otherwise derives a deterministic
 * playful mix from the march ID (used strictly for own/ally marches where exact
 * composition is hidden across tabs, never for rival secret stealth marches).
 */
function getMarchSquadUnits(
  squad: Squad | null,
  seed: string,
  countHint: number,
): UnitKey[] {
  if (squad) {
    const total = totalSquadUnits(squad);
    const targetLen = total <= 1 ? 1 : total <= 4 ? 2 : 3;
    const ranked = MARCH_UNIT_ORDER
      .filter((k) => squad[k] > 0)
      .sort((a, b) => squad[b] - squad[a]);
    if (ranked.length === 0) {
      return [hashToUnitKey(seed)];
    }
    const result: UnitKey[] = [];
    for (let i = 0; i < Math.min(targetLen, ranked.length); i++) {
      result.push(ranked[i]);
    }
    let fillIdx = 0;
    while (result.length < targetLen) {
      result.push(ranked[fillIdx % ranked.length]);
      fillIdx++;
    }
    return result;
  }

  const desired = countHint <= 2 ? 1 : countHint <= 5 ? 2 : 3;
  const picks: UnitKey[] = [];
  for (let i = 0; i < desired; i++) {
    picks.push(hashToUnitKey(`${seed}:${i}`));
  }
  return picks;
}

/**
 * Compute position and normalized tangent along a subtle parabolic lift arc
 * between two hex centers so marching squads pop cleanly over terrain.
 */
function sampleMarchArc(
  fromPt: { x: number; y: number },
  toPt: { x: number; y: number },
  arcHeight: number,
  u: number,
): { x: number; y: number; tx: number; ty: number } {
  const x = fromPt.x + (toPt.x - fromPt.x) * u;
  const y = fromPt.y + (toPt.y - fromPt.y) * u - 2 * (1 - u) * u * arcHeight;
  const dx = toPt.x - fromPt.x;
  const dy = toPt.y - fromPt.y - 2 * (1 - 2 * u) * arcHeight;
  const len = Math.hypot(dx, dy) || 1;
  return { x, y, tx: dx / len, ty: dy / len };
}

/**
 * Render 3 fading tiny pixel dust puffs trailing behind hopping marching feet.
 */
function drawPixelDustPuffs(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  dirX: number,
  dirY: number,
  nowMs: number,
  phase: number,
  isStealth: boolean,
) {
  ctx.save();
  for (let i = 0; i < 3; i++) {
    const life = (((nowMs * 0.0036 + i * 0.33 + phase) % 1) + 1) % 1;
    const back = 5 + life * 20;
    const side = Math.sin(i * 2.5 + phase * 3.1) * (1.5 + life * 5);
    const px = x - dirX * back - dirY * side;
    const py = y - dirY * back + dirX * side - life * 8;
    const sz = Math.max(2, Math.round(5 - life * 3));
    ctx.globalAlpha = (1 - life) * (isStealth ? 0.65 : 0.78);
    ctx.fillStyle = isStealth
      ? i % 2 === 0
        ? '#d8b4fe'
        : '#a855f7'
      : i % 2 === 0
        ? '#fef3c7'
        : '#e7d7b8';
    ctx.fillRect(Math.round(px - sz / 2), Math.round(py - sz / 2), sz, sz);
  }
  ctx.restore();
}

// 12x12 chunky pixel hooded stealth silhouette ('.' empty, 'k' ink, 'd' deep cloak, 'm' mid violet, 'h' rim highlight, 's' hood shadow, 'e' glowing eyes)
const STEALTH_HOOD_SPRITE: ReadonlyArray<string> = [
  '.....kk.....',
  '....khhk....',
  '...khmmhk...',
  '..khmddmhk..',
  '..kmssssmk..',
  '.khseksesmk.',
  '.khmssssmhk.',
  '.kdmddddmdk.',
  '.kdmddddmdk.',
  '..kddmmddk..',
  '..kdk..kdk..',
  '...k....k...',
];

/**
 * Cheeky cloaked purple stealth critter silhouette with pulsing violet aura
 * and orbiting '?' / sparkle pixels — preserves strict ZK Fog-of-War secrecy.
 */
function drawStealthCritter(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  nowMs: number,
  phase: number,
  headingLeft: boolean,
) {
  const hop = Math.abs(Math.sin(nowMs * 0.014 + phase)) * 6;
  const tilt = Math.sin(nowMs * 0.014 + phase) * 0.08;
  const auraPulse = 0.5 + 0.5 * Math.sin(nowMs * 0.006 + phase);
  const blink = Math.sin(nowMs * 0.002 + phase * 1.7) > 0.96;

  ctx.save();
  ctx.imageSmoothingEnabled = false;

  // Pulsing purple aura behind the cloaked raider
  const auraR = size * (0.58 + auraPulse * 0.18);
  const auraGrad = ctx.createRadialGradient(x, y - hop * 0.5, 2, x, y - hop * 0.5, auraR);
  auraGrad.addColorStop(0, 'rgba(192, 132, 252, 0.55)');
  auraGrad.addColorStop(0.6, 'rgba(126, 34, 206, 0.25)');
  auraGrad.addColorStop(1, 'rgba(126, 34, 206, 0)');
  ctx.fillStyle = auraGrad;
  ctx.beginPath();
  ctx.arc(x, y - hop * 0.5, auraR, 0, Math.PI * 2);
  ctx.fill();

  // Contact shadow
  const shadowScale = Math.max(0.65, 1 - hop * 0.045);
  ctx.fillStyle = 'rgba(12, 8, 28, 0.44)';
  ctx.beginPath();
  ctx.ellipse(x, y + size * 0.4, size * 0.32 * shadowScale, size * 0.12 * shadowScale, 0, 0, Math.PI * 2);
  ctx.fill();

  // Draw chunky pixel hooded silhouette
  ctx.save();
  ctx.translate(x, y - hop);
  ctx.rotate(headingLeft ? -tilt : tilt);
  if (headingLeft) ctx.scale(-1, 1);

  const px = size / 12;
  const half = size / 2;
  const cell = px + 0.35;
  for (let row = 0; row < STEALTH_HOOD_SPRITE.length; row++) {
    const line = STEALTH_HOOD_SPRITE[row];
    for (let col = 0; col < line.length; col++) {
      const ch = line[col];
      if (ch === '.') continue;
      if (ch === 'k') ctx.fillStyle = '#120926';
      else if (ch === 'd') ctx.fillStyle = '#3b0764';
      else if (ch === 'm') ctx.fillStyle = '#6b21a8';
      else if (ch === 'h') ctx.fillStyle = '#c084fc';
      else if (ch === 's') ctx.fillStyle = '#090414';
      else if (ch === 'e') ctx.fillStyle = blink ? '#3b0764' : '#fde047';
      ctx.fillRect(-half + col * px, -half + row * px, cell, cell);
    }
  }
  ctx.restore();

  // Orbiting '?' glyph & violet sparkle pixels
  const orbitT = nowMs * 0.0028 + phase;
  for (let i = 0; i < 3; i++) {
    const ang = orbitT + (i * Math.PI * 2) / 3;
    const ox = x + Math.cos(ang) * (size * 0.56);
    const oy = y - hop * 0.4 + Math.sin(ang) * (size * 0.28) - 6;
    if (i === 0) {
      ctx.font = '700 10.5px Fredoka, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = '#120926';
      ctx.strokeText('?', ox, oy + 3.2);
      ctx.fillStyle = '#f3e8ff';
      ctx.fillText('?', ox, oy + 3.2);
    } else {
      const sp = i === 1 ? 3.5 : 2.5;
      ctx.fillStyle = i === 1 ? '#fde047' : '#d8b4fe';
      ctx.globalAlpha = 0.65 + 0.35 * Math.sin(nowMs * 0.01 + i * 2);
      ctx.fillRect(Math.round(ox - sp / 2), Math.round(oy - sp / 2), sp, sp);
      ctx.globalAlpha = 1;
    }
  }

  ctx.restore();
}

export const HexAtlasCanvas: React.FC<HexAtlasCanvasProps> = ({
  snapshot,
  myAddress,
  selectedCoord,
  onSelectTile,
  targetingFrom,
  targetingMaxRange = 4,
  onPickTarget,
  focusRequest,
  onBattleReport,
  leftCollapsed = false,
  rightCollapsed = false,
  onEscapeKey,
  onQuickRightClick,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapDragRef = useRef(false);
  const lastBoardKeyRef = useRef<string | null>(null);
  const reinforceRingsRef = useRef<Array<{ x: number; y: number; bornAt: number; color?: string }>>([]);
  const clashesRef = useRef<ActiveClashAnim[]>([]);
  const riftBeamsRef = useRef<ActiveRiftBeamAnim[]>([]);
  const pressedKeysRef = useRef<Set<string>>(new Set());

  // Camera state in ref for 60fps silky-smooth animation without React re-renders
  const camRef = useRef({
    x: 0,
    y: 0,
    zoom: 0.72,
    initialized: false,
  });
  const cameraTargetRef = useRef<{ x: number; y: number; zoom: number } | null>(null);

  const dragRef = useRef({
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    camStartX: 0,
    camStartY: 0,
  });
  // Multi-touch pointer tracking for pinch-to-zoom & simultaneous two-finger pan
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef({
    active: false,
    lastDist: 0,
    lastMidX: 0,
    lastMidY: 0,
  });
  const suppressClickRef = useRef(false);

  const hoveredRef = useRef<{ q: number; r: number } | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    x: number;
    y: number;
    tile: TileState;
    rift?: RiftDungeon;
  } | null>(null);
  const [minimapCollapsed, setMinimapCollapsed] = useState(false);

  // Preload all crisp transparent 16-bit pixel sprites once
  const imagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const juiceRef = useRef<JuiceEngine | null>(null);
  if (!juiceRef.current) {
    juiceRef.current = new JuiceEngine();
  }
  const lastEventIdRef = useRef<number>(-1);

  useEffect(() => {
    const map = imagesRef.current;
    for (const url of ALL_SPRITE_URLS) {
      if (map.has(url)) continue;
      const img = new Image();
      img.src = url;
      img.onload = () => {
        map.set(url, img);
      };
    }
  }, []);

  // Trigger JuiceEngine VFX + SoundEngine SFX on every NEW event in realm.recentEvents
  useEffect(() => {
    if (!snapshot || !juiceRef.current) return;
    const events = snapshot.recentEvents ?? [];
    if (events.length === 0) return;

    const maxId = events.reduce((acc, ev) => (ev.id > acc ? ev.id : acc), -1);
    // Reset cursor when switching shards so old events from the new shard don't burst at once
    const boardKey = `${snapshot.realmId ?? 1}:${snapshot.gridSize}`;
    if (lastBoardKeyRef.current !== boardKey) {
      lastBoardKeyRef.current = boardKey;
      lastEventIdRef.current = maxId;
      return;
    }

    // Seed cursor on first load so historical events don't blast bursts/audio
    if (lastEventIdRef.current < 0) {
      lastEventIdRef.current = maxId;
      return;
    }

    const fresh = events
      .filter((ev) => ev.id > lastEventIdRef.current)
      .sort((a, b) => a.id - b.id);
    if (fresh.length === 0) return;
    lastEventIdRef.current = maxId;

    const juice = juiceRef.current;

    const resolveEventWorldPos = (ev: GameEvent): { x: number; y: number } => {
      const p = ev.payload ?? {};
      if (typeof p.targetQ === 'number' && typeof p.targetR === 'number') {
        return axialToPixel(p.targetQ, p.targetR);
      }
      if (typeof p.q === 'number' && typeof p.r === 'number') {
        return axialToPixel(p.q, p.r);
      }
      if (typeof p.fromQ === 'number' && typeof p.fromR === 'number') {
        return axialToPixel(p.fromQ, p.fromR);
      }
      if (typeof p.riftId === 'string') {
        const rf = snapshot.rifts.find((r) => r.id === p.riftId);
        if (rf) return axialToPixel(rf.q, rf.r);
      }
      const match = ev.summary.match(/\((\d+),(\d+)\)/);
      if (match) {
        return axialToPixel(Number(match[1]), Number(match[2]));
      }
      return getBoardCenter(snapshot.gridSize);
    };

    for (const ev of fresh) {
      const { x: wx, y: wy } = resolveEventWorldPos(ev);
      const p = ev.payload ?? {};

      switch (ev.type) {
        case 'stronghold_claimed':
          juice.spawnBurst(wx, wy, 'confetti', 26);
          juice.spawnBurst(wx, wy, 'zk', 10);
          juice.spawnPopup(wx, wy - 28, 'KEEP CLAIMED!', '#5eead4', { size: 11 });
          juice.triggerShake(4, 220);
          sound.playClaimKeep();
          break;
        case 'structure_upgraded':
          juice.spawnBurst(wx, wy, 'confetti', 16);
          juice.spawnPopup(wx, wy - 26, `LV.${typeof p.level === 'number' ? p.level : '+'}!`, '#fde047', { size: 11 });
          sound.playUpgrade();
          break;
        case 'recruit_started':
          juice.spawnBurst(wx, wy, 'coins', 7);
          juice.spawnPopup(wx, wy - 22, '+TRAINING', '#86efac', { size: 9 });
          sound.playRecruit();
          break;
        case 'recruit_completed':
          juice.spawnBurst(wx, wy, 'confetti', 10);
          juice.spawnPopup(wx, wy - 22, 'SQUAD READY!', '#bef264', { size: 9 });
          sound.playRecruit();
          break;
        case 'garrison_committed':
          juice.spawnBurst(wx, wy, 'zk', 18);
          juice.spawnPopup(wx, wy - 28, 'ZK SEALED!', '#c084fc', { size: 11 });
          sound.playZkForge();
          break;
        case 'tile_harvested': {
          const gold = typeof p.harvestedGold === 'number' ? Math.round(p.harvestedGold) : 0;
          const ess = typeof p.harvestedEssence === 'number' ? Math.round(p.harvestedEssence) : 0;
          juice.spawnBurst(wx, wy, 'coins', 16);
          juice.spawnPopup(wx, wy - 24, gold > 0 ? `+${gold} GLD` : '+HARVEST!', '#facc15', { size: 11 });
          if (ess > 0) {
            juice.spawnPopup(wx, wy - 44, `+${ess} ESS`, '#f472b6', { size: 10 });
          }
          sound.playLootBurst();
          break;
        }
        case 'domain_harvested': {
          const tilesList = Array.isArray(p.tiles)
            ? (p.tiles as Array<{ q?: number; r?: number; gold?: number; essence?: number }>)
            : [];
          if (tilesList.length > 0) {
            for (const item of tilesList) {
              if (typeof item.q !== 'number' || typeof item.r !== 'number') continue;
              const pos = axialToPixel(item.q, item.r);
              const g = typeof item.gold === 'number' ? Math.round(item.gold) : 0;
              const e = typeof item.essence === 'number' ? Math.round(item.essence) : 0;
              juice.spawnBurst(pos.x, pos.y, 'coins', 12);
              if (g > 0) {
                juice.spawnPopup(pos.x, pos.y - 24, `+${g}g`, '#fde047', { size: 11 });
              }
              if (e > 0) {
                juice.spawnPopup(pos.x, pos.y - 42, `+${e}e`, '#f472b6', { size: 10 });
              }
            }
          } else {
            const totalGold = typeof p.totalGold === 'number' ? Math.round(p.totalGold) : 0;
            juice.spawnBurst(wx, wy, 'coins', 20);
            juice.spawnPopup(wx, wy - 26, totalGold > 0 ? `+${totalGold}g` : '+HARVEST!', '#fde047', { size: 12 });
          }
          sound.playLootBurst();
          break;
        }
        case 'scout_requested':
          juice.spawnBurst(wx, wy, 'zk', 10);
          juice.spawnPopup(wx, wy - 24, 'SCOUT PING', '#38bdf8', { size: 10 });
          sound.playScoutPing();
          break;
        case 'scout_answered': {
          const yes = Boolean(p.meetsThreshold);
          juice.spawnBurst(wx, wy, 'zk', 12);
          juice.spawnPopup(wx, wy - 24, yes ? 'YES ✓ ZK' : 'NO ✗ ZK', yes ? '#5eead4' : '#fb7185', { size: 10 });
          sound.playZkForge();
          break;
        }
        case 'stealth_march_launched':
          juice.spawnBurst(wx, wy, 'zk', 12);
          juice.spawnPopup(wx, wy - 26, 'STEALTH!', '#fb923c', { size: 10 });
          sound.playMarchLaunch();
          break;
        case 'siege_arrived':
          juice.spawnBurst(wx, wy, 'clash', 20);
          juice.spawnPopup(wx, wy - 28, 'SIEGE!', '#fb7185', { size: 12 });
          juice.triggerShake(5.5, 280);
          sound.playMarchLaunch();
          break;
        case 'troops_reinforced':
        case 'march_reinforced': {
          const added = typeof p.addedUnits === 'number' ? p.addedUnits : null;
          juice.spawnBurst(wx, wy, 'confetti', 18);
          juice.spawnBurst(wx, wy, 'zk', 8);
          reinforceRingsRef.current.push({ x: wx, y: wy, bornAt: performance.now() });
          juice.spawnPopup(
            wx,
            wy - 28,
            added !== null ? `+${added} TROOPS!` : 'REINFORCED!',
            '#34d399',
            { size: 11.5 },
          );
          sound.playRecruit();
          break;
        }
        case 'battle_resolved':
        case 'pvp_battle_resolved':
        case 'neutral_battle_resolved':
        case 'rift_battle_resolved': {
          const report = (p.battleReport ?? null) as BattleReportPayload | null;
          if (report && onBattleReport) {
            onBattleReport(report);
          }
          const combat = (p.combat ?? report ?? null) as {
            attackerWins?: boolean;
            trapTriggered?: string | null;
            critMultiplierBps?: number;
          } | null;
          const attackerWon = Boolean(combat?.attackerWins);
          if (combat?.trapTriggered) {
            juice.spawnBurst(wx, wy, 'rift', 14);
            juice.spawnPopup(wx, wy - 48, 'TRAP!', '#f472b6', { size: 11 });
            sound.playTrapSpring();
          }
          juice.spawnBurst(wx, wy, 'clash', 22);
          const critBps = typeof combat?.critMultiplierBps === 'number' ? combat.critMultiplierBps : 10000;
          if (critBps >= 10600) {
            juice.spawnPopup(
              wx + 18,
              wy - 10,
              `CRIT ${(critBps / 10000).toFixed(2)}×!`,
              '#fde047',
              { size: 9.5 },
            );
          }
          const isMineDefender = Boolean(myAddress && p.defender === myAddress);
          const wonForSound = isMineDefender ? !attackerWon : attackerWon;
          const isRiftBattle = ev.type === 'rift_battle_resolved' || Boolean(report?.isRift);
          const label =
            isRiftBattle && attackerWon
              ? 'RIFT CLAIMED!'
              : report?.deedTransferred && attackerWon
                ? 'DEED CAPTURED!'
                : attackerWon
                  ? 'VICTORY!'
                  : 'DEFENDED!';
          const subCallout = combat?.trapTriggered
            ? String(combat.trapTriggered).toUpperCase().includes('SPIKE')
              ? 'SPIKY PIT!'
              : String(combat.trapTriggered).toUpperCase().includes('SNARE')
                ? 'FIZZLE SNARE!'
                : `${String(combat.trapTriggered).toUpperCase()}!`
            : critBps >= 10600
              ? `CRIT ${(critBps / 10000).toFixed(2)}×!`
              : null;

          // Visceral 1.25s On-Hex Clash Animation (two pixel sprites lunging, rotating star flash, winner bounces!)
          const atkUnit = report?.attackerSquad
            ? getDominantUnit(report.attackerSquad, 'raider')
            : 'raider';
          const atkUrl = UNIT_SPRITES[atkUnit].idle;
          let defUrl: string;
          if (isRiftBattle) {
            const rf =
              typeof p.targetQ === 'number' && typeof p.targetR === 'number'
                ? snapshot.rifts.find((r) => r.q === p.targetQ && r.r === p.targetR)
                : null;
            defUrl = MOB_SPRITES[getRiftMobKind(rf?.tier ?? 1)];
          } else if (ev.type === 'neutral_battle_resolved') {
            const tq = typeof p.targetQ === 'number' ? p.targetQ : 0;
            const tr = typeof p.targetR === 'number' ? p.targetR : 0;
            defUrl = MOB_SPRITES[getNeutralMobKind(tq, tr)];
          } else if (report?.defenderSquad && totalSquadUnits(report.defenderSquad) > 0) {
            defUrl = UNIT_SPRITES[getDominantUnit(report.defenderSquad, 'vanguard')].idle;
          } else {
            defUrl = UNIT_SPRITES.vanguard.idle;
          }
          clashesRef.current.push({
            x: wx,
            y: wy,
            bornAt: performance.now(),
            durationMs: 1250,
            attackerUrl: atkUrl,
            defenderUrl: defUrl,
            attackerWon,
            callout: label,
            subCallout,
          });

          juice.spawnPopup(wx, wy - 28, label, attackerWon ? '#fde047' : '#5eead4', { size: 12 });
          if (attackerWon) {
            juice.spawnBurst(wx, wy, 'confetti', 14);
          }
          juice.triggerShake(6.5, 320);
          sound.playBattleResult(wonForSound);
          break;
        }
        case 'rift_spawned':
        case 'rift_opened':
          juice.spawnBurst(wx, wy, 'rift', 22);
          juice.spawnPopup(wx, wy - 28, ev.type === 'rift_spawned' ? 'RIFT TEAR!' : 'RIFT OPEN!', '#f472b6', { size: 11 });
          juice.triggerShake(4.5, 260);
          sound.playRiftSpawn();
          break;
        case 'rift_guardian_surge':
        case 'rift_surge': {
          const repelled = p.repelled === true;
          if (ev.type === 'rift_surge' && repelled) {
            const g = typeof p.rewardGold === 'number' ? Math.round(p.rewardGold) : 0;
            juice.spawnBurst(wx, wy, 'coins', 14);
            juice.spawnPopup(wx, wy - 28, g > 0 ? `SURGE HELD! +${g}g` : 'SURGE HELD!', '#5eead4', { size: 10 });
            sound.playLootBurst();
          } else {
            juice.spawnBurst(wx, wy, 'clash', 14);
            juice.spawnPopup(wx, wy - 26, ev.type === 'rift_surge' ? 'SURGE HIT!' : 'SURGE!', '#fb7185', { size: 10 });
            juice.triggerShake(3.5, 200);
            sound.playTrapSpring();
          }
          break;
        }
        case 'relic_equipped':
          juice.spawnBurst(wx, wy, 'zk', 14);
          juice.spawnBurst(wx, wy, 'coins', 10);
          juice.spawnPopup(wx, wy - 30, 'RELIC EQUIPPED!', '#fde047', { size: 10.5 });
          sound.playUpgrade();
          break;
        case 'rift_collapse_ready':
          juice.spawnBurst(wx, wy, 'coins', 14);
          juice.spawnPopup(wx, wy - 26, 'LOOT READY!', '#fde047', { size: 10 });
          sound.playLootBurst();
          break;
        case 'rift_collapsed':
          riftBeamsRef.current.push({
            x: wx,
            y: wy,
            bornAt: performance.now(),
            durationMs: 1400,
            seed: Math.random() * 100,
          });
          juice.spawnBurst(wx, wy, 'coins', 22);
          juice.spawnBurst(wx, wy, 'confetti', 24);
          juice.spawnPopup(wx, wy - 30, 'RELIC MINTED!', '#fef08a', { size: 12 });
          juice.triggerShake(5, 280);
          sound.playLootBurst();
          break;
        case 'rift_delved': {
          const choice = p.choice === 'smash_boss' ? 'smash_boss' : 'sneak_vault';
          const success = p.success !== false;
          const g = typeof p.rewardGold === 'number' ? Math.round(p.rewardGold) : 0;
          const e = typeof p.rewardEssence === 'number' ? Math.round(p.rewardEssence) : 0;
          const rewardText = [g > 0 ? `+${g}g` : '', e > 0 ? `+${e}e` : ''].filter(Boolean).join(' ');
          if (choice === 'smash_boss') {
            juice.spawnBurst(wx, wy, success ? 'confetti' : 'clash', 22);
            juice.spawnBurst(wx, wy, 'coins', success ? 14 : 8);
            if (success) {
              juice.spawnPopup(wx, wy - 30, rewardText ? `${rewardText}!` : 'BOSS SMASHED!', '#fde047', { size: 12 });
              juice.spawnPopup(wx, wy - 48, 'EMPOWERED RELIC!', '#f0abfc', { size: 9.5 });
              juice.triggerShake(4.5, 220);
              sound.playLootBurst();
            } else {
              juice.spawnPopup(wx, wy - 30, rewardText || 'BRUISED!', '#fb923c', { size: 11 });
              juice.triggerShake(5, 240);
              sound.playBattleResult(false);
            }
          } else {
            juice.spawnBurst(wx, wy, 'coins', 18);
            juice.spawnBurst(wx, wy, 'zk', 10);
            juice.spawnPopup(wx, wy - 30, rewardText ? `${rewardText}!` : '+LOOT!', '#5eead4', { size: 11.5 });
            juice.spawnPopup(wx, wy - 48, '+20s STABILITY', '#99f6e4', { size: 9.5 });
            sound.playLootBurst();
          }
          break;
        }
        case 'bounty_claimed':
          juice.spawnBurst(wx, wy, 'coins', 16);
          juice.spawnPopup(wx, wy - 24, '+BOUNTY!', '#facc15', { size: 10 });
          sound.playLootBurst();
          break;
        case 'treaty_broken':
          juice.spawnBurst(wx, wy, 'clash', 16);
          juice.spawnPopup(wx, wy - 28, 'OATHBROKEN!', '#fb7185', { size: 11 });
          juice.triggerShake(5, 260);
          sound.playTrapSpring();
          break;
        case 'cataclysm_rotated':
          juice.spawnBurst(wx, wy, 'rift', 22);
          juice.spawnPopup(wx, wy - 30, 'CATACLYSM!', '#f0abfc', { size: 12 });
          juice.triggerShake(4, 240);
          sound.playRiftSpawn();
          break;
        case 'shard_crowned':
          juice.spawnBurst(wx, wy, 'confetti', 34);
          juice.spawnBurst(wx, wy, 'coins', 24);
          juice.spawnPopup(wx, wy - 34, 'SHARD CROWNED!', '#fde047', { size: 13 });
          juice.triggerShake(5.5, 320);
          sound.playLootBurst();
          break;
      }
    }
  }, [snapshot, myAddress, onBattleReport]);

  // Keep latest props accessible inside animation loop
  const stateRef = useRef({
    snapshot,
    myAddress,
    selectedCoord,
    targetingFrom,
    targetingMaxRange,
    leftCollapsed,
    rightCollapsed,
    onEscapeKey,
    onSelectTile,
  });
  stateRef.current = {
    snapshot,
    myAddress,
    selectedCoord,
    targetingFrom,
    targetingMaxRange,
    leftCollapsed,
    rightCollapsed,
    onEscapeKey,
    onSelectTile,
  };

  const getViewportLayout = (rectW: number, rectH: number, mode: 'fit' | 'focus') => {
    const leftReserve = stateRef.current.leftCollapsed
      ? 24
      : rectW >= 1180
        ? 352
        : rectW >= 900
          ? 312
          : 16;
    const rightReserve = stateRef.current.rightCollapsed
      ? 24
      : rectW >= 1180
        ? 387
        : rectW >= 900
          ? 342
          : 16;
    const topReserve = mode === 'fit' ? 124 : 74;
    // Extra ~92px bottom reserve in focus/pan mode so bottom-row hexes (r = 13..15)
    // and their YOU badges sit well above the bottom zoom bar and BattleReportCard dock.
    const bottomReserve =
      mode === 'fit' ? 96 : Math.min(176, Math.max(84, rectH * 0.25));
    const centerScreenX =
      rectW >= 900 ? leftReserve + (rectW - leftReserve - rightReserve) / 2 : rectW / 2;
    const centerScreenY = topReserve + Math.max(100, rectH - topReserve - bottomReserve) / 2;
    return {
      leftReserve,
      rightReserve,
      topReserve,
      bottomReserve,
      centerScreenX,
      centerScreenY,
    };
  };

  const clampCamera = (
    x: number,
    y: number,
    zoom: number,
    rectW: number,
    rectH: number,
    gridSize: number,
  ) => {
    const bounds = getBoardBounds(gridSize);
    const { centerScreenX, centerScreenY } = getViewportLayout(rectW, rectH, 'focus');
    const slack = 48;
    const minX = centerScreenX - bounds.maxX * zoom - slack;
    const maxX = centerScreenX - bounds.minX * zoom + slack;
    const minY = centerScreenY - bounds.maxY * zoom - slack;
    const maxY = centerScreenY - bounds.minY * zoom + slack;
    return {
      x: Math.max(minX, Math.min(maxX, x)),
      y: Math.max(minY, Math.min(maxY, y)),
    };
  };

  const resetCamera = (immediate = false) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const gridSize = stateRef.current.snapshot?.gridSize ?? 16;
    const bounds = getBoardBounds(gridSize);
    const center = getBoardCenter(gridSize);
    const { leftReserve, rightReserve, topReserve, bottomReserve, centerScreenX, centerScreenY } =
      getViewportLayout(rect.width, rect.height, 'fit');
    const availW = Math.max(300, rect.width - leftReserve - rightReserve - 16);
    const availH = Math.max(260, rect.height - topReserve - bottomReserve);
    const fitZoom = Math.min(1.06, Math.max(MIN_ZOOM, Math.min(availW / bounds.width, availH / bounds.height)));
    const next = {
      x: centerScreenX - center.x * fitZoom,
      y: centerScreenY - center.y * fitZoom,
      zoom: fitZoom,
    };
    if (immediate || !camRef.current.initialized) {
      cameraTargetRef.current = null;
      camRef.current = { ...next, initialized: true };
    } else {
      cameraTargetRef.current = next;
    }
  };

  const focusCoord = (q: number, r: number, targetZoom?: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const gridSize = stateRef.current.snapshot?.gridSize ?? 16;
    const p = axialToPixel(q, r);
    const baseZoom = cameraTargetRef.current?.zoom ?? camRef.current.zoom;
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, targetZoom ?? Math.max(baseZoom, 1.08)));
    const { centerScreenX, centerScreenY } = getViewportLayout(rect.width, rect.height, 'focus');
    const clamped = clampCamera(
      centerScreenX - p.x * z,
      centerScreenY - p.y * z,
      z,
      rect.width,
      rect.height,
      gridSize,
    );
    const next = {
      x: clamped.x,
      y: clamped.y,
      zoom: z,
    };
    if (!camRef.current.initialized) {
      cameraTargetRef.current = null;
      camRef.current = { ...next, initialized: true };
    } else {
      cameraTargetRef.current = next;
    }
  };

  const panFromMinimap = (clientX: number, clientY: number, smooth = false) => {
    const mm = minimapCanvasRef.current;
    const main = canvasRef.current;
    const snap = stateRef.current.snapshot;
    if (!mm || !main || !snap) return;
    const mmRect = mm.getBoundingClientRect();
    const mainRect = main.getBoundingClientRect();
    const bounds = getBoardBounds(snap.gridSize);
    const pad = 6;
    const innerW = Math.max(1, mmRect.width - pad * 2);
    const innerH = Math.max(1, mmRect.height - pad * 2);
    const scale = Math.min(innerW / bounds.width, innerH / bounds.height);
    const offX = (mmRect.width - bounds.width * scale) / 2;
    const offY = (mmRect.height - bounds.height * scale) / 2;

    const mx = clientX - mmRect.left;
    const my = clientY - mmRect.top;
    const wx = Math.max(bounds.minX, Math.min(bounds.maxX, (mx - offX) / scale + bounds.minX));
    const wy = Math.max(bounds.minY, Math.min(bounds.maxY, (my - offY) / scale + bounds.minY));

    const { centerScreenX, centerScreenY } = getViewportLayout(
      mainRect.width,
      mainRect.height,
      'focus',
    );
    const z = camRef.current.zoom;
    const clamped = clampCamera(
      centerScreenX - wx * z,
      centerScreenY - wy * z,
      z,
      mainRect.width,
      mainRect.height,
      snap.gridSize,
    );
    const next = {
      x: clamped.x,
      y: clamped.y,
      zoom: z,
    };
    if (smooth && camRef.current.initialized) {
      cameraTargetRef.current = next;
    } else {
      cameraTargetRef.current = null;
      camRef.current = { ...next, initialized: true };
    }
  };

  // Auto-refit camera cleanly whenever shard or gridSize changes!
  const cameraFitKey = snapshot ? `${snapshot.realmId ?? 1}:${snapshot.gridSize}` : null;
  useEffect(() => {
    if (!cameraFitKey) return;
    resetCamera(true);
  }, [cameraFitKey]);

  useEffect(() => {
    if (focusRequest) {
      focusCoord(focusRequest.q, focusRequest.r, Math.max(camRef.current.zoom, 1.08));
    }
  }, [focusRequest]);

  // Tactile RTS keyboard navigation: WASD / Arrows pan, H = My Keep, F = Fit, Esc = cancel/close
  useEffect(() => {
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stateRef.current.onEscapeKey?.();
        return;
      }
      if (isEditable(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'w' || k === 'a' || k === 's' || k === 'd' || k.startsWith('arrow')) {
        e.preventDefault();
        cameraTargetRef.current = null;
        pressedKeysRef.current.add(k);
        return;
      }
      if (k === 'f') {
        e.preventDefault();
        resetCamera(false);
        return;
      }
      if (k === 'h') {
        const snap = stateRef.current.snapshot;
        const addr = stateRef.current.myAddress;
        if (!snap || !addr) return;
        const sh =
          snap.tiles.find((t) => t.owner === addr && t.isStronghold) ||
          snap.tiles.find((t) => t.owner === addr);
        if (sh) {
          e.preventDefault();
          focusCoord(sh.q, sh.r, 1.12);
          stateRef.current.onSelectTile(sh.q, sh.r);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      pressedKeysRef.current.delete(e.key.toLowerCase());
    };

    const onBlur = () => {
      pressedKeysRef.current.clear();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Convert screen coordinates to tile coordinate
  const hitTestTile = (clientX: number, clientY: number): TileState | null => {
    const canvas = canvasRef.current;
    const snap = stateRef.current.snapshot;
    if (!canvas || !snap) return null;
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const wx = (sx - camRef.current.x) / camRef.current.zoom;
    const wy = (sy - camRef.current.y) / camRef.current.zoom;

    let best: TileState | null = null;
    let bestDist = HEX_SIZE * 0.96;
    for (const tile of snap.tiles) {
      const p = axialToPixel(tile.q, tile.r);
      const d = Math.hypot(wx - p.x, wy - p.y);
      if (d < bestDist) {
        bestDist = d;
        best = tile;
      }
    }
    return best;
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastFrameMs = performance.now();

    const getImg = (url: string): HTMLImageElement | null => {
      const img = imagesRef.current.get(url);
      return img && img.complete && img.naturalWidth > 0 ? img : null;
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!camRef.current.initialized) {
        resetCamera(true);
      }
    };

    resize();
    window.addEventListener('resize', resize);

    const drawBiomeDecor = (tile: TileState, cx: number, cy: number, t: number) => {
      const seed = (tile.q * 37 + tile.r * 53) % 17;
      const propUrl = BIOME_PROPS[tile.biome];
      const propImg = getImg(propUrl);

      ctx.save();
      ctx.imageSmoothingEnabled = false;

      const hasProp = (((tile.q * 13 + tile.r * 29) & 0x7fffffff) % 100) < 55;
      if (propImg && hasProp) {
        const flip = seed % 2 === 0 ? 1 : -1;
        const ox = ((seed % 5) - 2) * 2.2;
        const oy = (((seed * 3) % 3) - 1) * 1.8 - 2;
        const size = 38;
        ctx.save();
        ctx.globalAlpha = 0.84;
        ctx.translate(cx + ox, cy + oy);
        ctx.scale(flip, 1);
        ctx.drawImage(propImg, -size / 2, -size / 2, size, size);
        ctx.restore();
      }

      // Subtle living pixel ambient sparkle accents for Marsh & Ashlands
      if (tile.biome === 'marsh') {
        const glow = 0.35 + 0.55 * Math.sin(t * 2.5 + seed);
        ctx.fillStyle = `rgba(153, 246, 228, ${glow})`;
        ctx.fillRect(cx + 12, cy - 12 - Math.sin(t * 1.8 + seed) * 2, 3, 3);
      } else if (tile.biome === 'ashlands') {
        const pulse = 0.3 + 0.55 * Math.sin(t * 3.4 + seed);
        ctx.fillStyle = `rgba(244, 114, 182, ${pulse})`;
        ctx.fillRect(cx - 14, cy - 11 - Math.sin(t * 2.2 + seed) * 2.5, 3, 3);
      } else if (tile.biome === 'crags' && seed % 3 === 0) {
        const glint = Math.max(0, Math.sin(t * 3.0 + seed));
        if (glint > 0.72) {
          ctx.fillStyle = `rgba(254, 249, 195, ${(glint - 0.72) / 0.28})`;
          ctx.fillRect(cx + 10, cy - 10, 3, 3);
        }
      }

      ctx.restore();
    };

    const drawFogCloud = (cx: number, cy: number, t: number, seed: number) => {
      const driftX = Math.sin(t * 1.45 + seed) * 4.5;
      const driftY = Math.cos(t * 1.1 + seed * 0.7) * 1.8;
      const fogImg = getImg(FX_FOG_CLOUD);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      if (fogImg) {
        ctx.globalAlpha = 0.92;
        ctx.drawImage(fogImg, cx - 22 + driftX, cy - 10 + driftY, 44, 44);
      } else {
        ctx.fillStyle = 'rgba(232, 222, 255, 0.85)';
        ctx.strokeStyle = '#1b1438';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx + driftX, cy + 12 + driftY, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    };

    const drawOceanWaves = (w: number, h: number, t: number) => {
      // Deep twilight sea gradient
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.48, 80, w * 0.5, h * 0.5, Math.max(w, h) * 0.7);
      grad.addColorStop(0, '#1e355b');
      grad.addColorStop(0.55, '#171d40');
      grad.addColorStop(1, '#0d0a1f');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Animated pixel sea wave crests drifting gently
      ctx.save();
      const rowStep = 46;
      const colStep = 92;
      for (let ry = 18; ry < h + rowStep; ry += rowStep) {
        const rowShift = ((ry / rowStep) % 2) * (colStep * 0.5);
        for (let rx = -colStep; rx < w + colStep; rx += colStep) {
          const phase = rx * 0.02 + ry * 0.04;
          const wx = rx + rowShift + Math.sin(t * 0.8 + phase) * 14;
          const wy = ry + Math.cos(t * 1.15 + phase) * 2.5;
          const shimmer = 0.14 + 0.14 * Math.sin(t * 1.8 + phase * 1.7);
          ctx.fillStyle = `rgba(94, 234, 212, ${shimmer})`;
          // Crisp 3-step pixel wave crest
          ctx.fillRect(Math.round(wx), Math.round(wy), 12, 2);
          ctx.fillRect(Math.round(wx + 12), Math.round(wy - 2), 8, 2);
          ctx.fillRect(Math.round(wx + 20), Math.round(wy), 10, 2);
        }
      }

      // Twinkling distant sea stars
      for (let i = 0; i < 32; i++) {
        const sx = (((i * 197 + 43) % 1000) / 1000) * w;
        const sy = (((i * 311 + 89) % 1000) / 1000) * h;
        const twinkle = 0.16 + 0.44 * (0.5 + 0.5 * Math.sin(t * 1.9 + i * 1.3));
        ctx.fillStyle = i % 3 === 0 ? `rgba(251, 191, 36, ${twinkle})` : `rgba(196, 181, 253, ${twinkle})`;
        const sz = i % 4 === 0 ? 3 : 2;
        ctx.fillRect(Math.round(sx), Math.round(sy), sz, sz);
      }
      ctx.restore();
    };

    const drawCataclysmAtmosphere = (
      kind: NonNullable<RealmSnapshot['activeCataclysm']>['kind'],
      w: number,
      h: number,
      t: number,
    ) => {
      ctx.save();
      if (kind === 'eclipse_veil') {
        // Gentle violet veil wash + drifting shadow motes
        ctx.fillStyle = 'rgba(88, 28, 135, 0.12)';
        ctx.fillRect(0, 0, w, h);
        for (let i = 0; i < 28; i++) {
          const px = (((i * 173 + t * 18) % (w + 40)) + (w + 40)) % (w + 40) - 20;
          const py = ((i * 251 + Math.sin(t + i) * 35) % h + h) % h;
          const a = 0.25 + 0.35 * Math.sin(t * 2 + i);
          ctx.fillStyle = `rgba(216, 180, 254, ${a})`;
          const sz = i % 3 === 0 ? 4 : 3;
          ctx.fillRect(Math.round(px), Math.round(py), sz, sz);
        }
      } else if (kind === 'gilded_tide') {
        // Sparkling rising gold dust
        ctx.fillStyle = 'rgba(251, 191, 36, 0.06)';
        ctx.fillRect(0, 0, w, h);
        for (let i = 0; i < 30; i++) {
          const px = ((i * 199 + Math.sin(t * 1.2 + i) * 22) % w + w) % w;
          const py = ((i * 277 - t * (16 + (i % 4) * 5)) % h + h) % h;
          const glint = 0.3 + 0.6 * Math.abs(Math.sin(t * 3.1 + i));
          ctx.fillStyle = i % 2 === 0 ? `rgba(254, 240, 138, ${glint})` : `rgba(251, 191, 36, ${glint})`;
          ctx.fillRect(Math.round(px), Math.round(py), 3, 3);
        }
      } else if (kind === 'blood_moon') {
        // Crimson moon ember flecks
        ctx.fillStyle = 'rgba(190, 18, 60, 0.1)';
        ctx.fillRect(0, 0, w, h);
        for (let i = 0; i < 30; i++) {
          const px = ((i * 163 + t * 14) % w + w) % w;
          const py = ((i * 239 - t * (20 + (i % 5) * 4)) % h + h) % h;
          const glow = 0.3 + 0.55 * Math.sin(t * 3.6 + i);
          ctx.fillStyle = i % 3 === 0 ? `rgba(251, 146, 60, ${glow})` : `rgba(251, 113, 133, ${glow})`;
          ctx.fillRect(Math.round(px), Math.round(py), 3, 3);
        }
      } else if (kind === 'rift_tempest') {
        // Crackling cyan-magenta sparks
        ctx.fillStyle = 'rgba(14, 116, 144, 0.08)';
        ctx.fillRect(0, 0, w, h);
        for (let i = 0; i < 24; i++) {
          const px = ((i * 227 + t * 28) % w + w) % w;
          const py = ((i * 181 + Math.sin(t * 4 + i) * 30) % h + h) % h;
          const flash = Math.sin(t * 9 + i * 2.1);
          if (flash > 0.35) {
            ctx.fillStyle = i % 2 === 0 ? 'rgba(103, 232, 249, 0.78)' : 'rgba(244, 114, 182, 0.78)';
            ctx.fillRect(Math.round(px), Math.round(py), 4, 2);
            ctx.fillRect(Math.round(px + 2), Math.round(py - 2), 2, 4);
          }
        }
      }
      ctx.restore();
    };

    const render = (nowMs: number) => {
      const dtMs = Math.max(0, Math.min(100, nowMs - lastFrameMs));
      lastFrameMs = nowMs;
      const t = nowMs / 1000;
      const juice = juiceRef.current!;
      juice.update(dtMs);
      const shake = juice.shakeOffset;

      const rect = canvas.getBoundingClientRect();

      // Smooth keyboard camera pan (WASD / Arrow keys)
      if (pressedKeysRef.current.size > 0) {
        cameraTargetRef.current = null;
        const panSpeed = 480 * (dtMs / 1000);
        const keys = pressedKeysRef.current;
        if (keys.has('w') || keys.has('arrowup')) camRef.current.y += panSpeed;
        if (keys.has('s') || keys.has('arrowdown')) camRef.current.y -= panSpeed;
        if (keys.has('a') || keys.has('arrowleft')) camRef.current.x += panSpeed;
        if (keys.has('d') || keys.has('arrowright')) camRef.current.x -= panSpeed;
        const gridSize = stateRef.current.snapshot?.gridSize ?? 16;
        const clamped = clampCamera(
          camRef.current.x,
          camRef.current.y,
          camRef.current.zoom,
          rect.width,
          rect.height,
          gridSize,
        );
        camRef.current.x = clamped.x;
        camRef.current.y = clamped.y;
      } else if (cameraTargetRef.current) {
        const target = cameraTargetRef.current;
        const tLerp = 1 - Math.exp(-dtMs * 0.012);
        camRef.current.x += (target.x - camRef.current.x) * tLerp;
        camRef.current.y += (target.y - camRef.current.y) * tLerp;
        camRef.current.zoom += (target.zoom - camRef.current.zoom) * tLerp;
        if (
          Math.abs(target.x - camRef.current.x) < 0.35 &&
          Math.abs(target.y - camRef.current.y) < 0.35 &&
          Math.abs(target.zoom - camRef.current.zoom) < 0.001
        ) {
          camRef.current.x = target.x;
          camRef.current.y = target.y;
          camRef.current.zoom = target.zoom;
          cameraTargetRef.current = null;
        }
      }

      ctx.clearRect(0, 0, rect.width, rect.height);

      // Playful animated twilight ocean waves
      drawOceanWaves(rect.width, rect.height, t);

      const {
        snapshot: snap,
        myAddress: myAddr,
        selectedCoord: sel,
        targetingFrom: tFrom,
        targetingMaxRange: maxRange,
      } = stateRef.current;

      if (!snap) {
        ctx.fillStyle = '#c4b5fd';
        ctx.font = '700 18px Fredoka, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Connecting to HEX & DAGGER World Node…', rect.width / 2, rect.height / 2);
        rafId = requestAnimationFrame(render);
        return;
      }

      const cam = camRef.current;
      ctx.save();
      ctx.translate(cam.x + shake.x, cam.y + shake.y);
      ctx.scale(cam.zoom, cam.zoom);

      // Build quick lookup maps
      const riftByCoord = new Map<string, RiftDungeon>();
      for (const rf of snap.rifts) {
        if (rf.status !== 'collapsed') {
          riftByCoord.set(`${rf.q},${rf.r}`, rf);
        }
      }
      const tileByCoord = new Map<string, TileState>();
      for (const tile of snap.tiles) {
        tileByCoord.set(`${tile.q},${tile.r}`, tile);
      }
      // Track focused/adjacent & targeted coordinates so wilderness (q,r) labels stay decluttered
      const hoveredCoord = hoveredRef.current;
      const coordFocusSet = new Set<string>();
      const targetedCoordSet = new Set<string>();
      if (hoveredCoord) {
        coordFocusSet.add(`${hoveredCoord.q},${hoveredCoord.r}`);
        for (const nb of oddRNeighbors(hoveredCoord.q, hoveredCoord.r, snap.gridSize)) {
          coordFocusSet.add(`${nb.q},${nb.r}`);
        }
      }
      if (sel) {
        coordFocusSet.add(`${sel.q},${sel.r}`);
        for (const nb of oddRNeighbors(sel.q, sel.r, snap.gridSize)) {
          coordFocusSet.add(`${nb.q},${nb.r}`);
        }
      }
      if (tFrom) {
        targetedCoordSet.add(`${tFrom.q},${tFrom.r}`);
      }
      for (const march of snap.marches) {
        if (march.status === 'resolved' || march.status === 'expired') continue;
        let mq = march.revealedTargetQ;
        let mr = march.revealedTargetR;
        if (mq === undefined && myAddr && march.attacker === myAddr) {
          const mw = getMarchWitness(myAddr, march.id, march.marchCommitment);
          if (mw) {
            mq = mw.targetQ;
            mr = mw.targetR;
          }
        }
        if (mq !== undefined && mr !== undefined) {
          targetedCoordSet.add(`${mq},${mr}`);
        }
      }

      const myLordSnap = myAddr ? snap.lords[myAddr] : null;
      const myWarbandId = myLordSnap?.warbandId ?? null;
      const pinnedIntelByCoord = new Map<string, PinnedZkIntel[]>();
      const allPinnedIntel = (snap as ExtendedSnapshotWithIntel).pinnedIntel ?? [];
      if (myAddr && allPinnedIntel.length > 0) {
        for (const intel of allPinnedIntel) {
          const visible =
            intel.scoutedBy === myAddr || (myWarbandId !== null && intel.warbandId === myWarbandId);
          if (!visible) continue;
          const key = `${intel.q},${intel.r}`;
          const list = pinnedIntelByCoord.get(key);
          if (list) list.push(intel);
          else pinnedIntelByCoord.set(key, [intel]);
        }
      }

      // Sort tiles top-to-bottom so 3D cliff bevels layer cleanly
      const sortedTiles = [...snap.tiles].sort((a, b) => a.r - b.r || a.q - b.q);

      // 0) Coastal shallow-water hex shoreline bevel & animated lapping pixel foam under the island
      const foamPulse = 3 + Math.sin(t * 2.2) * 2.2;
      for (const tile of sortedTiles) {
        const { x: cx, y: cy } = axialToPixel(tile.q, tile.r);
        traceHex(ctx, cx, cy + 9, HEX_SIZE + 11 + foamPulse);
        ctx.fillStyle = 'rgba(45, 212, 191, 0.14)';
        ctx.fill();
      }
      for (const tile of sortedTiles) {
        const { x: cx, y: cy } = axialToPixel(tile.q, tile.r);
        traceHex(ctx, cx, cy + 8, HEX_SIZE + 4.5);
        ctx.fillStyle = 'rgba(103, 232, 249, 0.24)';
        ctx.fill();
      }

      // 1) Draw all hex tiles + biome decorations + ownership tints
      for (const tile of sortedTiles) {
        const { x: cx, y: cy } = axialToPixel(tile.q, tile.r);
        const meta = BIOME_META[tile.biome];
        const owner = tile.owner ? snap.lords[tile.owner] : null;

        const inTargetRange =
          tFrom !== null &&
          hexDistance(tFrom.q, tFrom.r, tile.q, tile.r) >= 1 &&
          hexDistance(tFrom.q, tFrom.r, tile.q, tile.r) <= maxRange;

        // 3D chunky beveled cliff extrusion
        traceHex(ctx, cx, cy + 7, HEX_SIZE - 1.5);
        ctx.fillStyle = meta.stroke;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#110c24';
        ctx.stroke();

        // Top tile surface
        traceHex(ctx, cx, cy, HEX_SIZE - 1.5);
        ctx.fillStyle = meta.fill;
        ctx.fill();

        // Top playful glossy bevel highlight
        ctx.save();
        ctx.clip();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.fillRect(cx - HEX_SIZE, cy - HEX_SIZE, HEX_SIZE * 2, HEX_SIZE * 0.85);
        ctx.restore();

        // Dim out-of-range tiles when targeting a stealth march
        if (tFrom && !inTargetRange && !(tFrom.q === tile.q && tFrom.r === tile.r)) {
          traceHex(ctx, cx, cy, HEX_SIZE - 1.5);
          ctx.fillStyle = 'rgba(13, 10, 28, 0.56)';
          ctx.fill();
        }

        // Biome micro-decorations
        if (!tile.owner && !riftByCoord.has(`${tile.q},${tile.r}`)) {
          drawBiomeDecor(tile, cx, cy, t);
        }

        // Owner color soft translucent wash (bold perimeter is drawn as unified Civilization-style outer border below!)
        if (owner) {
          traceHex(ctx, cx, cy, HEX_SIZE - 2.5);
          ctx.fillStyle = `${owner.color}2a`;
          ctx.fill();
        }

        // Calm base dark ink outline (hovered & selected dual-stroke highlights draw in Pass 1.4 above neighbors)
        traceHex(ctx, cx, cy, HEX_SIZE - 1.5);
        ctx.lineWidth = owner ? 1.5 : 1.8;
        ctx.strokeStyle = owner ? 'rgba(20, 15, 43, 0.45)' : '#140f2b';
        ctx.stroke();

        // Color-coded range-4 target reticle glow matching Circom stealth_march (hexDistance <= 4)
        if (inTargetRange) {
          const pulse = 0.65 + 0.35 * Math.sin(t * 5.2 + tile.q + tile.r);
          const riftHere = riftByCoord.get(`${tile.q},${tile.r}`);
          const tKind = classifyTargetTile(tile, riftHere, snap, myAddr);

          if (tKind === 'reinforce') {
            // Emerald Shield glow for owned / Warband / Claimed Rift tiles
            traceHex(ctx, cx, cy, HEX_SIZE - 4);
            ctx.fillStyle = `rgba(16, 185, 129, ${0.14 + pulse * 0.14})`;
            ctx.fill();
            traceHex(ctx, cx, cy, HEX_SIZE - 6);
            ctx.strokeStyle = `rgba(52, 211, 153, ${pulse})`;
            ctx.lineWidth = 3.5;
            ctx.stroke();

            // Crisp pulsing emerald shield outline
            ctx.save();
            ctx.strokeStyle = `rgba(167, 243, 208, ${pulse})`;
            ctx.lineWidth = 2;
            ctx.beginPath();
            const sr = 10 + pulse * 2;
            ctx.moveTo(cx, cy - sr);
            ctx.lineTo(cx + sr * 0.85, cy - sr * 0.55);
            ctx.lineTo(cx + sr * 0.72, cy + sr * 0.3);
            ctx.lineTo(cx, cy + sr);
            ctx.lineTo(cx - sr * 0.72, cy + sr * 0.3);
            ctx.lineTo(cx - sr * 0.85, cy - sr * 0.55);
            ctx.closePath();
            ctx.stroke();
            ctx.restore();
          } else if (tKind === 'rift') {
            // Magenta Rift glow for active Rift Dungeons
            traceHex(ctx, cx, cy, HEX_SIZE - 4);
            ctx.fillStyle = `rgba(236, 72, 153, ${0.16 + pulse * 0.18})`;
            ctx.fill();
            traceHex(ctx, cx, cy, HEX_SIZE - 6);
            ctx.strokeStyle = `rgba(244, 114, 182, ${pulse})`;
            ctx.lineWidth = 3.6;
            ctx.stroke();

            // Rotating diamond targeting reticle
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(t * 0.8);
            ctx.strokeStyle = `rgba(253, 224, 71, ${pulse})`;
            ctx.lineWidth = 2;
            const dr = 13 + pulse * 3;
            ctx.strokeRect(-dr / 2, -dr / 2, dr, dr);
            ctx.restore();
          } else {
            // Amber/Red Sword glow for neutral or rival tiles
            const isRivalHere = Boolean(tile.owner && tile.owner !== myAddr);
            traceHex(ctx, cx, cy, HEX_SIZE - 4);
            ctx.fillStyle = isRivalHere
              ? `rgba(244, 63, 94, ${0.16 + pulse * 0.16})`
              : `rgba(251, 146, 60, ${0.12 + pulse * 0.12})`;
            ctx.fill();
            traceHex(ctx, cx, cy, HEX_SIZE - 6);
            ctx.strokeStyle = isRivalHere
              ? `rgba(251, 113, 133, ${pulse})`
              : `rgba(251, 146, 60, ${pulse})`;
            ctx.lineWidth = 3.2;
            ctx.stroke();

            ctx.strokeStyle = `rgba(254, 240, 138, ${pulse})`;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(cx, cy, 11 + pulse * 3, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }

      // 1.35) Civilization-Style Outer Empire Borders: bold glowing faction border ONLY on exposed perimeter edges!
      for (const tile of sortedTiles) {
        if (!tile.owner) continue;
        const owner = snap.lords[tile.owner];
        if (!owner) continue;
        const { x: cx, y: cy } = axialToPixel(tile.q, tile.r);
        const pts = hexCorners(cx, cy, HEX_SIZE - 3.2);
        ctx.save();
        ctx.lineCap = 'round';
        for (let edgeIdx = 0; edgeIdx < 6; edgeIdx++) {
          const nbCoord = oddREdgeNeighbor(tile.q, tile.r, edgeIdx);
          const nbTile = tileByCoord.get(`${nbCoord.q},${nbCoord.r}`);
          if (nbTile && nbTile.owner === tile.owner) continue; // melt internal shared border!
          const a = pts[edgeIdx];
          const b = pts[(edgeIdx + 1) % 6];

          // Dark crisp ink casing underneath
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = 'rgba(12, 8, 28, 0.78)';
          ctx.lineWidth = 6.2;
          ctx.shadowBlur = 0;
          ctx.stroke();

          // Bold glowing faction outer perimeter
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = owner.color;
          ctx.lineWidth = 3.5;
          ctx.shadowColor = owner.color;
          ctx.shadowBlur = 8;
          ctx.stroke();
        }
        ctx.restore();
      }

      // 1.4) Crisp Hover & Selected Hex Rings drawn ABOVE neighboring cliffs & empire borders
      if (hoveredCoord && !(sel?.q === hoveredCoord.q && sel?.r === hoveredCoord.r)) {
        const hTile = tileByCoord.get(`${hoveredCoord.q},${hoveredCoord.r}`);
        if (hTile) {
          const { x: hx, y: hy } = axialToPixel(hTile.q, hTile.r);
          ctx.save();
          // Subtle warm-white surface lift
          traceHex(ctx, hx, hy, HEX_SIZE - 2.2);
          ctx.fillStyle = 'rgba(255, 251, 235, 0.12)';
          ctx.fill();
          // Crisp dark-ink casing + bright ivory highlight ring
          traceHex(ctx, hx, hy, HEX_SIZE - 1.8);
          ctx.lineJoin = 'round';
          ctx.lineWidth = 4.6;
          ctx.strokeStyle = '#0e0a20';
          ctx.stroke();
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = '#fffbeb';
          ctx.stroke();
          ctx.restore();
        }
      }

      if (sel) {
        const sTile = tileByCoord.get(`${sel.q},${sel.r}`);
        if (sTile) {
          const { x: sx, y: sy } = axialToPixel(sTile.q, sTile.r);
          const selBreath = 0.5 + 0.5 * Math.sin(t * 3.8);
          ctx.save();
          ctx.lineJoin = 'round';
          // Outer soft breathing golden halo
          traceHex(ctx, sx, sy, HEX_SIZE + 0.6 + selBreath * 2.6);
          ctx.strokeStyle = `rgba(253, 224, 71, ${0.24 + selBreath * 0.36})`;
          ctx.lineWidth = 2 + selBreath * 1.1;
          ctx.shadowColor = '#fde047';
          ctx.shadowBlur = 7 + selBreath * 8;
          ctx.stroke();
          ctx.shadowBlur = 0;

          // Dual-stroke crisp dark ink (#0e0a20) + bright golden (#fde047) animated pulse ring
          traceHex(ctx, sx, sy, HEX_SIZE - 1.5);
          ctx.lineWidth = 6.2;
          ctx.strokeStyle = '#0e0a20';
          ctx.stroke();

          ctx.lineWidth = 2.9 + selBreath * 0.7;
          ctx.strokeStyle = '#fde047';
          ctx.stroke();
          ctx.restore();
        }
      }

      // 1.45) 3 Pulsing Starter Hex Suggestions when player owns 0 Deeds ("SETTLE?")
      const myOwnedCount = myAddr ? snap.tiles.filter((tl) => tl.owner === myAddr).length : 0;
      if (myOwnedCount === 0) {
        const mid = (snap.gridSize - 1) / 2;
        const candidates = snap.tiles
          .filter((tl) => {
            if (tl.owner || riftByCoord.has(`${tl.q},${tl.r}`)) return false;
            if (tl.q < 1 || tl.r < 1 || tl.q > snap.gridSize - 2 || tl.r > snap.gridSize - 2) return false;
            const dCenter = Math.hypot(tl.q - mid, tl.r - mid);
            if (dCenter < 2.2 || dCenter > Math.max(4.5, snap.gridSize * 0.36)) return false;
            return tl.biome === 'meadow' || tl.biome === 'crags' || tl.biome === 'peaks';
          })
          .sort((a, b) => {
            const sa = (a.biome === 'meadow' ? 0 : 1) + Math.abs(Math.hypot(a.q - mid, a.r - mid) - 3.6);
            const sb = (b.biome === 'meadow' ? 0 : 1) + Math.abs(Math.hypot(b.q - mid, b.r - mid) - 3.6);
            return sa - sb;
          });
        const starterPicks: TileState[] = [];
        for (const c of candidates) {
          if (starterPicks.length >= 3) break;
          if (starterPicks.every((p) => hexDistance(p.q, p.r, c.q, c.r) >= 4)) {
            starterPicks.push(c);
          }
        }
        const sPulse = 0.5 + 0.5 * Math.sin(t * 3.8);
        for (const stTile of starterPicks) {
          const { x: sx, y: sy } = axialToPixel(stTile.q, stTile.r);
          ctx.save();
          traceHex(ctx, sx, sy, HEX_SIZE - 4 + sPulse * 2.5);
          ctx.strokeStyle = `rgba(253, 224, 71, ${0.58 + sPulse * 0.42})`;
          ctx.lineWidth = 3.2;
          ctx.shadowColor = '#fbbf24';
          ctx.shadowBlur = 10 + sPulse * 8;
          ctx.stroke();
          ctx.shadowBlur = 0;

          drawRoundedRect(ctx, sx - 25, sy - 31 - sPulse * 2.5, 50, 14, 7);
          ctx.fillStyle = '#fde047';
          ctx.fill();
          ctx.strokeStyle = '#120d26';
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.fillStyle = '#271502';
          ctx.font = '700 8.5px Fredoka, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('SETTLE?', sx, sy - 21 - sPulse * 2.5);
          ctx.restore();
        }
      }

      // 1.5) Connected Domain Road Links between visually adjacent tiles owned by the same Lord!
      const drawnEdges = new Set<string>();
      for (const tile of sortedTiles) {
        if (!tile.owner) continue;
        const owner = snap.lords[tile.owner];
        if (!owner) continue;
        const p1 = axialToPixel(tile.q, tile.r);
        for (const n of oddRNeighbors(tile.q, tile.r, snap.gridSize)) {
          const neighbor = tileByCoord.get(`${n.q},${n.r}`);
          if (!neighbor || neighbor.owner !== tile.owner) continue;
          const kA = `${tile.q},${tile.r}`;
          const kB = `${n.q},${n.r}`;
          const edgeKey = kA < kB ? `${kA}|${kB}` : `${kB}|${kA}`;
          if (drawnEdges.has(edgeKey)) continue;
          drawnEdges.add(edgeKey);
          const p2 = axialToPixel(n.q, n.r);

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.strokeStyle = 'rgba(14, 10, 32, 0.45)';
          ctx.lineWidth = 4.5;
          ctx.lineCap = 'round';
          ctx.stroke();

          ctx.setLineDash([6, 6]);
          ctx.lineDashOffset = -t * 14;
          ctx.strokeStyle = `${owner.color}cc`;
          ctx.lineWidth = 2.2;
          ctx.stroke();
          ctx.restore();
        }
      }

      // 2) Draw Structures, Rifts, Relics, Animated Defenders, Neutral Mobs, Fog-of-War, and Badges on top
      const relicById = new Map(snap.relics.map((rl) => [rl.tokenId, rl]));
      const deferredBadges: Array<() => void> = [];
      ctx.imageSmoothingEnabled = false;

      const drawAnimatedMonster = (
        unitKey: keyof typeof UNIT_SPRITES,
        x: number,
        y: number,
        size: number,
        phase: number,
        fps = 4.2,
        bounceAmp = 3.2,
        flip = false,
      ) => {
        const frameIdx = Math.floor(t * fps + phase) % 2;
        const pair = UNIT_SPRITES[unitKey];
        const img = getImg(frameIdx === 0 ? pair.f0 : pair.f1) ?? getImg(pair.idle);
        if (!img) return false;
        const hop = idleBounce(nowMs, phase) * bounceAmp;

        ctx.save();
        ctx.imageSmoothingEnabled = false;
        // Soft ground contact shadow
        ctx.fillStyle = 'rgba(12, 8, 28, 0.38)';
        ctx.beginPath();
        ctx.ellipse(x, y + size * 0.38, size * 0.32, size * 0.12, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.translate(x, y - hop);
        if (flip) ctx.scale(-1, 1);
        ctx.drawImage(img, -size / 2, -size / 2, size, size);
        ctx.restore();
        return true;
      };

      for (const tile of sortedTiles) {
        const { x: cx, y: cy } = axialToPixel(tile.q, tile.r);
        const owner = tile.owner ? snap.lords[tile.owner] : null;
        const rift = riftByCoord.get(`${tile.q},${tile.r}`);
        const isMine = Boolean(myAddr && tile.owner === myAddr);
        const tilePhase = tile.q * 0.9 + tile.r * 0.7;

        // Owned Stronghold / Keep sprite (3 Upgrade Tiers!)
        if (owner) {
          const keepImg = getImg(getKeepSprite(tile.structures.keep));
          const bob = Math.sin(t * 2.8 + tilePhase) * 2.1;
          ctx.imageSmoothingEnabled = false;
          if (keepImg) {
            const w = tile.isStronghold ? 56 : tile.structures.keep >= 3 ? 52 : 46;
            const h = w;
            ctx.drawImage(keepImg, cx - w / 2, cy - h / 2 - 4 + bob, w, h);
          } else {
            ctx.fillStyle = owner.color;
            ctx.beginPath();
            ctx.arc(cx, cy, 16, 0, Math.PI * 2);
            ctx.fill();
          }

          // Owner waving pennant flag (top-left of Keep)
          const wave = Math.sin(t * 6 + tile.q) * 2;
          ctx.strokeStyle = '#120d26';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(cx - 21, cy + 4);
          ctx.lineTo(cx - 21, cy - 23);
          ctx.stroke();

          ctx.fillStyle = owner.color;
          ctx.beginPath();
          ctx.moveTo(cx - 20, cy - 23);
          ctx.lineTo(cx - 5, cy - 19 + wave);
          ctx.lineTo(cx - 20, cy - 13);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();

          // Tiny animated 2-frame pixel defender peeking beside owned Keep!
          const localWitness = isMine && myAddr ? getGarrisonWitness(myAddr, tile.q, tile.r) : null;
          const defenderUnit = localWitness
            ? getDominantUnit(localWitness.squad, 'vanguard')
            : hashToUnitKey(`${owner.address}:${tile.q},${tile.r}`);
          drawAnimatedMonster(
            defenderUnit,
            cx + 21,
            cy + 4,
            24,
            tilePhase,
            3.8,
            2.6,
            (tile.q + tile.r) % 2 === 0,
          );

          // Armed Trap Corner Badge on YOUR OWN tiles with a local witness trap!
          if (localWitness && localWitness.trap > 0) {
            const trapUrl = TRAP_ICONS[localWitness.trap];
            const trapImg = trapUrl ? getImg(trapUrl) : null;
            if (trapImg) {
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.fillStyle = 'rgba(16, 10, 34, 0.85)';
              ctx.beginPath();
              ctx.arc(cx - 22, cy + 7, 10, 0, Math.PI * 2);
              ctx.fill();
              ctx.strokeStyle = '#f472b6';
              ctx.lineWidth = 1.6;
              ctx.stroke();
              ctx.drawImage(trapImg, cx - 30, cy - 1, 16, 16);
              ctx.restore();
            }
          }

          // Warband teammate detection (shared vision — NO fog cloud!)
          const isWarbandAllyTile = Boolean(
            !isMine && myWarbandId !== null && owner.warbandId === myWarbandId,
          );

          // Rival ZK fog-of-war drifting cloud sprite over hidden garrison (skipped for self & Warband allies!)
          if (!isMine && !isWarbandAllyTile && tile.garrisonCommitment) {
            drawFogCloud(cx, cy, t, tile.q * 7 + tile.r);
          }

          // Glowing cyan ALLY ribbon for Warband teammate Keeps!
          if (isWarbandAllyTile) {
            const wbImg = getImg(BADGE_WARBAND);
            const ry = tile.isStronghold ? cy - 53 : cy - 36;
            deferredBadges.push(() => {
              ctx.save();
              drawRoundedRect(ctx, cx - 26, ry, 52, 15, 7.5);
              ctx.fillStyle = '#0e7490';
              ctx.shadowColor = '#22d3ee';
              ctx.shadowBlur = 9;
              ctx.fill();
              ctx.shadowBlur = 0;
              ctx.lineWidth = 1.6;
              ctx.strokeStyle = '#67e8f9';
              ctx.stroke();
              if (wbImg) {
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(wbImg, cx - 22, ry + 1.5, 12, 12);
              }
              ctx.fillStyle = '#ecfeff';
              ctx.font = '700 8.5px Fredoka, sans-serif';
              ctx.textAlign = 'center';
              ctx.fillText('ALLY', wbImg ? cx + 5 : cx, ry + 10.5);
              ctx.restore();
            });
          }

          // Crisp ZK-sealed shield badge on fortified tiles
          if (tile.garrisonCommitment) {
            const zkImg = getImg(FX_ZK_SHIELD);
            if (zkImg) {
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.drawImage(zkImg, cx - 28, cy - 18, 17, 17);
              ctx.restore();
            }
          }

          // Warband pennant badge beside Warband Keeps
          if (owner.warbandId) {
            const wbImg = getImg(BADGE_WARBAND);
            if (wbImg) {
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.drawImage(wbImg, cx - 28, cy - 35, 16, 16);
              ctx.restore();
            }
          }

          // Oathbreaker cracked-scroll badge beside Oathbreaker Keeps
          if (owner.oathbreaker) {
            const obImg = getImg(BADGE_OATHBREAKER);
            if (obImg) {
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.drawImage(obImg, cx + 15, cy - 35, 16, 16);
              ctx.restore();
            }
          }

          // Pinned On-Map ZK Intel Pill on rival Keeps/tiles with active verified intel!
          const tileIntel = !isMine && !isWarbandAllyTile
            ? pinnedIntelByCoord.get(`${tile.q},${tile.r}`)
            : undefined;
          if (tileIntel && tileIntel.length > 0) {
            const latest = tileIntel.reduce((best, cur) =>
              cur.verifiedAt > best.verifiedAt ? cur : best,
            );
            const chipText = formatPinnedIntelChip(latest);
            const extra = tileIntel.length > 1 ? ` +${tileIntel.length - 1}` : '';
            const fullText = `${chipText}${extra}`;
            const meets = latest.meetsThreshold;
            const py = tile.isStronghold ? cy - 54 : cy - 38;
            deferredBadges.push(() => {
              ctx.save();
              ctx.font = '700 8px Fredoka, sans-serif';
              const textW = ctx.measureText(fullText).width;
              const pillW = Math.max(58, textW + 22);
              const pillH = 15;
              const px = cx - pillW / 2;
              drawRoundedRect(ctx, px, py, pillW, pillH, 7.5);
              ctx.fillStyle = meets ? '#065f46' : '#0f3d3e';
              ctx.shadowColor = '#10b981';
              ctx.shadowBlur = 8;
              ctx.fill();
              ctx.shadowBlur = 0;
              ctx.lineWidth = 1.6;
              ctx.strokeStyle = '#34d399';
              ctx.stroke();
              const zkPinImg = getImg(FX_ZK_SHIELD);
              if (zkPinImg) {
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(zkPinImg, px + 3, py + 1.5, 12, 12);
              }
              ctx.fillStyle = '#d1fae5';
              ctx.textAlign = 'left';
              ctx.fillText(fullText, px + 17, py + 10.2);
              ctx.restore();
            });
          }

          // Keep Lv pill (bottom-left) + Threat Tier shield pill (bottom-right)
          const lvLabel = `Lv${tile.structures.keep}`;
          drawRoundedRect(ctx, cx - 28, cy + 16, 26, 15, 6);
          ctx.fillStyle = isMine ? '#14b8a6' : '#2a224d';
          ctx.fill();
          ctx.lineWidth = 1.8;
          ctx.strokeStyle = '#100b24';
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.font = '700 9.5px Fredoka, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(lvLabel, cx - 15, cy + 26.5);

          // Threat Tier pill
          const tierColor =
            tile.threatTier >= 3
              ? '#fb7185'
              : tile.threatTier === 2
                ? '#fb923c'
                : tile.threatTier === 1
                  ? '#fbbf24'
                  : '#64748b';
          drawRoundedRect(ctx, cx + 2, cy + 16, 26, 15, 6);
          ctx.fillStyle = tierColor;
          ctx.fill();
          ctx.strokeStyle = '#100b24';
          ctx.stroke();
          ctx.fillStyle = '#120d26';
          ctx.font = '700 9.5px Fredoka, sans-serif';
          ctx.fillText(`T${tile.threatTier}`, cx + 15, cy + 26.5);

          // Owner mini label on Strongholds (deferred so neighboring tiles never clip it)
          if (tile.isStronghold) {
            const shortName = owner.callsign.length > 10 ? owner.callsign.slice(0, 9) + '…' : owner.callsign;
            const ownerColor = owner.color;
            deferredBadges.push(() => {
              ctx.save();
              ctx.textAlign = 'center';
              if (isMine) {
                const pw = 40;
                const ph = 15;
                const px = cx - pw / 2;
                const py = cy - 37;
                drawRoundedRect(ctx, px, py, pw, ph, 7.5);
                const amberGrad = ctx.createLinearGradient(px, py, px, py + ph);
                amberGrad.addColorStop(0, '#fde68a');
                amberGrad.addColorStop(1, '#f59e0b');
                ctx.fillStyle = amberGrad;
                ctx.shadowColor = 'rgba(245, 158, 11, 0.5)';
                ctx.shadowBlur = 7;
                ctx.fill();
                ctx.shadowBlur = 0;
                ctx.lineWidth = 2;
                ctx.strokeStyle = '#0e0a20';
                ctx.stroke();
                ctx.fillStyle = '#1c0f02';
                ctx.font = '700 9.5px Fredoka, sans-serif';
                ctx.fillText('YOU', cx, py + 10.8);
              } else {
                const pw = 62;
                const ph = 15;
                const px = cx - pw / 2;
                const py = cy - 36;
                drawRoundedRect(ctx, px, py, pw, ph, 7.5);
                ctx.fillStyle = 'rgba(14, 10, 32, 0.94)';
                ctx.fill();
                ctx.lineWidth = 1.8;
                ctx.strokeStyle = ownerColor;
                ctx.stroke();
                ctx.fillStyle = '#fff9f0';
                ctx.font = '700 9px Fredoka, sans-serif';
                ctx.fillText(shortName, cx, py + 10.5);
              }
              ctx.restore();
            });
          }
        } else if (!rift && totalSquadUnits(tile.neutralGuards) > 0) {
          // Calm wilderness: show neutral guardian mobs ONLY on frontier (adjacent to owned/Rift), high-guard (>=8), or ~25% of tiles!
          const isFrontier = oddRNeighbors(tile.q, tile.r, snap.gridSize).some((n) => {
            const nb = tileByCoord.get(`${n.q},${n.r}`);
            return Boolean((nb && nb.owner) || riftByCoord.has(`${n.q},${n.r}`));
          });
          const isHighGuard = totalSquadUnits(tile.neutralGuards) >= 8;
          const isDeterministicMob = (((tile.q * 19 + tile.r * 37 + 7) & 0x7fffffff) % 100) < 25;
          if (isFrontier || isHighGuard || isDeterministicMob) {
            const mobImg = getImg(getNeutralMobSprite(tile.q, tile.r));
            if (mobImg) {
              const hop = idleBounce(nowMs, tilePhase + 0.5) * (isFrontier ? 2.8 : 1.9);
              const mobSize = isFrontier ? 23 : 19;
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.globalAlpha = isFrontier || isHighGuard ? 0.94 : 0.78;
              ctx.fillStyle = 'rgba(12, 8, 28, 0.34)';
              ctx.beginPath();
              ctx.ellipse(cx + 12, cy + 19, mobSize * 0.36, 3.2, 0, 0, Math.PI * 2);
              ctx.fill();
              ctx.drawImage(mobImg, cx + 12 - mobSize / 2, cy + 18 - mobSize - hop, mobSize, mobSize);
              ctx.restore();
            }
          }
        }

        // Rift Dungeon swirling jelly portal (3 Rift Tiers!)
        if (rift) {
          const pulse = 1 + 0.08 * Math.sin(t * 4.2 + tile.q);
          const wobble = Math.sin(t * 3 + tile.r) * 0.07;
          const nowServer = Date.now();
          const riftImg = getImg(getRiftSprite(rift.tier));

          // Radial countdown ring
          let ringColor = '#f472b6';
          let progress = 1;
          if (rift.status === 'telegraph') {
            ringColor = '#fbbf24';
            const total = Math.max(1, rift.opensAt - rift.spawnedAt);
            progress = Math.max(0, Math.min(1, (rift.opensAt - nowServer) / total));
          } else if (rift.status === 'open') {
            ringColor = '#f472b6';
            const total = Math.max(1, rift.collapsesAt - rift.opensAt);
            progress = Math.max(0, Math.min(1, (rift.collapsesAt - nowServer) / total));
          } else if (rift.status === 'claimed') {
            ringColor = '#2dd4bf';
            const total = Math.max(1, rift.collapsesAt - rift.opensAt);
            progress = Math.max(0, Math.min(1, (rift.collapsesAt - nowServer) / total));
          }

          // Outer glow ring track
          ctx.beginPath();
          ctx.arc(cx, cy - 2, 31, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(14, 10, 32, 0.72)';
          ctx.lineWidth = 6;
          ctx.stroke();

          // Active radial countdown arc
          ctx.beginPath();
          ctx.arc(
            cx,
            cy - 2,
            31,
            -Math.PI / 2,
            -Math.PI / 2 + Math.PI * 2 * progress,
          );
          ctx.strokeStyle = ringColor;
          ctx.lineWidth = 4.5;
          ctx.lineCap = 'round';
          ctx.stroke();

          // Portal sprite with joyful pulse & wobble (crisp pixels!)
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.translate(cx, cy - 2);
          ctx.rotate(wobble);
          ctx.scale(pulse, pulse);
          if (riftImg) {
            const rs = rift.tier === 3 ? 54 : rift.tier === 2 ? 50 : 46;
            ctx.drawImage(riftImg, -rs / 2, -rs / 2, rs, rs);
          } else {
            ctx.fillStyle = ringColor;
            ctx.beginPath();
            ctx.arc(0, 0, 18, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();

          // Bouncing Rift Guardian Mob (Slime T1, Mimic T2, Golem T3) when unclaimed, or claimer monster sprite!
          if (!rift.claimer) {
            const riftMobImg = getImg(MOB_SPRITES[getRiftMobKind(rift.tier)]);
            if (riftMobImg) {
              const hop = idleBounce(nowMs, tilePhase + 1.1) * 3.2;
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.fillStyle = 'rgba(12, 8, 28, 0.36)';
              ctx.beginPath();
              ctx.ellipse(cx - 21, cy + 16, 9, 3.5, 0, 0, Math.PI * 2);
              ctx.fill();
              ctx.drawImage(riftMobImg, cx - 34, cy - 8 - hop, 26, 26);
              ctx.restore();
            }
          } else {
            const claimerUnit = hashToUnitKey(`${rift.claimer}:${rift.id}`);
            drawAnimatedMonster(
              claimerUnit,
              cx - 21,
              cy + 5,
              23,
              tilePhase + 1.1,
              3.8,
              2.8,
              false,
            );
          }

          // Gleaming Loot Chest beside claimed Rifts ready for extraction!
          if (rift.status === 'claimed') {
            const chestImg = getImg(LOOT_CHEST_SPRITE);
            if (chestImg) {
              const cBob = idleBounce(nowMs, tilePhase + 2.3) * 4;
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.drawImage(chestImg, cx + 10, cy - 18 - cBob, 26, 26);
              ctx.restore();
            }
          }

          // Tier Stars pill or sleek Claimed Rift Countdown Bar on top!
          const stars = '★'.repeat(rift.tier);
          const targetTime = rift.status === 'telegraph' ? rift.opensAt : rift.collapsesAt;
          const secsLeft = Math.max(0, Math.ceil((targetTime - nowServer) / 1000));
          if (rift.status === 'claimed') {
            const holdFrac = Math.max(0, Math.min(1, 1 - progress));
            const barW = 78;
            const barH = 16;
            const bx = cx - barW / 2;
            const by = cy - 42;
            ctx.save();
            drawRoundedRect(ctx, bx, by, barW, barH, 8);
            ctx.fillStyle = '#0f172a';
            ctx.fill();
            ctx.save();
            drawRoundedRect(ctx, bx + 1.5, by + 1.5, barW - 3, barH - 3, 6.5);
            ctx.clip();
            const fillGrad = ctx.createLinearGradient(bx, by, bx + barW, by);
            fillGrad.addColorStop(0, '#14b8a6');
            fillGrad.addColorStop(1, '#fde047');
            ctx.fillStyle = fillGrad;
            ctx.fillRect(bx + 1.5, by + 1.5, (barW - 3) * holdFrac, barH - 3);
            ctx.restore();
            drawRoundedRect(ctx, bx, by, barW, barH, 8);
            ctx.lineWidth = 1.6;
            ctx.strokeStyle = '#5eead4';
            ctx.stroke();
            ctx.fillStyle = '#fff9f0';
            ctx.font = '700 8px Fredoka, sans-serif';
            ctx.textAlign = 'center';
            ctx.shadowColor = '#0e0a20';
            ctx.shadowBlur = 3;
            ctx.fillText(secsLeft === 0 ? 'RELIC READY!' : `HOLD ${secsLeft}s → RELIC!`, cx, by + 11);
            ctx.restore();
          } else {
            drawRoundedRect(ctx, cx - 26, cy - 39, 52, 14, 7);
            ctx.fillStyle = '#160f30';
            ctx.fill();
            ctx.lineWidth = 1.6;
            ctx.strokeStyle = ringColor;
            ctx.stroke();
            ctx.fillStyle = '#fde047';
            ctx.font = '700 9.5px Fredoka, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(`${stars} T${rift.tier}`, cx, cy - 29);
          }

          // Countdown text bottom pill
          const statusLabel =
            rift.status === 'telegraph'
              ? `OPEN ${secsLeft}s`
              : rift.status === 'claimed'
                ? `LOOT ${secsLeft}s`
                : `RIFT ${secsLeft}s`;
          drawRoundedRect(ctx, cx - 28, cy + 19, 56, 14, 7);
          ctx.fillStyle = ringColor;
          ctx.fill();
          ctx.strokeStyle = '#120d26';
          ctx.stroke();
          ctx.fillStyle = '#120d26';
          ctx.font = '700 8.5px Fredoka, sans-serif';
          ctx.fillText(statusLabel, cx, cy + 29);
        }

        // Equipped Relic pixel icon badge (or loot chest fallback!)
        if (tile.equippedRelicId !== null) {
          const equipped = relicById.get(tile.equippedRelicId);
          const relicUrl = equipped ? RELIC_ICONS[equipped.kind] : LOOT_CHEST_SPRITE;
          const relicImg = getImg(relicUrl) ?? getImg(LOOT_CHEST_SPRITE);
          if (relicImg) {
            const rBob = idleBounce(nowMs, tile.q * 1.4) * 3;
            ctx.save();
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(relicImg, cx + 12, cy - 28 - rBob, 24, 24);
            ctx.restore();
          }
        }
      }

      // 2.1) Decluttered Wilderness (q,r) Coordinates (zero text-on-sprite collision)
      // Draw ONLY when hovered, selected, targeted, adjacent to hover/selection, or deeply zoomed (zoom >= 1.85).
      ctx.save();
      ctx.font = '700 8.5px JetBrains Mono, monospace';
      ctx.textAlign = 'center';
      ctx.lineJoin = 'round';
      for (const tile of sortedTiles) {
        const key = `${tile.q},${tile.r}`;
        if (tile.owner || riftByCoord.has(key)) continue;
        const isPrimary =
          (hoveredCoord?.q === tile.q && hoveredCoord?.r === tile.r) ||
          (sel?.q === tile.q && sel?.r === tile.r) ||
          targetedCoordSet.has(key);
        const isAdjacent = coordFocusSet.has(key);
        if (!isPrimary && !isAdjacent && cam.zoom < 1.85) continue;

        const { x: cx, y: cy } = axialToPixel(tile.q, tile.r);
        const ly = cy + 35;
        ctx.lineWidth = isPrimary ? 3 : 2.4;
        ctx.strokeStyle = isPrimary ? 'rgba(14, 10, 32, 0.92)' : 'rgba(14, 10, 32, 0.78)';
        ctx.fillStyle = isPrimary
          ? '#fef08a'
          : isAdjacent
            ? 'rgba(255, 247, 237, 0.88)'
            : 'rgba(255, 247, 237, 0.72)';
        const label = `${tile.q},${tile.r}`;
        ctx.strokeText(label, cx, ly);
        ctx.fillText(label, cx, ly);
      }
      ctx.restore();

      // Flush deferred top-layer badges (YOU, rival Stronghold names, ALLY ribbons, ZK Scout Intel pills)
      for (const drawBadge of deferredBadges) {
        drawBadge();
      }

      // 3) Draw Animated Marching Pixel Critter Squads (Advance Wars x Clash Royale) with strict ZK Fog-of-War!
      const nowClient = Date.now();
      const swordsImg = getImg(FX_SWORDS);
      const drawFormationOffsets = (count: number, headingLeft: boolean): Array<{ ox: number; oy: number; size: number }> => {
        const flip = headingLeft ? -1 : 1;
        if (count <= 1) {
          return [{ ox: 0, oy: 0, size: 30 }];
        }
        if (count === 2) {
          return [
            { ox: -10 * flip, oy: -4, size: 25 },
            { ox: 10 * flip, oy: 4, size: 26 },
          ];
        }
        // Wedge squad formation (lead critter in front!)
        return [
          { ox: -13 * flip, oy: -5, size: 22 },
          { ox: -11 * flip, oy: 7, size: 23 },
          { ox: 11 * flip, oy: 1, size: 25 },
        ];
      };

      for (const march of snap.marches) {
        if (march.status === 'resolved' || march.status === 'expired') continue;
        const fromPt = axialToPixel(march.fromQ, march.fromR);
        const lord = snap.lords[march.attacker];
        const isMineMarch = Boolean(myAddr && march.attacker === myAddr);
        const isAllyMarch = Boolean(
          !isMineMarch && myWarbandId !== null && lord?.warbandId === myWarbandId,
        );
        const isPubliclyRevealed = Boolean(march.revealedSquad);
        const isCompositionKnown = isMineMarch || isAllyMarch || isPubliclyRevealed;
        const trailColor = isCompositionKnown ? (lord?.color || '#fb923c') : '#c084fc';
        const marchPhase = (march.fromQ * 1.3 + march.fromR * 2.1) % 6.28;

        // Check if destination is revealed OR locally known by current player
        let targetQ = march.revealedTargetQ;
        let targetR = march.revealedTargetR;
        let marchSquad: Squad | null = march.revealedSquad ?? null;
        if (targetQ === undefined && myAddr && march.attacker === myAddr) {
          const w = getMarchWitness(myAddr, march.id, march.marchCommitment);
          if (w) {
            targetQ = w.targetQ;
            targetR = w.targetR;
            marchSquad = w.squad;
          }
        }

        const totalMs = Math.max(1500, march.etaAt - march.launchedAt);
        const progress = Math.max(0, Math.min(1, (nowClient - march.launchedAt) / totalMs));
        const secsLeft = Math.max(0, Math.ceil((march.etaAt - nowClient) / 1000));
        const timerLabel =
          march.status === 'awaiting_defender_reveal'
            ? 'SIEGE!'
            : secsLeft === 0
              ? 'REVEAL!'
              : `${secsLeft}s`;

        if (targetQ !== undefined && targetR !== undefined) {
          const toPt = axialToPixel(targetQ, targetR);
          const headingLeft = toPt.x < fromPt.x;
          const distPx = Math.hypot(toPt.x - fromPt.x, toPt.y - fromPt.y);
          const arcHeight = Math.min(34, Math.max(16, distPx * 0.14));
          const steps = Math.max(14, Math.min(28, Math.round(distPx / 14)));

          // Faint full preview path ahead so destination stays readable
          ctx.save();
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const pt = sampleMarchArc(fromPt, toPt, arcHeight, i / steps);
            if (i === 0) ctx.moveTo(pt.x, pt.y);
            else ctx.lineTo(pt.x, pt.y);
          }
          ctx.setLineDash([4, 7]);
          ctx.strokeStyle = isCompositionKnown
            ? `${trailColor}55`
            : 'rgba(192, 132, 252, 0.35)';
          ctx.lineWidth = 2.4;
          ctx.stroke();
          ctx.restore();

          // Animated dotted marching trail behind the squad along the parabolic arc
          if (progress > 0.01) {
            const trailSteps = Math.max(4, Math.round(steps * progress));
            ctx.save();
            ctx.lineCap = 'round';
            ctx.beginPath();
            for (let i = 0; i <= trailSteps; i++) {
              const u = (i / trailSteps) * progress;
              const pt = sampleMarchArc(fromPt, toPt, arcHeight, u);
              if (i === 0) ctx.moveTo(pt.x, pt.y);
              else ctx.lineTo(pt.x, pt.y);
            }
            ctx.setLineDash([6, 6]);
            ctx.lineDashOffset = -t * 28;
            ctx.strokeStyle = 'rgba(18, 13, 38, 0.9)';
            ctx.lineWidth = 6.2;
            ctx.stroke();

            ctx.strokeStyle = trailColor;
            ctx.lineWidth = 3.2;
            ctx.stroke();
            ctx.restore();
          }

          // Pulsing target reticle at (toPt.x, toPt.y)
          const retPulse = 0.5 + 0.5 * Math.sin(t * 6.5 + marchPhase);
          const retR = 14 + retPulse * 5;
          ctx.save();
          ctx.strokeStyle = trailColor;
          ctx.lineWidth = 2.4;
          ctx.globalAlpha = 0.65 + retPulse * 0.35;
          ctx.beginPath();
          ctx.arc(toPt.x, toPt.y, retR, 0, Math.PI * 2);
          ctx.stroke();

          ctx.translate(toPt.x, toPt.y);
          ctx.rotate(t * 1.15);
          ctx.lineWidth = 2;
          for (let i = 0; i < 4; i++) {
            const ang = (i * Math.PI) / 2;
            ctx.beginPath();
            ctx.moveTo(Math.cos(ang) * (retR - 4), Math.sin(ang) * (retR - 4));
            ctx.lineTo(Math.cos(ang) * (retR + 5), Math.sin(ang) * (retR + 5));
            ctx.stroke();
          }
          ctx.restore();

          // Interpolated parabolic squad position & heading tangent
          const cur = sampleMarchArc(fromPt, toPt, arcHeight, progress);
          const mx = cur.x;
          const my = cur.y;

          // Fading cream/sand (or violet stealth) pixel dust puffs trailing behind hopping feet
          if (march.status === 'marching' && progress < 0.99) {
            drawPixelDustPuffs(
              ctx,
              mx,
              my + 10,
              cur.tx,
              cur.ty,
              nowMs,
              marchPhase,
              !isCompositionKnown,
            );
          }

          if (isCompositionKnown) {
            // Render 1–3 hopping chunky pixel critter sprites in formation!
            const units = getMarchSquadUnits(marchSquad, march.id, march.squadSize);
            const slots = drawFormationOffsets(units.length, headingLeft)
              .map((slot, idx) => ({ ...slot, unit: units[idx], idx }))
              .sort((a, b) => a.oy - b.oy);

            for (const member of slots) {
              const pair = UNIT_SPRITES[member.unit];
              const frameIdx = Math.floor(t * 7.5 + member.idx * 0.6 + marchPhase) % 2;
              const img = getImg(frameIdx === 0 ? pair.f0 : pair.f1) ?? getImg(pair.idle);
              const hop = Math.abs(Math.sin(nowMs * 0.014 + member.idx * 1.4)) * 6;
              const tilt = Math.sin(nowMs * 0.014 + member.idx * 1.4) * 0.08;
              const fx = mx + member.ox;
              const fy = my + member.oy;
              const shadowScale = Math.max(0.62, 1 - hop * 0.045);

              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.fillStyle = 'rgba(12, 8, 28, 0.38)';
              ctx.beginPath();
              ctx.ellipse(
                fx,
                fy + member.size * 0.38,
                member.size * 0.32 * shadowScale,
                member.size * 0.12 * shadowScale,
                0,
                0,
                Math.PI * 2,
              );
              ctx.fill();

              if (img) {
                ctx.translate(fx, fy - hop);
                ctx.rotate(headingLeft ? -tilt : tilt);
                if (headingLeft) ctx.scale(-1, 1);
                ctx.drawImage(img, -member.size / 2, -member.size / 2, member.size, member.size);
              } else {
                ctx.beginPath();
                ctx.arc(fx, fy - hop, member.size * 0.42, 0, Math.PI * 2);
                ctx.fillStyle = trailColor;
                ctx.fill();
                ctx.lineWidth = 2;
                ctx.strokeStyle = '#120d26';
                ctx.stroke();
              }
              ctx.restore();
            }
          } else {
            // ZK Privacy Guard: rival enemy march with unrevealed composition — cloaked purple silhouette!
            drawStealthCritter(ctx, mx, my, 30, nowMs, marchPhase, headingLeft);
          }

          // Compact pill countdown right underneath the marching squad (never leak exact unit counts on secret rival marches!)
          const pillY = my + 16;
          if (isCompositionKnown) {
            const pillText = `${march.squadSize} · ${timerLabel}`;
            ctx.save();
            ctx.font = '700 8.5px Fredoka, sans-serif';
            const textW = ctx.measureText(pillText).width;
            const pillW = Math.max(46, textW + (swordsImg ? 24 : 14));
            drawRoundedRect(ctx, mx - pillW / 2, pillY, pillW, 14, 7);
            ctx.fillStyle = '#140f2b';
            ctx.fill();
            ctx.lineWidth = 1.6;
            ctx.strokeStyle = trailColor;
            ctx.stroke();
            if (swordsImg) {
              ctx.imageSmoothingEnabled = false;
              ctx.drawImage(swordsImg, mx - pillW / 2 + 4, pillY + 1.5, 11, 11);
              ctx.fillStyle = '#fef08a';
              ctx.textAlign = 'left';
              ctx.fillText(pillText, mx - pillW / 2 + 17, pillY + 10);
            } else {
              ctx.fillStyle = '#fef08a';
              ctx.textAlign = 'center';
              ctx.fillText(pillText, mx, pillY + 10);
            }
            ctx.restore();
          } else {
            const pillText = `? · ${timerLabel}`;
            ctx.save();
            ctx.font = '700 8.5px Fredoka, sans-serif';
            const textW = ctx.measureText(pillText).width;
            const pillW = Math.max(40, textW + 14);
            drawRoundedRect(ctx, mx - pillW / 2, pillY, pillW, 14, 7);
            ctx.fillStyle = '#2e1065';
            ctx.fill();
            ctx.lineWidth = 1.6;
            ctx.strokeStyle = '#c084fc';
            ctx.stroke();
            ctx.fillStyle = '#f3e8ff';
            ctx.textAlign = 'center';
            ctx.fillText(pillText, mx, pillY + 10);
            ctx.restore();
          }
        } else {
          // Rival hidden stealth march — destination & army composition strictly concealed by ZK!
          const radarR = 24 + ((t * 36 + marchPhase * 5) % 44);
          const radarAlpha = Math.max(0, 1 - (radarR - 24) / 44);
          ctx.save();
          ctx.beginPath();
          ctx.arc(fromPt.x, fromPt.y, radarR, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(192, 132, 252, ${radarAlpha * 0.88})`;
          ctx.lineWidth = 2.6;
          ctx.stroke();
          ctx.restore();

          const orbitAng = t * 2.2 + marchPhase;
          const ox = fromPt.x + Math.cos(orbitAng) * 20;
          const oy = fromPt.y - 26 + Math.sin(orbitAng * 2) * 3;
          const headingLeft = Math.sin(orbitAng) > 0;
          const dirX = -Math.sin(orbitAng);
          const dirY = Math.cos(orbitAng * 2) * 0.3;

          drawPixelDustPuffs(ctx, ox, oy + 10, dirX, dirY, nowMs, marchPhase, true);
          drawStealthCritter(ctx, ox, oy, 28, nowMs, marchPhase, headingLeft);

          // Compact stealth countdown pill right underneath silhouette — NEVER leaks exact unit count!
          const pillText = `? · ${timerLabel}`;
          ctx.save();
          ctx.font = '700 8.5px Fredoka, sans-serif';
          const textW = ctx.measureText(pillText).width;
          const pillW = Math.max(40, textW + 14);
          drawRoundedRect(ctx, ox - pillW / 2, oy + 15, pillW, 14, 7);
          ctx.fillStyle = '#2e1065';
          ctx.fill();
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = '#c084fc';
          ctx.stroke();
          ctx.fillStyle = '#f3e8ff';
          ctx.textAlign = 'center';
          ctx.fillText(pillText, ox, oy + 25);
          ctx.restore();
        }
      }

      // 3.5) Expanding emerald pulse rings for troops_reinforced arrivals!
      if (reinforceRingsRef.current.length > 0) {
        const nowPerf = performance.now();
        reinforceRingsRef.current = reinforceRingsRef.current.filter((ring) => {
          const age = (nowPerf - ring.bornAt) / 900;
          if (age >= 1) return false;
          ctx.save();
          ctx.beginPath();
          ctx.arc(ring.x, ring.y, 18 + age * 46, 0, Math.PI * 2);
          ctx.strokeStyle = ring.color ?? '#34d399';
          ctx.globalAlpha = (1 - age) * 0.92;
          ctx.lineWidth = 4 * (1 - age) + 1;
          ctx.stroke();
          ctx.restore();
          return true;
        });
      }

      // 3.6) Visceral 1.25s On-Hex Clash Animations (two pixel sprites lunging, star flash, winner bounces, loser poofs!)
      if (clashesRef.current.length > 0) {
        const nowPerf = performance.now();
        const fxSwords = getImg(FX_SWORDS);
        clashesRef.current = clashesRef.current.filter((clash) => {
          const p = (nowPerf - clash.bornAt) / clash.durationMs;
          if (p >= 1) return false;
          const cx = clash.x;
          const cy = clash.y;
          const atkImg = getImg(clash.attackerUrl);
          const defImg = getImg(clash.defenderUrl);

          ctx.save();
          ctx.imageSmoothingEnabled = false;

          // Subtle spotlight ring under clash hex
          ctx.beginPath();
          ctx.arc(cx, cy, 34, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(14, 10, 32, ${(1 - p) * 0.42})`;
          ctx.fill();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = clash.attackerWon
            ? `rgba(253, 224, 71, ${(1 - p) * 0.85})`
            : `rgba(94, 234, 212, ${(1 - p) * 0.85})`;
          ctx.stroke();

          // Phase math: lunge in (0..0.45), collide flash (0.40..0.72), hero bounce vs poof (0.45..1.0)
          const lungeT = Math.min(1, p / 0.45);
          const easeLunge = lungeT * lungeT * (3 - 2 * lungeT);
          const postT = Math.max(0, (p - 0.45) / 0.55);

          const drawFighter = (
            img: HTMLImageElement | null,
            side: -1 | 1,
            isWinner: boolean,
          ) => {
            if (!img) return;
            let fx = cx;
            let fy = cy - 4;
            let scale = 1;
            let alpha = 1;
            let rot = 0;

            if (p < 0.45) {
              // Lunge from opposite sides of hex toward center
              fx = cx + side * (42 - easeLunge * 29);
              fy = cy - 4 - Math.sin(lungeT * Math.PI) * 16;
              scale = 1 + lungeT * 0.12;
              rot = side * (-0.18 + lungeT * 0.34);
            } else if (isWinner) {
              // Heroic victory bounce!
              const bounce = Math.abs(Math.sin(postT * Math.PI * 2.5)) * (1 - postT * 0.5) * 18;
              fx = cx + side * (13 - postT * 13);
              fy = cy - 6 - bounce;
              scale = 1.18 + Math.sin(postT * Math.PI) * 0.16;
              alpha = p > 0.86 ? (1 - p) / 0.14 : 1;
            } else {
              // Loser tumbles & poofs away!
              fx = cx + side * (13 + postT * 38);
              fy = cy - 6 - Math.sin(postT * Math.PI) * 26 + postT * 10;
              rot = side * postT * 3.4;
              scale = Math.max(0.2, 1 - postT * 0.72);
              alpha = Math.max(0, 1 - postT * 1.15);
            }

            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.translate(fx, fy);
            ctx.rotate(rot);
            if (side === 1) ctx.scale(-scale, scale);
            else ctx.scale(scale, scale);
            ctx.drawImage(img, -19, -19, 38, 38);
            ctx.restore();
          };

          drawFighter(atkImg, -1, clash.attackerWon);
          drawFighter(defImg, 1, !clash.attackerWon);

          // Collision star flash + rotating fx-swords.png + sparks at t = 0.45!
          if (p >= 0.38 && p <= 0.78) {
            const fp = (p - 0.38) / 0.4;
            const flashAlpha = Math.sin(fp * Math.PI);
            const flashSize = 36 + fp * 28;
            ctx.save();
            ctx.translate(cx, cy - 6);
            ctx.globalAlpha = Math.min(1, flashAlpha * 1.25);

            // Radiant gold-white star burst
            ctx.beginPath();
            for (let i = 0; i < 8; i++) {
              const ang = (i * Math.PI) / 4 + fp * 2.1;
              const rOuter = (i % 2 === 0 ? 34 : 18) * (0.7 + fp * 0.6);
              const px = Math.cos(ang) * rOuter;
              const py = Math.sin(ang) * rOuter;
              if (i === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.closePath();
            ctx.fillStyle = '#fef08a';
            ctx.fill();

            // Spark rays flying outward
            for (let i = 0; i < 8; i++) {
              const ang = (i * Math.PI) / 4 + 0.35;
              const r1 = 10 + fp * 22;
              const r2 = r1 + 9;
              ctx.strokeStyle = i % 2 === 0 ? '#ffffff' : '#fb923c';
              ctx.lineWidth = 2.4;
              ctx.beginPath();
              ctx.moveTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
              ctx.lineTo(Math.cos(ang) * r2, Math.sin(ang) * r2);
              ctx.stroke();
            }

            if (fxSwords) {
              ctx.rotate(fp * 5.2);
              ctx.drawImage(fxSwords, -flashSize / 2, -flashSize / 2, flashSize, flashSize);
            }
            ctx.restore();
          }

          // Dramatic clash callout pill (e.g. DEED CAPTURED!, RIFT CLAIMED!, SPIKY PIT!)
          if (p >= 0.4) {
            const cp = (p - 0.4) / 0.6;
            const callAlpha = cp > 0.78 ? (1 - cp) / 0.22 : 1;
            const cyOff = cy - 42 - cp * 18;
            ctx.save();
            ctx.globalAlpha = callAlpha;
            ctx.font = '700 10.5px Fredoka, sans-serif';
            const tw = ctx.measureText(clash.callout).width;
            const pw = Math.max(76, tw + 16);
            drawRoundedRect(ctx, cx - pw / 2, cyOff - 9, pw, 18, 9);
            ctx.fillStyle = '#140f2b';
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = clash.attackerWon ? '#fde047' : '#5eead4';
            ctx.stroke();
            ctx.fillStyle = clash.attackerWon ? '#fef08a' : '#99f6e4';
            ctx.textAlign = 'center';
            ctx.fillText(clash.callout, cx, cyOff + 3.5);

            if (clash.subCallout) {
              ctx.font = '700 9px Fredoka, sans-serif';
              const sw = ctx.measureText(clash.subCallout).width;
              const spw = Math.max(62, sw + 12);
              drawRoundedRect(ctx, cx - spw / 2, cyOff + 11, spw, 14, 7);
              ctx.fillStyle = '#be185d';
              ctx.fill();
              ctx.lineWidth = 1.5;
              ctx.strokeStyle = '#fbcfe8';
              ctx.stroke();
              ctx.fillStyle = '#ffffff';
              ctx.fillText(clash.subCallout, cx, cyOff + 21);
            }
            ctx.restore();
          }

          ctx.restore();
          return true;
        });
      }

      // 3.7) Dramatic 1.4s Rift Collapse Pillar Beam + Leaping Loot Chest Confetti Shower!
      if (riftBeamsRef.current.length > 0) {
        const nowPerf = performance.now();
        const chestImg = getImg(LOOT_CHEST_SPRITE);
        riftBeamsRef.current = riftBeamsRef.current.filter((beam) => {
          const p = (nowPerf - beam.bornAt) / beam.durationMs;
          if (p >= 1) return false;
          const bx = beam.x;
          const by = beam.y;
          const fade = p > 0.65 ? (1 - p) / 0.35 : 1;
          const beamH = 260 * Math.min(1, p * 2.2);
          const beamW = (46 + Math.sin(p * Math.PI * 6) * 5) * (1 - p * 0.48);

          ctx.save();
          // Outer violet aura pillar
          const outerGrad = ctx.createLinearGradient(bx, by + 12, bx, by - beamH);
          outerGrad.addColorStop(0, `rgba(253, 224, 71, ${fade * 0.85})`);
          outerGrad.addColorStop(0.35, `rgba(192, 132, 252, ${fade * 0.68})`);
          outerGrad.addColorStop(1, 'rgba(168, 85, 247, 0)');
          ctx.fillStyle = outerGrad;
          ctx.fillRect(bx - beamW / 2, by - beamH, beamW, beamH + 12);

          // Inner bright gold core beam
          const coreW = beamW * 0.38;
          const coreGrad = ctx.createLinearGradient(bx, by + 6, bx, by - beamH * 0.9);
          coreGrad.addColorStop(0, `rgba(255, 251, 235, ${fade * 0.95})`);
          coreGrad.addColorStop(0.5, `rgba(253, 224, 71, ${fade * 0.65})`);
          coreGrad.addColorStop(1, 'rgba(253, 224, 71, 0)');
          ctx.fillStyle = coreGrad;
          ctx.fillRect(bx - coreW / 2, by - beamH * 0.9, coreW, beamH * 0.9 + 6);

          // Expanding shockwave ground rings
          ctx.beginPath();
          ctx.ellipse(bx, by + 4, 18 + p * 54, 8 + p * 22, 0, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(253, 224, 71, ${fade * 0.9})`;
          ctx.lineWidth = 3 * (1 - p * 0.6);
          ctx.stroke();

          // Pixel confetti shower rising & scattering from beam
          const colors = ['#fde047', '#f472b6', '#c084fc', '#5eead4', '#fff7ed'];
          for (let i = 0; i < 16; i++) {
            const ang = (i * 2.3999 + beam.seed) % (Math.PI * 2);
            const spread = 14 + p * (48 + (i % 4) * 16);
            const px = bx + Math.cos(ang) * spread;
            const py = by - p * (60 + (i % 5) * 28) + p * p * 44;
            ctx.fillStyle = colors[i % colors.length];
            ctx.globalAlpha = fade;
            ctx.fillRect(Math.round(px - 2.5), Math.round(py - 2.5), 5, 5);
          }

          // Leaping loot-chest.png sprites arcing out of the pillar!
          if (chestImg) {
            ctx.imageSmoothingEnabled = false;
            const arcs: Array<{ dx: number; peak: number; size: number }> = [
              { dx: 0, peak: 62, size: 34 },
              { dx: -38, peak: 44, size: 24 },
              { dx: 38, peak: 48, size: 24 },
            ];
            for (let i = 0; i < arcs.length; i++) {
              const a = arcs[i];
              const cxPos = bx + a.dx * p;
              const cyPos = by - Math.sin(Math.min(1, p * 1.15) * Math.PI) * a.peak;
              ctx.save();
              ctx.globalAlpha = fade;
              ctx.translate(cxPos, cyPos);
              ctx.rotate((i === 1 ? -1 : i === 2 ? 1 : 0) * p * 0.8);
              ctx.drawImage(chestImg, -a.size / 2, -a.size / 2, a.size, a.size);
              ctx.restore();
            }
          }

          ctx.restore();
          return true;
        });
      }

      // 4) Render @hex-and-dagger/game-juice Canvas 2D particles & floating popups!
      juice.render(ctx);

      ctx.restore();

      // 5) Screen-space Cataclysm Atmospheric Weather Overlay
      if (snap.activeCataclysm) {
        drawCataclysmAtmosphere(snap.activeCataclysm.kind, rect.width, rect.height, t);
      }

      // 6) Playful pixel cartographer compass rose in bottom-left sea corner
      const compassImg = getImg(FX_COMPASS);
      if (compassImg && rect.width >= 900) {
        const compBob = Math.sin(t * 1.4) * 3;
        const compX = stateRef.current.leftCollapsed ? 18 : rect.width >= 1180 ? 366 : 320;
        const compY = rect.height - 134 + compBob;
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = 0.85;
        ctx.drawImage(compassImg, compX, compY, 58, 58);
        ctx.restore();
      }

      // 7) Crisp Interactive Pixel Minimap (~150×150px)
      const mmCanvas = minimapCanvasRef.current;
      if (mmCanvas) {
        const mmRect = mmCanvas.getBoundingClientRect();
        const mmW = Math.max(100, Math.round(mmRect.width));
        const mmH = Math.max(100, Math.round(mmRect.height));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (mmCanvas.width !== Math.round(mmW * dpr) || mmCanvas.height !== Math.round(mmH * dpr)) {
          mmCanvas.width = Math.round(mmW * dpr);
          mmCanvas.height = Math.round(mmH * dpr);
        }
        const mctx = mmCanvas.getContext('2d');
        if (mctx) {
          mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          // Deep twilight sea backdrop
          mctx.fillStyle = '#0d152e';
          mctx.fillRect(0, 0, mmW, mmH);

          const bounds = getBoardBounds(snap.gridSize);
          const pad = 6;
          const innerW = Math.max(1, mmW - pad * 2);
          const innerH = Math.max(1, mmH - pad * 2);
          const scale = Math.min(innerW / bounds.width, innerH / bounds.height);
          const offX = (mmW - bounds.width * scale) / 2;
          const offY = (mmH - bounds.height * scale) / 2;

          const toMm = (wx: number, wy: number) => ({
            x: (wx - bounds.minX) * scale + offX,
            y: (wy - bounds.minY) * scale + offY,
          });

          const dotSize = Math.max(3.5, Math.min(8.5, HEX_SIZE * 1.45 * scale));

          // Every hex dot colored by biome, brightened by owner faction color!
          for (const tile of snap.tiles) {
            const wp = axialToPixel(tile.q, tile.r);
            const mp = toMm(wp.x, wp.y);
            const biomeFill = BIOME_META[tile.biome].fill;
            const owner = tile.owner ? snap.lords[tile.owner] : null;
            const isMine = Boolean(myAddr && tile.owner === myAddr);

            if (owner) {
              // Crisp faction-claimed pixel block
              mctx.fillStyle = owner.color;
              mctx.fillRect(
                Math.round(mp.x - dotSize * 0.56),
                Math.round(mp.y - dotSize * 0.56),
                Math.ceil(dotSize * 1.12),
                Math.ceil(dotSize * 1.12),
              );
              if (isMine) {
                mctx.strokeStyle = '#ffffff';
                mctx.lineWidth = 1;
                mctx.strokeRect(
                  Math.round(mp.x - dotSize * 0.58) + 0.5,
                  Math.round(mp.y - dotSize * 0.58) + 0.5,
                  Math.ceil(dotSize * 1.12),
                  Math.ceil(dotSize * 1.12),
                );
              }
            } else {
              mctx.fillStyle = biomeFill;
              mctx.fillRect(
                Math.round(mp.x - dotSize * 0.48),
                Math.round(mp.y - dotSize * 0.48),
                Math.ceil(dotSize * 0.96),
                Math.ceil(dotSize * 0.96),
              );
            }
          }

          // Pulsing magenta-gold dots for active Rift Dungeons
          for (const rf of snap.rifts) {
            if (rf.status === 'collapsed') continue;
            const wp = axialToPixel(rf.q, rf.r);
            const mp = toMm(wp.x, wp.y);
            const rPulse = 0.6 + 0.4 * Math.sin(t * 6.5 + rf.q + rf.r);
            const rad = 2.6 + rPulse * 2.1;
            mctx.save();
            mctx.beginPath();
            mctx.arc(mp.x, mp.y, rad, 0, Math.PI * 2);
            mctx.fillStyle =
              rf.status === 'claimed'
                ? '#2dd4bf'
                : rf.status === 'telegraph'
                  ? '#fbbf24'
                  : '#f472b6';
            mctx.fill();
            mctx.lineWidth = 1.2;
            mctx.strokeStyle = '#fef08a';
            mctx.stroke();
            mctx.restore();
          }

          // Animated dashed lines + moving squad dot for active marches on minimap
          mctx.save();
          mctx.setLineDash([2.5, 2]);
          mctx.lineDashOffset = -t * 10;
          const nowMm = Date.now();
          for (const march of snap.marches) {
            if (march.status === 'resolved' || march.status === 'expired') continue;
            const fromW = axialToPixel(march.fromQ, march.fromR);
            const fromM = toMm(fromW.x, fromW.y);
            let tq = march.revealedTargetQ;
            let tr = march.revealedTargetR;
            if (tq === undefined && myAddr && march.attacker === myAddr) {
              const w = getMarchWitness(myAddr, march.id, march.marchCommitment);
              if (w) {
                tq = w.targetQ;
                tr = w.targetR;
              }
            }
            if (tq !== undefined && tr !== undefined) {
              const toW = axialToPixel(tq, tr);
              const toM = toMm(toW.x, toW.y);
              const lordMm = snap.lords[march.attacker];
              const isKnownMm = Boolean(
                (myAddr && march.attacker === myAddr) ||
                  (myWarbandId !== null && lordMm?.warbandId === myWarbandId) ||
                  march.revealedSquad,
              );
              const mColor = isKnownMm ? '#ffffff' : '#c084fc';
              const totMm = Math.max(1500, march.etaAt - march.launchedAt);
              const progMm = Math.max(0, Math.min(1, (nowMm - march.launchedAt) / totMm));
              mctx.strokeStyle = mColor;
              mctx.lineWidth = 1.5;
              mctx.beginPath();
              mctx.moveTo(fromM.x, fromM.y);
              mctx.lineTo(toM.x, toM.y);
              mctx.stroke();

              mctx.fillStyle = isKnownMm ? (lordMm?.color || '#fde047') : '#c084fc';
              mctx.beginPath();
              mctx.arc(
                fromM.x + (toM.x - fromM.x) * progMm,
                fromM.y + (toM.y - fromM.y) * progMm,
                2.2,
                0,
                Math.PI * 2,
              );
              mctx.fill();
            } else {
              // Hidden rival march origin ping (stealth violet!)
              const ping = 0.6 + 0.4 * Math.sin(t * 7 + march.fromQ);
              mctx.fillStyle = `rgba(192, 132, 252, ${ping})`;
              mctx.beginPath();
              mctx.arc(fromM.x, fromM.y, 2.5, 0, Math.PI * 2);
              mctx.fill();
            }
          }
          mctx.restore();

          // Bright camera viewport rectangle showing visible map window
          const leftInset = stateRef.current.leftCollapsed
            ? 0
            : rect.width >= 1180
              ? 352
              : rect.width >= 900
                ? 312
                : 0;
          const rightInset = stateRef.current.rightCollapsed
            ? 0
            : rect.width >= 1180
              ? 387
              : rect.width >= 900
                ? 342
                : 0;
          const visLeftW = (leftInset - cam.x) / cam.zoom;
          const visRightW = (rect.width - rightInset - cam.x) / cam.zoom;
          const visTopW = (68 - cam.y) / cam.zoom;
          const visBotW = (rect.height - 64 - cam.y) / cam.zoom;

          const pTL = toMm(visLeftW, visTopW);
          const pBR = toMm(visRightW, visBotW);
          const vx = Math.max(1, pTL.x);
          const vy = Math.max(1, pTL.y);
          const vw = Math.min(mmW - vx - 1, Math.max(8, pBR.x - vx));
          const vh = Math.min(mmH - vy - 1, Math.max(8, pBR.y - vy));

          mctx.save();
          mctx.strokeStyle = '#fef08a';
          mctx.lineWidth = 1.6;
          mctx.strokeRect(vx, vy, vw, vh);
          mctx.fillStyle = 'rgba(254, 240, 138, 0.09)';
          mctx.fillRect(vx, vy, vw, vh);
          mctx.restore();
        }
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  // Mouse / Wheel / Multi-Touch Pointer Events (1-finger pan/tap <= 6px, 2-finger pinch-to-zoom + pan)
  const syncPinchState = (canvas: HTMLCanvasElement) => {
    const pts = Array.from(activePointersRef.current.values());
    if (pts.length < 2) {
      pinchRef.current.active = false;
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const p1 = pts[0];
    const p2 = pts[1];
    pinchRef.current = {
      active: true,
      lastDist: Math.hypot(p2.x - p1.x, p2.y - p1.y),
      lastMidX: (p1.x + p2.x) / 2 - rect.left,
      lastMidY: (p1.y + p2.y) / 2 - rect.top,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'mouse' && e.button === 2) return; // handled by onContextMenu quick action
    cameraTargetRef.current = null;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Some synthetic events cannot capture pointers
    }

    if (activePointersRef.current.size === 1) {
      suppressClickRef.current = false;
      dragRef.current = {
        dragging: true,
        moved: false,
        startX: e.clientX,
        startY: e.clientY,
        camStartX: camRef.current.x,
        camStartY: camRef.current.y,
      };
    } else if (activePointersRef.current.size >= 2) {
      suppressClickRef.current = true;
      dragRef.current.dragging = false;
      dragRef.current.moved = true;
      hoveredRef.current = null;
      setHoverInfo(null);
      syncPinchState(e.currentTarget);
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (!onQuickRightClick || !snapshot || !myAddress || !selectedCoord) return;
    const origin = snapshot.tiles.find(
      (t) => t.q === selectedCoord.q && t.r === selectedCoord.r && t.owner === myAddress,
    );
    if (!origin || origin.reserveUnits < 2) return;
    const target = hitTestTile(e.clientX, e.clientY);
    if (!target) return;
    const dist = hexDistance(origin.q, origin.r, target.q, target.r);
    if (dist < 1 || dist > 4) return;
    const riftHere = snapshot.rifts.find(
      (rf) => rf.q === target.q && rf.r === target.r && rf.status !== 'collapsed',
    );
    const kind = classifyTargetTile(target, riftHere, snapshot, myAddress);
    const pt = axialToPixel(target.q, target.r);
    reinforceRingsRef.current.push({
      x: pt.x,
      y: pt.y,
      bornAt: performance.now(),
      color: kind === 'reinforce' ? '#34d399' : kind === 'rift' ? '#f472b6' : '#fbbf24',
    });
    onQuickRightClick(target.q, target.r);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // Two-finger simultaneous pinch-to-zoom around midpoint & two-finger pan
    if (activePointersRef.current.size >= 2) {
      const pts = Array.from(activePointersRef.current.values());
      const rect = e.currentTarget.getBoundingClientRect();
      const p1 = pts[0];
      const p2 = pts[1];
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const midX = (p1.x + p2.x) / 2 - rect.left;
      const midY = (p1.y + p2.y) / 2 - rect.top;

      if (!pinchRef.current.active) {
        pinchRef.current = { active: true, lastDist: dist, lastMidX: midX, lastMidY: midY };
        setHoverInfo(null);
        return;
      }

      const oldZoom = camRef.current.zoom;
      const worldX = (pinchRef.current.lastMidX - camRef.current.x) / oldZoom;
      const worldY = (pinchRef.current.lastMidY - camRef.current.y) / oldZoom;
      const ratio = pinchRef.current.lastDist > 4 && dist > 4 ? dist / pinchRef.current.lastDist : 1;
      const newZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, oldZoom * ratio));

      const gridSize = stateRef.current.snapshot?.gridSize ?? 16;
      const clampedPinch = clampCamera(
        midX - worldX * newZoom,
        midY - worldY * newZoom,
        newZoom,
        rect.width,
        rect.height,
        gridSize,
      );
      camRef.current.x = clampedPinch.x;
      camRef.current.y = clampedPinch.y;
      camRef.current.zoom = newZoom;

      pinchRef.current = { active: true, lastDist: dist, lastMidX: midX, lastMidY: midY };
      setHoverInfo(null);
      return;
    }

    if (dragRef.current.dragging) {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      if (Math.hypot(dx, dy) > 6) {
        dragRef.current.moved = true;
      }
      if (dragRef.current.moved) {
        const rect = e.currentTarget.getBoundingClientRect();
        const gridSize = stateRef.current.snapshot?.gridSize ?? 16;
        const clampedDrag = clampCamera(
          dragRef.current.camStartX + dx,
          dragRef.current.camStartY + dy,
          camRef.current.zoom,
          rect.width,
          rect.height,
          gridSize,
        );
        camRef.current.x = clampedDrag.x;
        camRef.current.y = clampedDrag.y;
        setHoverInfo(null);
      }
      return;
    }

    if (e.pointerType === 'touch') return;
    const tile = hitTestTile(e.clientX, e.clientY);
    hoveredRef.current = tile ? { q: tile.q, r: tile.r } : null;
    if (tile && snapshot) {
      const rift = snapshot.rifts.find(
        (rf) => rf.q === tile.q && rf.r === tile.r && rf.status !== 'collapsed',
      );
      setHoverInfo({ x: e.clientX, y: e.clientY, tile, rift });
    } else {
      setHoverInfo(null);
    }
  };

  const releasePointer = (e: React.PointerEvent<HTMLCanvasElement>, allowClick: boolean) => {
    const hadPointer = activePointersRef.current.delete(e.pointerId);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors for synthetic events
    }

    const remaining = activePointersRef.current.size;
    if (remaining >= 2) {
      syncPinchState(e.currentTarget);
      return;
    }
    if (remaining === 1) {
      // Smooth handoff from 2-finger pinch to 1-finger pan while keeping tap suppressed
      pinchRef.current.active = false;
      suppressClickRef.current = true;
      const [onlyPt] = Array.from(activePointersRef.current.values());
      dragRef.current = {
        dragging: true,
        moved: true,
        startX: onlyPt.x,
        startY: onlyPt.y,
        camStartX: camRef.current.x,
        camStartY: camRef.current.y,
      };
      return;
    }

    const wasDragging = dragRef.current.dragging;
    const wasMoved = dragRef.current.moved;
    const wasSuppressed = suppressClickRef.current;
    dragRef.current.dragging = false;
    dragRef.current.moved = false;
    pinchRef.current.active = false;
    suppressClickRef.current = false;

    if (allowClick && hadPointer && wasDragging && !wasMoved && !wasSuppressed) {
      const tile = hitTestTile(e.clientX, e.clientY);
      if (tile) {
        if (targetingFrom && onPickTarget) {
          const dist = hexDistance(targetingFrom.q, targetingFrom.r, tile.q, tile.r);
          if (dist >= 1 && dist <= targetingMaxRange) {
            onPickTarget(tile.q, tile.r);
            return;
          }
        }
        onSelectTile(tile.q, tile.r);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    releasePointer(e, true);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    releasePointer(e, false);
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLCanvasElement>) => {
    hoveredRef.current = null;
    setHoverInfo(null);
    let captured = false;
    try {
      captured = e.currentTarget.hasPointerCapture(e.pointerId);
    } catch {
      captured = false;
    }
    if (!captured && activePointersRef.current.has(e.pointerId)) {
      releasePointer(e, false);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    cameraTargetRef.current = null;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const oldZoom = camRef.current.zoom;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const newZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, oldZoom * factor));

    const gridSize = stateRef.current.snapshot?.gridSize ?? 16;
    const clamped = clampCamera(
      mx - ((mx - camRef.current.x) / oldZoom) * newZoom,
      my - ((my - camRef.current.y) / oldZoom) * newZoom,
      newZoom,
      rect.width,
      rect.height,
      gridSize,
    );
    camRef.current.x = clamped.x;
    camRef.current.y = clamped.y;
    camRef.current.zoom = newZoom;
  };

  const zoomStep = (mult: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const base = cameraTargetRef.current ?? camRef.current;
    const oldZoom = base.zoom;
    const newZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, oldZoom * mult));
    const gridSize = stateRef.current.snapshot?.gridSize ?? 16;
    const clamped = clampCamera(
      cx - ((cx - base.x) / oldZoom) * newZoom,
      cy - ((cy - base.y) / oldZoom) * newZoom,
      newZoom,
      rect.width,
      rect.height,
      gridSize,
    );
    cameraTargetRef.current = {
      x: clamped.x,
      y: clamped.y,
      zoom: newZoom,
    };
  };

  const focusMyStronghold = () => {
    if (!snapshot || !myAddress) return;
    const sh =
      snapshot.tiles.find((t) => t.owner === myAddress && t.isStronghold) ||
      snapshot.tiles.find((t) => t.owner === myAddress);
    if (sh) {
      focusCoord(sh.q, sh.r, 1.12);
      onSelectTile(sh.q, sh.r);
    }
  };

  const myHasKeep = Boolean(
    snapshot && myAddress && snapshot.tiles.some((t) => t.owner === myAddress),
  );
  const activeRiftCount = snapshot
    ? snapshot.rifts.filter((r) => r.status !== 'collapsed').length
    : 0;

  return (
    <>
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
        onContextMenu={handleContextMenu}
        onWheel={handleWheel}
        style={{
          position: 'fixed',
          inset: 0,
          width: '100vw',
          height: '100vh',
          cursor: targetingFrom ? 'crosshair' : dragRef.current.dragging ? 'grabbing' : 'grab',
          touchAction: 'none',
        }}
      />

      {/* Crisp Floating Hover Tooltip */}
      {hoverInfo && snapshot && (() => {
        const hoverUnit = hoverInfo.rift
          ? getDominantUnit(hoverInfo.rift.guardians, 'arcanist')
          : hoverInfo.tile.owner
            ? hashToUnitKey(`${hoverInfo.tile.owner}:${hoverInfo.tile.q},${hoverInfo.tile.r}`)
            : getDominantUnit(hoverInfo.tile.neutralGuards, 'vanguard');
        const hoverIcon = hoverInfo.rift
          ? getRiftSprite(hoverInfo.rift.tier)
          : hoverInfo.tile.owner
            ? getKeepSprite(hoverInfo.tile.structures.keep)
            : BIOME_PROPS[hoverInfo.tile.biome];
        const targetDist = targetingFrom
          ? hexDistance(targetingFrom.q, targetingFrom.r, hoverInfo.tile.q, hoverInfo.tile.r)
          : 0;
        const targetInRange = Boolean(targetingFrom && targetDist >= 1 && targetDist <= targetingMaxRange);
        const targetKind = targetingFrom
          ? classifyTargetTile(hoverInfo.tile, hoverInfo.rift, snapshot, myAddress)
          : null;

        return (
          <div
            className="game-panel"
            style={{
              position: 'fixed',
              left: Math.min(window.innerWidth - 250, hoverInfo.x + 16),
              top: Math.min(window.innerHeight - 130, hoverInfo.y + 16),
              zIndex: 40,
              padding: '8px 11px',
              pointerEvents: 'none',
              minWidth: 205,
              fontSize: 12,
              display: 'flex',
              alignItems: 'center',
              gap: 9,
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
                <span className="font-display" style={{ fontWeight: 700, color: BIOME_META[hoverInfo.tile.biome].accent }}>
                  {BIOME_META[hoverInfo.tile.biome].name}
                </span>
                <span className="mono" style={{ fontSize: 11, color: '#b8b0d8' }}>
                  ({hoverInfo.tile.q}, {hoverInfo.tile.r})
                </span>
              </div>
              <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 2 }}>
                {BIOME_META[hoverInfo.tile.biome].bonus}
              </div>
              {hoverInfo.tile.owner ? (
                <div style={{ marginTop: 4, fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <img src={UNIT_PORTRAITS[hoverUnit]} alt={hoverUnit} className="monster-avatar-sm" style={{ width: 16, height: 16 }} />
                  <span style={{ color: snapshot.lords[hoverInfo.tile.owner]?.color || '#fff' }}>
                    {snapshot.lords[hoverInfo.tile.owner]?.callsign || shortAddress(hoverInfo.tile.owner)}
                  </span>
                  <span>• Lv{hoverInfo.tile.structures.keep} • T{hoverInfo.tile.threatTier}</span>
                </div>
              ) : (
                <div style={{ marginTop: 4, fontSize: 11, color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <img src={UNIT_PORTRAITS[hoverUnit]} alt={hoverUnit} className="monster-avatar-sm" style={{ width: 16, height: 16 }} />
                  <span>Unclaimed • {totalSquadUnits(hoverInfo.tile.neutralGuards)} critters</span>
                </div>
              )}
              {hoverInfo.rift && (
                <div style={{ marginTop: 4, fontSize: 11.5, color: '#f472b6', fontWeight: 700 }}>
                  {hoverInfo.rift.name} ({hoverInfo.rift.status.toUpperCase()})
                </div>
              )}
              {targetingFrom && (
                <div
                  style={{
                    marginTop: 4,
                    fontSize: 11,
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
      })()}

      {/* Bottom Map Camera Controls */}
      <div className={`game-panel map-controls ${leftCollapsed ? 'left-collapsed' : ''}`}>
        <button className="btn-chunky btn-slate btn-sm" onClick={() => zoomStep(1.18)} title="Zoom In">
          <Plus size={14} />
        </button>
        <button className="btn-chunky btn-slate btn-sm" onClick={() => zoomStep(0.84)} title="Zoom Out">
          <Minus size={14} />
        </button>
        <button className="btn-chunky btn-slate btn-sm" onClick={() => resetCamera(false)} title="Fit Continent (F)">
          <RotateCcw size={13} /> Fit
        </button>
        {myHasKeep && (
          <button className="btn-chunky btn-mint btn-sm" onClick={focusMyStronghold} title="Center on My Keep (H)">
            <Compass size={14} /> My Keep
          </button>
        )}
        {selectedCoord && (
          <span className="mono" style={{ fontSize: 11.5, color: '#c4b5fd', paddingLeft: 4 }}>
            <Crosshair size={12} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 3 }} />
            ({selectedCoord.q},{selectedCoord.r})
          </span>
        )}
      </div>

      {/* Collapsible Interactive Pixel Minimap Overlay */}
      {snapshot && (
        minimapCollapsed ? (
          <button
            type="button"
            className={`minimap-pill ${rightCollapsed ? 'right-collapsed' : ''}`}
            aria-label="Expand Continent Minimap"
            title={`Expand ${snapshot.gridSize}×${snapshot.gridSize} interactive minimap`}
            onClick={() => setMinimapCollapsed(false)}
          >
            <span>{snapshot.gridSize}×{snapshot.gridSize} Map</span>
            <span style={{ color: 'rgba(184, 176, 216, 0.55)' }}>·</span>
            <span style={{ color: '#f472b6' }}>{activeRiftCount} Rifts</span>
            <ChevronUp size={13} color="#fde047" />
          </button>
        ) : (
          <div className={`minimap-dock ${rightCollapsed ? 'right-collapsed' : ''}`} aria-label="Continent Minimap">
            <div className="minimap-header">
              <span>{snapshot.gridSize}×{snapshot.gridSize} Atlas</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ color: '#f472b6' }}>{activeRiftCount} Rifts</span>
                <button
                  type="button"
                  className="minimap-collapse-btn"
                  aria-label="Collapse Continent Minimap"
                  title="Collapse minimap"
                  onClick={() => setMinimapCollapsed(true)}
                >
                  <Minus size={11} strokeWidth={3} />
                </button>
              </span>
            </div>
            <canvas
              ref={minimapCanvasRef}
              className="minimap-canvas"
              title="Click or drag to pan across the continent"
              onPointerDown={(e) => {
                minimapDragRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                panFromMinimap(e.clientX, e.clientY, true);
              }}
              onPointerMove={(e) => {
                if (!minimapDragRef.current) return;
                panFromMinimap(e.clientX, e.clientY, false);
              }}
              onPointerUp={(e) => {
                minimapDragRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
              onPointerCancel={() => {
                minimapDragRef.current = false;
              }}
            />
          </div>
        )
      )}
    </>
  );
};
