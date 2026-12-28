/**
 * Modular Dark Forest Fog-of-War & Spatial Navigation Canvas 2D Helpers.
 * Pure rendering functions with zero React state and zero raw Unicode emojis.
 */

export type FogTileVisibility = 'unexplored' | 'explored' | 'visible';

export interface FogAwareTileLike {
  visibility?: FogTileVisibility;
}

export interface FogAwareSnapshotLike {
  fogMode?: boolean;
  exploredCount?: number;
  hiddenRiftCount?: number;
}

export interface OffscreenHomeIndicator {
  /** True when the player's Keep is outside the safe visible viewport (pill should be shown). */
  visible: boolean;
  /** Pinned viewport X coordinate in CSS pixels. */
  x: number;
  /** Pinned viewport Y coordinate in CSS pixels. */
  y: number;
  /** Angle in radians pointing from the viewport center toward the off-screen Keep. */
  angleRad: number;
  /** Distance in hexes from the current viewport center to the Keep. */
  distHexes: number;
}

/**
 * Resolve a tile's fog visibility, defaulting to 'visible' when undefined
 * so legacy non-fog snapshots render fully illuminated.
 */
export function getTileVisibility(tile: FogAwareTileLike | null | undefined): FogTileVisibility {
  if (!tile || !tile.visibility) return 'visible';
  return tile.visibility;
}

/** Trace a pointy-top hexagon matching HexAtlasCanvas axial/odd-r projection. */
function traceFogHex(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    const px = cx + size * Math.cos(angle);
    const py = cy + size * Math.sin(angle);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/** Deterministic integer hash in [0, 1) from tile coordinates and salt. */
function hashCoord(q: number, r: number, salt: number): number {
  let h = (q * 374761393 + r * 668265263 + salt * 1442695041) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  h = h ^ (h >> 16);
  return (h >>> 0) / 4294967296;
}

/** Draw a small pill rectangle for micro-tags like "SCAN". */
function tracePillRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  rad: number,
): void {
  const rr = Math.min(rad, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/**
 * Draw a calm, atmospheric Dark Forest mist hex over an unexplored tile.
 * - Velvety deep-indigo gradient (`#0d0a1e` -> `#151030`) with deterministic twinkling motes.
 * - Frontier tiles get a gentle breathing cyan-violet mist edge so explorable borders glow naturally.
 * - Hovered frontier tiles display a crisp teal scanner ring, pixel crosshair, and "SCAN" micro-tag.
 * - Actively scanning tiles play an animated rotating radar sweep arc with a bright cyan pulse.
 */
export function drawUnexploredHex(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  q: number,
  rCoord: number,
  nowMs: number,
  isFrontier: boolean,
  isHovered: boolean,
  isScanning: boolean,
): void {
  const t = nowMs / 1000;
  const seed = hashCoord(q, rCoord, 7);

  ctx.save();

  // Subtle dark slate bevel underneath so mist tiles still sit cleanly on the archipelago
  traceFogHex(ctx, cx, cy + 6, r);
  ctx.fillStyle = '#090716';
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = '#070512';
  ctx.stroke();

  // Velvety deep-indigo mist body
  const mistGrad = ctx.createLinearGradient(cx, cy - r, cx, cy + r);
  if (isScanning) {
    mistGrad.addColorStop(0, '#14193a');
    mistGrad.addColorStop(1, '#10223e');
  } else if (isFrontier) {
    mistGrad.addColorStop(0, '#120f2b');
    mistGrad.addColorStop(1, '#18143b');
  } else {
    mistGrad.addColorStop(0, '#0d0a1e');
    mistGrad.addColorStop(1, '#151030');
  }
  traceFogHex(ctx, cx, cy, r);
  ctx.fillStyle = mistGrad;
  ctx.fill();

  // Clip interior mist motes & radar sweep cleanly inside the hex
  ctx.save();
  ctx.clip();

  // Faint diagonal mist sheen
  const drift = Math.sin(t * 0.45 + seed * Math.PI * 2) * 8;
  const sheenGrad = ctx.createRadialGradient(
    cx + drift - 6,
    cy - r * 0.25,
    2,
    cx + drift - 6,
    cy - r * 0.25,
    r * 0.95,
  );
  sheenGrad.addColorStop(
    0,
    isFrontier ? 'rgba(94, 234, 212, 0.08)' : 'rgba(139, 92, 246, 0.06)',
  );
  sheenGrad.addColorStop(1, 'rgba(13, 10, 30, 0)');
  ctx.fillStyle = sheenGrad;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

  // Deterministic twinkling pixel stars / mist motes (2-3 calm specks per hex)
  const moteCount = seed > 0.62 ? 3 : 2;
  for (let i = 0; i < moteCount; i++) {
    const mx = (hashCoord(q, rCoord, 19 + i * 11) - 0.5) * r * 1.15;
    const my = (hashCoord(q, rCoord, 41 + i * 17) - 0.5) * r * 1.05;
    const freq = 0.9 + hashCoord(q, rCoord, 73 + i * 13) * 1.2;
    const phase = hashCoord(q, rCoord, 97 + i * 23) * Math.PI * 2;
    const twinkle = 0.14 + 0.34 * (0.5 + 0.5 * Math.sin(t * freq + phase));
    const pxSize = i === 0 && seed > 0.72 ? 3 : 2;
    ctx.fillStyle =
      i === 0 && isFrontier
        ? `rgba(94, 234, 212, ${twinkle + 0.12})`
        : i % 2 === 0
          ? `rgba(196, 181, 253, ${twinkle})`
          : `rgba(148, 163, 184, ${twinkle * 0.85})`;
    ctx.fillRect(Math.round(cx + mx), Math.round(cy + my), pxSize, pxSize);
  }

  // Animated rotating radar sweep arc when scanning this hex
  if (isScanning) {
    const sweepAngle = t * 5.2;
    const sweepR = r * 0.88;
    const pulse = 0.55 + 0.45 * Math.sin(t * 9.0);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = `rgba(45, 212, 191, ${0.14 + pulse * 0.12})`;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, sweepR, sweepAngle - 1.15, sweepAngle);
    ctx.closePath();
    ctx.fill();

    // Leading bright cyan sweep arm
    ctx.strokeStyle = `rgba(153, 246, 228, ${0.85 + pulse * 0.15})`;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(sweepAngle) * sweepR, Math.sin(sweepAngle) * sweepR);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();

  // Calm dark hex grid seam
  traceFogHex(ctx, cx, cy, r);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = isFrontier ? 'rgba(67, 56, 138, 0.55)' : 'rgba(28, 22, 58, 0.65)';
  ctx.stroke();

  // Frontier breathing cyan-violet mist edge
  if (isFrontier && !isHovered && !isScanning) {
    const breath = 0.5 + 0.5 * Math.sin(t * 2.4 + seed * 6.28);
    traceFogHex(ctx, cx, cy, r - 2.2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = `rgba(94, 234, 212, ${0.22 + breath * 0.28})`;
    ctx.shadowColor = '#2dd4bf';
    ctx.shadowBlur = 4 + breath * 4;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  // Actively scanning bright cyan ring pulse
  if (isScanning) {
    const pulse = 0.5 + 0.5 * Math.sin(t * 10);
    traceFogHex(ctx, cx, cy, r - 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = `rgba(103, 232, 249, ${0.72 + pulse * 0.28})`;
    ctx.shadowColor = '#22d3ee';
    ctx.shadowBlur = 12;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Centered pulsing sonar dot
    ctx.beginPath();
    ctx.arc(cx, cy, 4 + pulse * 3.5, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(165, 243, 252, ${0.65 + pulse * 0.35})`;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = '#ecfeff';
    ctx.fill();
  } else if (isHovered && isFrontier) {
    // Crisp teal scanner ring + subtle pixel crosshair + "SCAN" micro-tag
    traceFogHex(ctx, cx, cy, r - 2);
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = '#2dd4bf';
    ctx.shadowColor = '#14b8a6';
    ctx.shadowBlur = 10;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Concentric dashed scanner circle
    const ringR = r * 0.44;
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = -t * 16;
    ctx.strokeStyle = 'rgba(153, 246, 228, 0.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy - 3, ringR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Subtle pixel crosshair
    ctx.fillStyle = '#5eead4';
    const chY = cy - 3;
    ctx.fillRect(Math.round(cx - 1), Math.round(chY - 9), 2, 5);
    ctx.fillRect(Math.round(cx - 1), Math.round(chY + 4), 2, 5);
    ctx.fillRect(Math.round(cx - 9), Math.round(chY - 1), 5, 2);
    ctx.fillRect(Math.round(cx + 4), Math.round(chY - 1), 5, 2);

    // Compact "SCAN" micro-tag
    const pillW = 38;
    const pillH = 13;
    const px = cx - pillW / 2;
    const py = cy + 12;
    tracePillRect(ctx, px, py, pillW, pillH, 6.5);
    ctx.fillStyle = '#0f3d3e';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = '#5eead4';
    ctx.stroke();
    ctx.fillStyle = '#ccfbf1';
    ctx.font = '700 9.5px Fredoka, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('SCAN', cx, py + 9.4);
  } else if (isHovered) {
    // Non-frontier deep mist hover: quiet violet-slate outline so player knows it's locked mist
    traceFogHex(ctx, cx, cy, r - 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.52)';
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Draw a cool dusky translucent shroud over 'explored' tiles outside active vision,
 * keeping remembered terrain calm and clearly distinct from bright 'visible' tiles.
 */
export function drawExploredVeil(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
): void {
  ctx.save();
  traceFogHex(ctx, cx, cy, r);
  ctx.fillStyle = 'rgba(11, 9, 28, 0.50)';
  ctx.fill();

  // Subtle dusky inner rim separating remembered fog from sunlit active vision
  traceFogHex(ctx, cx, cy, r - 1.2);
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(129, 140, 248, 0.16)';
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw a juicy radial mist-parting ring (gold/teal expanding glow) whenever a hex
 * transitions from 'unexplored' to 'explored' or 'visible'.
 * @param progress Normalized animation progress in [0, 1] over ~450ms.
 */
export function drawFogRevealRipple(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  progress: number,
): void {
  const p = Math.max(0, Math.min(1, progress));
  const easeOut = 1 - Math.pow(1 - p, 3);
  const fade = 1 - p;

  ctx.save();

  // Soft interior warm flash that clears away rapidly
  if (p < 0.65) {
    const flashAlpha = (1 - p / 0.65) * 0.34;
    traceFogHex(ctx, cx, cy, r * (0.95 + easeOut * 0.1));
    ctx.fillStyle = `rgba(94, 234, 212, ${flashAlpha})`;
    ctx.fill();
  }

  // Primary expanding teal mist-parting hex ring
  traceFogHex(ctx, cx, cy, r * (0.35 + easeOut * 0.92));
  ctx.lineWidth = 3.5 * fade + 1;
  ctx.strokeStyle = `rgba(94, 234, 212, ${fade * 0.9})`;
  ctx.shadowColor = '#2dd4bf';
  ctx.shadowBlur = 10 * fade;
  ctx.stroke();

  // Secondary warm golden inner ring
  const innerRad = Math.max(4, r * (0.18 + easeOut * 0.72));
  ctx.beginPath();
  ctx.arc(cx, cy, innerRad, 0, Math.PI * 2);
  ctx.lineWidth = 2.4 * fade + 0.6;
  ctx.strokeStyle = `rgba(253, 224, 71, ${fade * 0.85})`;
  ctx.shadowColor = '#fbbf24';
  ctx.shadowBlur = 8 * fade;
  ctx.stroke();

  ctx.shadowBlur = 0;

  // 6 tiny pixel sparkles radiating out along hex vertices
  for (let i = 0; i < 6; i++) {
    const ang = (Math.PI / 180) * (60 * i - 30);
    const dist = r * (0.3 + easeOut * 0.88);
    const sx = cx + Math.cos(ang) * dist;
    const sy = cy + Math.sin(ang) * dist;
    ctx.fillStyle =
      i % 2 === 0
        ? `rgba(253, 224, 71, ${fade})`
        : `rgba(153, 246, 228, ${fade})`;
    const sz = Math.max(2, Math.round(4 * fade + 1));
    ctx.fillRect(Math.round(sx - sz / 2), Math.round(sy - sz / 2), sz, sz);
  }

  ctx.restore();
}

/**
 * Compute an edge-pinned directional home compass indicator when the player's
 * Keep has scrolled outside the safe visible canvas area.
 *
 * Returns `visible: true` when the Keep is OFF-screen (indicator should render),
 * and `visible: false` when the Keep is already clearly visible on-screen.
 */
export function computeOffscreenHomeIndicator(
  keepScreenX: number,
  keepScreenY: number,
  viewW: number,
  viewH: number,
  marginLeft: number,
  marginRight: number,
  marginTop: number,
  marginBottom: number,
  worldDistHexes?: number,
): OffscreenHomeIndicator {
  const minX = marginLeft;
  const maxX = Math.max(minX + 1, viewW - marginRight);
  const minY = marginTop;
  const maxY = Math.max(minY + 1, viewH - marginBottom);

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const dx = keepScreenX - centerX;
  const dy = keepScreenY - centerY;
  const angleRad = Math.atan2(dy, dx);
  const distHexes =
    typeof worldDistHexes === 'number' && Number.isFinite(worldDistHexes)
      ? Math.max(1, Math.round(worldDistHexes))
      : Math.max(1, Math.round(Math.hypot(dx, dy) / 72));

  const isOnScreen =
    keepScreenX >= minX &&
    keepScreenX <= maxX &&
    keepScreenY >= minY &&
    keepScreenY <= maxY;

  if (isOnScreen) {
    return {
      visible: false,
      x: keepScreenX,
      y: keepScreenY,
      angleRad,
      distHexes,
    };
  }

  // Ray-box intersection from safe viewport center to safe box perimeter
  const halfW = (maxX - minX) / 2;
  const halfH = (maxY - minY) / 2;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  let scale = 1;
  if (absDx > 0.001 || absDy > 0.001) {
    const scaleX = absDx > 0.001 ? halfW / absDx : Number.POSITIVE_INFINITY;
    const scaleY = absDy > 0.001 ? halfH / absDy : Number.POSITIVE_INFINITY;
    scale = Math.min(scaleX, scaleY);
  }

  const x = Math.max(minX, Math.min(maxX, centerX + dx * scale));
  const y = Math.max(minY, Math.min(maxY, centerY + dy * scale));

  return {
    visible: true,
    x,
    y,
    angleRad,
    distHexes,
  };
}
