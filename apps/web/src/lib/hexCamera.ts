import { hexDistance, hexNeighbors } from '@hex-and-dagger/game-core';

export { hexDistance, hexNeighbors };

export type ZoomLod = 'close' | 'region' | 'world';

export const HEX_SIZE = 48;
export const SQRT3 = Math.sqrt(3);
export const MIN_ZOOM = 0.36;
export const MAX_ZOOM = 2.0;

export const LOD_CLOSE_MIN = 1.15;
export const LOD_REGION_MIN = 0.72;
export const ZOOM_PRESET_CLOSE = 1.32;
export const ZOOM_PRESET_REGION = 0.96;
export const ZOOM_PRESET_REGION_CLEARING = 1.08;
export const ZOOM_PRESET_WORLD = 0.62;

export interface BoardBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
}

export interface ViewportLayout {
  leftReserve: number;
  rightReserve: number;
  topReserve: number;
  bottomReserve: number;
  centerScreenX: number;
  centerScreenY: number;
}

export interface MinimapTransform {
  bounds: BoardBounds;
  scale: number;
  offX: number;
  offY: number;
}

export function getZoomLod(z: number): ZoomLod {
  if (z >= LOD_CLOSE_MIN) return 'close';
  if (z >= LOD_REGION_MIN) return 'region';
  return 'world';
}

/**
 * Balanced odd-r offset projection so any N×N logical grid (10×10, 16×16, etc.)
 * renders as a crisp, centered rectangular hex continent archipelago.
 */
export function axialToPixel(q: number, r: number): { x: number; y: number } {
  return {
    x: HEX_SIZE * SQRT3 * (q + (r % 2 === 1 ? 0.5 : 0)),
    y: HEX_SIZE * 1.5 * r,
  };
}

/**
 * Exact O(1) inverse of `axialToPixel` (pointy-top odd-r offset coordinates)
 * using axial-to-cube rounding. Returns `null` when outside `[0, gridSize)`.
 */
export function pixelToHex(
  wx: number,
  wy: number,
  gridSize = 16,
): { q: number; r: number } | null {
  const qAx = ((SQRT3 / 3) * wx - wy / 3) / HEX_SIZE;
  const rAx = ((2 / 3) * wy) / HEX_SIZE;
  const sAx = -qAx - rAx;

  let rq = Math.round(qAx);
  let rr = Math.round(rAx);
  const rs = Math.round(sAx);

  const qDiff = Math.abs(rq - qAx);
  const rDiff = Math.abs(rr - rAx);
  const sDiff = Math.abs(rs - sAx);

  if (qDiff > rDiff && qDiff > sDiff) {
    rq = -rr - rs;
  } else if (rDiff > sDiff) {
    rr = -rq - rs;
  }

  const col = rq + (rr - (rr & 1)) / 2;
  const row = rr;
  if (col < 0 || col >= gridSize || row < 0 || row >= gridSize) {
    return null;
  }
  return { q: col, r: row };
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

export function oddREdgeNeighbor(q: number, r: number, edgeIdx: number): { q: number; r: number } {
  const dirs = r % 2 === 1 ? ODD_R_EDGE_DIRS_ODD : ODD_R_EDGE_DIRS_EVEN;
  const [dq, dr] = dirs[edgeIdx];
  return { q: q + dq, r: r + dr };
}

export function hexCorners(cx: number, cy: number, size: number): Array<{ x: number; y: number }> {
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

export function traceHex(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number) {
  const pts = hexCorners(cx, cy, size);
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < 6; i++) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.closePath();
}

export function drawRoundedRect(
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

/** Exact world-space bounding box of any N×N odd-r rectangular hex continent. */
export function getBoardBounds(gridSize = 16): BoardBounds {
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

/** Exact geometric center of any N×N odd-r offset rectangular grid. */
export function getBoardCenter(gridSize = 16): { x: number; y: number } {
  const maxX = HEX_SIZE * SQRT3 * (gridSize - 0.5);
  const maxY = HEX_SIZE * 1.5 * (gridSize - 1);
  return { x: maxX / 2, y: maxY / 2 };
}

export function getViewportLayout(
  rectW: number,
  rectH: number,
  mode: 'fit' | 'focus',
  leftCollapsed: boolean,
  rightCollapsed: boolean,
): ViewportLayout {
  // Phone: a two-row header and the map buttons on top, navigation or an open sheet below
  // (sheet heights match responsive.css).
  if (rectW <= 760) {
    const topReserve = 146;
    const bottomReserve = !rightCollapsed ? rectH * 0.56 + 46 : !leftCollapsed ? rectH * 0.62 : 128;
    return {
      leftReserve: 12,
      rightReserve: 12,
      topReserve,
      bottomReserve,
      centerScreenX: rectW / 2,
      centerScreenY: topReserve + Math.max(100, rectH - topReserve - bottomReserve) / 2,
    };
  }
  const leftReserve = leftCollapsed
    ? rectW >= 900
      ? 64
      : 16
    : rectW >= 1180
      ? 352
      : rectW >= 900
        ? 312
        : 16;
  const rightReserve = rightCollapsed
    ? 24
    : rectW >= 1180
      ? 387
      : rectW >= 900
        ? 342
        : 16;
  const topReserve = mode === 'fit' ? 84 : 74;
  // Bottom reserve keeps bottom-row hexes & YOU badges cleanly above the bottom zoom bar.
  const bottomReserve =
    mode === 'fit' ? 82 : Math.min(148, Math.max(82, rectH * 0.18));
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
}

export function computeFitZoom(
  rectW: number,
  rectH: number,
  gridSize: number,
  leftCollapsed: boolean,
  rightCollapsed: boolean,
): number {
  const bounds = getBoardBounds(gridSize);
  const { leftReserve, rightReserve, topReserve, bottomReserve } = getViewportLayout(
    rectW,
    rectH,
    'fit',
    leftCollapsed,
    rightCollapsed,
  );
  const availW = Math.max(300, rectW - leftReserve - rightReserve - 16);
  const availH = Math.max(260, rectH - topReserve - bottomReserve);
  return Math.min(1.06, Math.max(MIN_ZOOM, Math.min(availW / bounds.width, availH / bounds.height)));
}

/**
 * Shared minimap projection used by both rendering and click/drag panning so
 * coordinates stay aligned across 16×16, 24×24, and 32×32 shards without drift.
 */
export function computeMinimapTransform(
  mmW: number,
  mmH: number,
  gridSize: number,
): MinimapTransform {
  const bounds = getBoardBounds(gridSize);
  const pad = gridSize >= 24 ? 5 : 6;
  const innerW = Math.max(1, mmW - pad * 2);
  const innerH = Math.max(1, mmH - pad * 2);
  const scale = Math.min(innerW / bounds.width, innerH / bounds.height);
  const offX = (mmW - bounds.width * scale) / 2;
  const offY = (mmH - bounds.height * scale) / 2;
  return { bounds, scale, offX, offY };
}

export function clampPan(
  x: number,
  y: number,
  zoom: number,
  rectW: number,
  rectH: number,
  gridSize: number,
  leftCollapsed: boolean,
  rightCollapsed: boolean,
): { x: number; y: number } {
  const bounds = getBoardBounds(gridSize);
  const { centerScreenX, centerScreenY } = getViewportLayout(
    rectW,
    rectH,
    'focus',
    leftCollapsed,
    rightCollapsed,
  );
  const slack = 64;
  const minX = centerScreenX - bounds.maxX * zoom - slack;
  const maxX = centerScreenX - bounds.minX * zoom + slack;
  const minY = centerScreenY - bounds.maxY * zoom - slack;
  const maxY = centerScreenY - bounds.minY * zoom + slack;
  return {
    x: Math.max(minX, Math.min(maxX, x)),
    y: Math.max(minY, Math.min(maxY, y)),
  };
}
