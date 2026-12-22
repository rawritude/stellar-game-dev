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
} from '@hex-and-dagger/game-core';
import { JuiceEngine, idleBounce } from '@hex-and-dagger/game-juice';
import { getGarrisonWitness, getMarchWitness } from '../lib/zkClient';
import { shortAddress } from '../lib/wallet';
import { sound } from '../lib/sound';
import {
  ALL_SPRITE_URLS,
  BIOME_PROPS,
  getDominantUnit,
  getKeepSprite,
  getRiftSprite,
  hashToUnitKey,
  LOOT_CHEST_SPRITE,
  RELIC_ICONS,
  TRAP_ICONS,
  UNIT_PORTRAITS,
  UNIT_SPRITES,
} from '../lib/sprites';
import { Compass, Crosshair, Minus, Plus, RotateCcw } from 'lucide-react';

interface HexAtlasCanvasProps {
  snapshot: RealmSnapshot | null;
  myAddress: string | null;
  selectedCoord: { q: number; r: number } | null;
  onSelectTile: (q: number, r: number) => void;
  targetingFrom: { q: number; r: number } | null;
  targetingMaxRange?: number;
  onPickTarget?: (q: number, r: number) => void;
  focusRequest: { q: number; r: number; nonce: number } | null;
}

const HEX_SIZE = 48;
const SQRT3 = Math.sqrt(3);

function axialToPixel(q: number, r: number): { x: number; y: number } {
  return {
    x: HEX_SIZE * SQRT3 * (q + r / 2),
    y: HEX_SIZE * 1.5 * r,
  };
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

// Compute geometric center of the 10x10 axial grid
function getBoardCenter(gridSize = 10) {
  const mid = (gridSize - 1) / 2;
  return axialToPixel(mid, mid);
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
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Camera state in ref for 60fps silky-smooth animation without React re-renders
  const camRef = useRef({
    x: 0,
    y: 0,
    zoom: 0.92,
    initialized: false,
  });

  const dragRef = useRef({
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    camStartX: 0,
    camStartY: 0,
  });

  const hoveredRef = useRef<{ q: number; r: number } | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    x: number;
    y: number;
    tile: TileState;
    rift?: RiftDungeon;
  } | null>(null);

  // Preload all 36 crisp transparent 16-bit pixel sprites once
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
        case 'march_reinforced':
          juice.spawnBurst(wx, wy, 'confetti', 12);
          juice.spawnPopup(wx, wy - 24, 'REINFORCED!', '#5eead4', { size: 10 });
          sound.playRecruit();
          break;
        case 'pvp_battle_resolved':
        case 'neutral_battle_resolved':
        case 'rift_battle_resolved': {
          const combat = (p.combat ?? null) as {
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
          if (typeof combat?.critMultiplierBps === 'number' && combat.critMultiplierBps >= 10600) {
            juice.spawnPopup(
              wx + 18,
              wy - 10,
              `CRIT ${(combat.critMultiplierBps / 10000).toFixed(2)}x!`,
              '#fde047',
              { size: 9.5 },
            );
          }
          const isMineDefender = Boolean(myAddress && p.defender === myAddress);
          const wonForSound = isMineDefender ? !attackerWon : attackerWon;
          const label =
            ev.type === 'rift_battle_resolved' && attackerWon
              ? 'RIFT CLAIMED!'
              : attackerWon
                ? 'VICTORY!'
                : 'DEFENDED!';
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
          juice.spawnBurst(wx, wy, 'clash', 14);
          juice.spawnPopup(wx, wy - 26, 'SURGE!', '#fb7185', { size: 10 });
          juice.triggerShake(3.5, 200);
          sound.playTrapSpring();
          break;
        case 'rift_collapse_ready':
          juice.spawnBurst(wx, wy, 'coins', 14);
          juice.spawnPopup(wx, wy - 26, 'LOOT READY!', '#fde047', { size: 10 });
          sound.playLootBurst();
          break;
        case 'rift_collapsed':
          juice.spawnBurst(wx, wy, 'coins', 22);
          juice.spawnBurst(wx, wy, 'confetti', 24);
          juice.spawnPopup(wx, wy - 30, 'RELIC MINTED!', '#fef08a', { size: 12 });
          juice.triggerShake(5, 280);
          sound.playLootBurst();
          break;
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
      }
    }
  }, [snapshot, myAddress]);

  // Keep latest props accessible inside animation loop
  const stateRef = useRef({
    snapshot,
    myAddress,
    selectedCoord,
    targetingFrom,
    targetingMaxRange,
  });
  stateRef.current = {
    snapshot,
    myAddress,
    selectedCoord,
    targetingFrom,
    targetingMaxRange,
  };

  const resetCamera = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const gridSize = stateRef.current.snapshot?.gridSize ?? 10;
    const center = getBoardCenter(gridSize);
    const fitZoom = Math.min(
      1.05,
      Math.max(0.55, Math.min((rect.width - 280) / 1180, (rect.height - 150) / 860)),
    );
    camRef.current = {
      x: rect.width / 2 - center.x * fitZoom,
      y: rect.height / 2 - center.y * fitZoom + 18,
      zoom: fitZoom,
      initialized: true,
    };
  };

  const focusCoord = (q: number, r: number, targetZoom?: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const p = axialToPixel(q, r);
    const z = targetZoom ?? Math.max(camRef.current.zoom, 1.08);
    camRef.current = {
      x: rect.width / 2 - p.x * z,
      y: rect.height / 2 - p.y * z + 18,
      zoom: z,
      initialized: true,
    };
  };

  useEffect(() => {
    if (focusRequest) {
      focusCoord(focusRequest.q, focusRequest.r, Math.max(camRef.current.zoom, 1.05));
    }
  }, [focusRequest]);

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
        resetCamera();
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

      if (propImg) {
        const flip = seed % 2 === 0 ? 1 : -1;
        const ox = ((seed % 5) - 2) * 2.2;
        const oy = (((seed * 3) % 3) - 1) * 1.8 - 2;
        const size = 40;
        ctx.save();
        ctx.globalAlpha = 0.86;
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

    const drawCartoonCloudFog = (cx: number, cy: number, t: number, seed: number) => {
      const drift = Math.sin(t * 1.8 + seed) * 3.5;
      ctx.save();
      ctx.fillStyle = 'rgba(232, 222, 255, 0.85)';
      ctx.strokeStyle = '#1b1438';
      ctx.lineWidth = 2;
      const puffs = [
        { x: cx - 14 + drift, y: cy + 13, r: 9 },
        { x: cx - 3 + drift * 0.8, y: cy + 16, r: 10 },
        { x: cx + 10 + drift, y: cy + 13, r: 9 },
        { x: cx + 18 - drift * 0.6, y: cy + 6, r: 7 },
      ];
      for (const p of puffs) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      // Little sparkling ZK lock dot
      ctx.fillStyle = '#a855f7';
      ctx.beginPath();
      ctx.arc(cx + drift * 0.5, cy + 14, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillRect(cx + drift * 0.5 - 1.5, cy + 12.5, 3, 3);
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
      ctx.clearRect(0, 0, rect.width, rect.height);

      // Playful starry twilight ocean backdrop
      ctx.save();
      for (let i = 0; i < 38; i++) {
        const sx = ((i * 197 + 43) % 1000) / 1000 * rect.width;
        const sy = ((i * 311 + 89) % 1000) / 1000 * rect.height;
        const twinkle = 0.2 + 0.5 * (0.5 + 0.5 * Math.sin(t * 1.9 + i * 1.3));
        ctx.fillStyle = i % 3 === 0 ? `rgba(251, 191, 36, ${twinkle})` : `rgba(196, 181, 253, ${twinkle})`;
        const sz = i % 4 === 0 ? 3 : 2;
        ctx.fillRect(sx, sy, sz, sz);
      }
      ctx.restore();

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

      // Sort tiles top-to-bottom so 3D cliff bevels layer cleanly
      const sortedTiles = [...snap.tiles].sort((a, b) => a.r - b.r || a.q - b.q);

      // 1) Draw all hex tiles + biome decorations + ownership borders
      for (const tile of sortedTiles) {
        const { x: cx, y: cy } = axialToPixel(tile.q, tile.r);
        const meta = BIOME_META[tile.biome];
        const owner = tile.owner ? snap.lords[tile.owner] : null;
        const isSelected = sel?.q === tile.q && sel?.r === tile.r;
        const isHovered = hoveredRef.current?.q === tile.q && hoveredRef.current?.r === tile.r;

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

        // Owner color inner aura & crisp colored border
        if (owner) {
          traceHex(ctx, cx, cy, HEX_SIZE - 5);
          ctx.strokeStyle = owner.color;
          ctx.lineWidth = 4;
          ctx.stroke();

          traceHex(ctx, cx, cy, HEX_SIZE - 2.5);
          ctx.fillStyle = `${owner.color}28`;
          ctx.fill();
        }

        // Outer dark ink outline
        traceHex(ctx, cx, cy, HEX_SIZE - 1.5);
        ctx.lineWidth = isSelected ? 4 : isHovered ? 3 : 2;
        ctx.strokeStyle = isSelected
          ? '#fef08a'
          : isHovered
            ? '#ffffff'
            : '#140f2b';
        ctx.stroke();

        // Target reticle glow during Stealth March target selection
        if (inTargetRange) {
          const pulse = 0.65 + 0.35 * Math.sin(t * 5 + tile.q + tile.r);
          traceHex(ctx, cx, cy, HEX_SIZE - 6);
          ctx.strokeStyle = `rgba(251, 146, 60, ${pulse})`;
          ctx.lineWidth = 3;
          ctx.stroke();

          ctx.strokeStyle = `rgba(254, 240, 138, ${pulse})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, 11 + pulse * 3, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Subtle coordinate text on empty tiles
        if (!tile.owner && !riftByCoord.has(`${tile.q},${tile.r}`)) {
          ctx.fillStyle = 'rgba(14, 10, 32, 0.55)';
          ctx.font = '700 9px JetBrains Mono, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(`${tile.q},${tile.r}`, cx, cy + 31);
        }
      }

      // 2) Draw Structures, Rifts, Relics, Animated Defenders, Fog-of-War, and Badges on top
      const relicById = new Map(snap.relics.map((rl) => [rl.tokenId, rl]));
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

          // Rival cartoon fog-of-war puffs over hidden garrison!
          if (!isMine && tile.garrisonCommitment) {
            drawCartoonCloudFog(cx, cy, t, tile.q * 7 + tile.r);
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

          // Owner mini label on Strongholds
          if (tile.isStronghold) {
            const shortName = owner.callsign.length > 10 ? owner.callsign.slice(0, 9) + '…' : owner.callsign;
            drawRoundedRect(ctx, cx - 32, cy - 35, 64, 15, 7);
            ctx.fillStyle = 'rgba(16, 12, 34, 0.9)';
            ctx.fill();
            ctx.lineWidth = 1.6;
            ctx.strokeStyle = owner.color;
            ctx.stroke();
            ctx.fillStyle = '#fff9f0';
            ctx.font = '700 9px Fredoka, sans-serif';
            ctx.fillText(isMine ? '★ YOU' : shortName, cx, cy - 24.5);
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

          // Tiny animated pixel defender / guardian peeking beside the Rift!
          const riftUnit = rift.claimer
            ? hashToUnitKey(`${rift.claimer}:${rift.id}`)
            : getDominantUnit(rift.guardians, 'arcanist');
          drawAnimatedMonster(
            riftUnit,
            cx - 21,
            cy + 5,
            23,
            tilePhase + 1.1,
            rift.status === 'open' ? 4.8 : 3.6,
            2.8,
            false,
          );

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

          // Tier Stars pill on top
          const stars = '★'.repeat(rift.tier);
          drawRoundedRect(ctx, cx - 26, cy - 39, 52, 14, 7);
          ctx.fillStyle = '#160f30';
          ctx.fill();
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = ringColor;
          ctx.stroke();
          ctx.fillStyle = rift.status === 'claimed' ? '#5eead4' : '#fde047';
          ctx.font = '700 9.5px Fredoka, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(
            rift.status === 'claimed' ? `👑 ${stars}` : `${stars} T${rift.tier}`,
            cx,
            cy - 29,
          );

          // Countdown text bottom pill
          const targetTime = rift.status === 'telegraph' ? rift.opensAt : rift.collapsesAt;
          const secsLeft = Math.max(0, Math.ceil((targetTime - nowServer) / 1000));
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

      // 3) Draw Animated Stealth Marches along dashed trails with 2-frame bouncing monster sprites!
      const nowClient = Date.now();
      for (const march of snap.marches) {
        if (march.status !== 'marching' && march.status !== 'awaiting_defender_reveal') continue;
        const fromPt = axialToPixel(march.fromQ, march.fromR);
        const lord = snap.lords[march.attacker];
        const marchColor = lord?.color || '#fb923c';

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

        const marchUnit = marchSquad
          ? getDominantUnit(marchSquad, 'raider')
          : hashToUnitKey(march.id);

        const totalMs = Math.max(1000, march.etaAt - march.launchedAt);
        const frac = Math.max(0, Math.min(1, (nowClient - march.launchedAt) / totalMs));
        const secsLeft = Math.max(0, Math.ceil((march.etaAt - nowClient) / 1000));

        if (targetQ !== undefined && targetR !== undefined) {
          const toPt = axialToPixel(targetQ, targetR);
          const headingLeft = toPt.x < fromPt.x;

          // Dashed glowing trail
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([7, 6]);
          ctx.lineDashOffset = -t * 26;
          ctx.moveTo(fromPt.x, fromPt.y);
          ctx.lineTo(toPt.x, toPt.y);
          ctx.strokeStyle = '#120d26';
          ctx.lineWidth = 6;
          ctx.stroke();

          ctx.strokeStyle = marchColor;
          ctx.lineWidth = 3.2;
          ctx.stroke();
          ctx.restore();

          // Current squad position along trail with joyful bounce
          const mx = fromPt.x + (toPt.x - fromPt.x) * frac;
          const my = fromPt.y + (toPt.y - fromPt.y) * frac;

          // Target ring pulse
          ctx.beginPath();
          ctx.arc(toPt.x, toPt.y, 15 + Math.sin(t * 6) * 3, 0, Math.PI * 2);
          ctx.strokeStyle = marchColor;
          ctx.lineWidth = 2.5;
          ctx.stroke();

          // Bouncing 2-frame pixel monster sprite!
          const drewSprite = drawAnimatedMonster(
            marchUnit,
            mx,
            my - 2,
            34,
            march.fromQ + march.fromR,
            7.2,
            5.5,
            headingLeft,
          );
          if (!drewSprite) {
            ctx.beginPath();
            ctx.arc(mx, my, 13, 0, Math.PI * 2);
            ctx.fillStyle = marchColor;
            ctx.fill();
            ctx.lineWidth = 2.5;
            ctx.strokeStyle = '#120d26';
            ctx.stroke();
          }

          // Squad size pill below feet
          drawRoundedRect(ctx, mx - 18, my + 12, 36, 13, 6);
          ctx.fillStyle = marchColor;
          ctx.fill();
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = '#120d26';
          ctx.stroke();
          ctx.fillStyle = '#120d26';
          ctx.font = '700 8.5px Fredoka, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(`⚔${march.squadSize}`, mx, my + 21.5);

          // Timer chip above squad
          const label =
            march.status === 'awaiting_defender_reveal'
              ? 'SIEGE!'
              : secsLeft === 0
                ? 'REVEAL!'
                : `${secsLeft}s`;
          drawRoundedRect(ctx, mx - 22, my - 35, 44, 14, 6);
          ctx.fillStyle = '#140f2b';
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = marchColor;
          ctx.stroke();
          ctx.fillStyle = '#fef08a';
          ctx.font = '700 9px Fredoka, sans-serif';
          ctx.fillText(label, mx, my - 25);
        } else {
          // Rival hidden stealth march — destination concealed by ZK!
          const radarR = 24 + ((t * 36) % 42);
          const radarAlpha = Math.max(0, 1 - (radarR - 24) / 42);
          ctx.beginPath();
          ctx.arc(fromPt.x, fromPt.y, radarR, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(244, 114, 182, ${radarAlpha * 0.85})`;
          ctx.lineWidth = 2.5;
          ctx.stroke();

          const ox = fromPt.x + Math.cos(t * 2.5) * 18;
          const oy = fromPt.y - 26;
          drawAnimatedMonster(marchUnit, ox - 20, oy - 2, 22, t * 0.2, 6.0, 3.0, false);

          drawRoundedRect(ctx, ox - 10, oy - 9, 54, 18, 9);
          ctx.fillStyle = '#be185d';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#120d26';
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.font = '700 9px Fredoka, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(`? ⚔${march.squadSize} ${secsLeft}s`, ox + 17, oy + 3);
        }
      }

      // 4) Render @hex-and-dagger/game-juice Canvas 2D particles & floating popups!
      juice.render(ctx);

      ctx.restore();
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  // Mouse / Wheel / Touch interactions
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = {
      dragging: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      camStartX: camRef.current.x,
      camStartY: camRef.current.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current.dragging) {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      if (Math.hypot(dx, dy) > 5) {
        dragRef.current.moved = true;
      }
      camRef.current.x = dragRef.current.camStartX + dx;
      camRef.current.y = dragRef.current.camStartY + dy;
      setHoverInfo(null);
      return;
    }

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

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasMoved = dragRef.current.moved;
    dragRef.current.dragging = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (!wasMoved) {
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

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const oldZoom = camRef.current.zoom;
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const newZoom = Math.min(2.1, Math.max(0.48, oldZoom * factor));

    camRef.current.x = mx - ((mx - camRef.current.x) / oldZoom) * newZoom;
    camRef.current.y = my - ((my - camRef.current.y) / oldZoom) * newZoom;
    camRef.current.zoom = newZoom;
  };

  const zoomStep = (mult: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const oldZoom = camRef.current.zoom;
    const newZoom = Math.min(2.1, Math.max(0.48, oldZoom * mult));
    camRef.current.x = cx - ((cx - camRef.current.x) / oldZoom) * newZoom;
    camRef.current.y = cy - ((cy - camRef.current.y) / oldZoom) * newZoom;
    camRef.current.zoom = newZoom;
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

  return (
    <>
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          hoveredRef.current = null;
          setHoverInfo(null);
        }}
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
                <div style={{ marginTop: 4, fontSize: 11, color: '#fbbf24', fontWeight: 700 }}>
                  Distance: {hexDistance(targetingFrom.q, targetingFrom.r, hoverInfo.tile.q, hoverInfo.tile.r)} hexes
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Bottom Map Camera Controls */}
      <div className="game-panel map-controls">
        <button className="btn-chunky btn-slate btn-sm" onClick={() => zoomStep(1.18)} title="Zoom In">
          <Plus size={14} />
        </button>
        <button className="btn-chunky btn-slate btn-sm" onClick={() => zoomStep(0.84)} title="Zoom Out">
          <Minus size={14} />
        </button>
        <button className="btn-chunky btn-slate btn-sm" onClick={resetCamera} title="Reset Camera">
          <RotateCcw size={13} /> Reset
        </button>
        {myHasKeep && (
          <button className="btn-chunky btn-mint btn-sm" onClick={focusMyStronghold} title="Center on My Keep">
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
    </>
  );
};
