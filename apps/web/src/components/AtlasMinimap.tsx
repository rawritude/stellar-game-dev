import React from 'react';
import { ChevronUp, Download, Minus, Upload } from 'lucide-react';
import { BIOME_META, type ExposedHex, type RealmSnapshot, type TacticalBeacon } from '@hex-and-dagger/game-core';
import { getTileVisibility, type FogAwareTileLike } from '../lib/fogRenderer';
import { HEX_SIZE, SQRT3, axialToPixel, computeMinimapTransform } from '../lib/hexCamera';
import { getMarchWitness } from '../lib/zkClient';
import type { ScaledTileState } from '../lib/api';

type MinimapTile = ScaledTileState & FogAwareTileLike;

export interface RenderAtlasMinimapParams {
  mmCanvas: HTMLCanvasElement;
  snap: RealmSnapshot;
  tileByCoord: Map<string, MinimapTile>;
  myAddr: string | null;
  myWarbandId: string | null;
  myHomeKeep: MinimapTile | null;
  fogMode: boolean;
  t: number;
  cam: { x: number; y: number; zoom: number };
  viewportWidth: number;
  viewportHeight: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
}

/**
 * Renders the crisp fog-aware interactive minimap directly inside the main 60fps
 * requestAnimationFrame loop with zero React re-renders.
 */
export function renderAtlasMinimap({
  mmCanvas,
  snap,
  tileByCoord,
  myAddr,
  myWarbandId,
  myHomeKeep,
  fogMode,
  t,
  cam,
  viewportWidth,
  viewportHeight,
  leftCollapsed,
  rightCollapsed,
}: RenderAtlasMinimapParams): void {
  const mmRect = mmCanvas.getBoundingClientRect();
  const mmW = mmCanvas.clientWidth || Math.max(100, Math.round(mmRect.width));
  const mmH = mmCanvas.clientHeight || Math.max(100, Math.round(mmRect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (mmCanvas.width !== Math.round(mmW * dpr) || mmCanvas.height !== Math.round(mmH * dpr)) {
    mmCanvas.width = Math.round(mmW * dpr);
    mmCanvas.height = Math.round(mmH * dpr);
  }
  const mctx = mmCanvas.getContext('2d');
  if (!mctx) return;

  mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Deep twilight sea backdrop
  mctx.fillStyle = '#090b1d';
  mctx.fillRect(0, 0, mmW, mmH);

  const { bounds, scale, offX, offY } = computeMinimapTransform(mmW, mmH, snap.gridSize);

  const toMm = (wx: number, wy: number) => ({
    x: (wx - bounds.minX) * scale + offX,
    y: (wy - bounds.minY) * scale + offY,
  });

  const isDenseGrid = snap.gridSize >= 24;
  const dotSize = Math.max(2.2, Math.min(8.5, HEX_SIZE * 1.45 * scale));
  const ownerSize = dotSize * (isDenseGrid ? 1.06 : 1.12);
  const biomeSize = dotSize * (isDenseGrid ? 0.94 : 0.96);
  const mineStrokeW = Math.max(0.7, Math.min(1, dotSize * 0.22));

  mctx.save();
  mctx.beginPath();
  mctx.rect(0, 0, mmW, mmH);
  mctx.clip();

  // Every hex dot colored by fog visibility + biome/owner faction color!
  for (const tile of snap.tiles as MinimapTile[]) {
    const vis = fogMode ? getTileVisibility(tile) : 'visible';
    const wp = axialToPixel(tile.q, tile.r);
    const mp = toMm(wp.x, wp.y);

    if (fogMode && vis === 'unexplored') {
      mctx.fillStyle = '#0b081a';
      mctx.fillRect(mp.x - dotSize * 0.5, mp.y - dotSize * 0.5, dotSize, dotSize);
      continue;
    }

    const biomeFill = BIOME_META[tile.biome].fill;
    const owner = tile.owner ? snap.lords[tile.owner] : null;
    const isMine = Boolean(myAddr && tile.owner === myAddr);

    if (owner) {
      // Crisp faction-claimed pixel block
      mctx.fillStyle = owner.color;
      mctx.fillRect(mp.x - ownerSize * 0.5, mp.y - ownerSize * 0.5, ownerSize, ownerSize);
      if (fogMode && vis === 'explored') {
        mctx.fillStyle = 'rgba(11, 9, 28, 0.45)';
        mctx.fillRect(mp.x - ownerSize * 0.5, mp.y - ownerSize * 0.5, ownerSize, ownerSize);
      }
      if (isMine) {
        mctx.strokeStyle = '#ffffff';
        mctx.lineWidth = mineStrokeW;
        mctx.strokeRect(
          mp.x - ownerSize * 0.5 + mineStrokeW * 0.5,
          mp.y - ownerSize * 0.5 + mineStrokeW * 0.5,
          Math.max(1, ownerSize - mineStrokeW),
          Math.max(1, ownerSize - mineStrokeW),
        );
      }
    } else {
      mctx.fillStyle = biomeFill;
      mctx.fillRect(mp.x - biomeSize * 0.5, mp.y - biomeSize * 0.5, biomeSize, biomeSize);
      if (fogMode && vis === 'explored') {
        mctx.fillStyle = 'rgba(11, 9, 28, 0.54)';
        mctx.fillRect(mp.x - biomeSize * 0.5, mp.y - biomeSize * 0.5, biomeSize, biomeSize);
      }
    }
  }

  // Subtle dashed violet center ring marking the high-reward Abyssal Core radius
  const centerCoord = Math.floor(snap.gridSize / 2);
  const midThresh = Math.max(2, Math.round(snap.gridSize * 0.18));
  const coreCenterW = axialToPixel(centerCoord, centerCoord);
  const coreCenterM = toMm(coreCenterW.x, coreCenterW.y);
  const coreRadPx = Math.max(6, (midThresh - 0.5) * HEX_SIZE * SQRT3 * scale);
  mctx.save();
  mctx.beginPath();
  mctx.arc(coreCenterM.x, coreCenterM.y, coreRadPx, 0, Math.PI * 2);
  mctx.fillStyle = 'rgba(192, 132, 252, 0.08)';
  mctx.fill();
  mctx.setLineDash([2.5, 2.5]);
  mctx.strokeStyle = 'rgba(192, 132, 252, 0.62)';
  mctx.lineWidth = 1.2;
  mctx.stroke();
  mctx.restore();

  // Pulsing Home dot on the player's primary Keep!
  if (myHomeKeep) {
    const hwp = axialToPixel(myHomeKeep.q, myHomeKeep.r);
    const hmp = toMm(hwp.x, hwp.y);
    const hPulse = 0.5 + 0.5 * Math.sin(t * 5.2);
    const hCore = Math.max(2.1, Math.min(2.9, dotSize * 0.58));
    mctx.save();
    mctx.beginPath();
    mctx.arc(hmp.x, hmp.y, hCore + 1.2 + hPulse * (isDenseGrid ? 2.2 : 3), 0, Math.PI * 2);
    mctx.strokeStyle = `rgba(253, 224, 71, ${0.45 + hPulse * 0.5})`;
    mctx.lineWidth = isDenseGrid ? 1.2 : 1.4;
    mctx.stroke();
    mctx.beginPath();
    mctx.arc(hmp.x, hmp.y, hCore, 0, Math.PI * 2);
    mctx.fillStyle = '#fde047';
    mctx.fill();
    mctx.restore();
  }

  // Pulsing magenta-gold dots for discovered active Rift Dungeons
  for (const rf of snap.rifts) {
    if (rf.status === 'collapsed') continue;
    if (fogMode) {
      const rfTile = tileByCoord.get(`${rf.q},${rf.r}`);
      if (rfTile && getTileVisibility(rfTile) === 'unexplored') continue;
    }
    const wp = axialToPixel(rf.q, rf.r);
    const mp = toMm(wp.x, wp.y);
    const rPulse = 0.6 + 0.4 * Math.sin(t * 6.5 + rf.q + rf.r);
    const rBase = Math.max(1.9, Math.min(2.7, dotSize * 0.5));
    const rad = rBase + rPulse * (isDenseGrid ? 1.5 : 2.1);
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
    mctx.lineWidth = isDenseGrid ? 1 : 1.2;
    mctx.strokeStyle = '#fef08a';
    mctx.stroke();
    mctx.restore();
  }

  const nowMm = Date.now();

  // Pulsing dots for visible Warband Tactical Beacons (rally=amber, rift=fuchsia, danger=rose)
  const mmBeacons: TacticalBeacon[] = snap.beacons ?? [];
  for (const beacon of mmBeacons) {
    if (beacon.expiresAt <= nowMm) continue;
    if (fogMode) {
      const bTile = tileByCoord.get(`${beacon.q},${beacon.r}`);
      if (bTile && getTileVisibility(bTile) === 'unexplored') continue;
    }
    const bwp = axialToPixel(beacon.q, beacon.r);
    const bmp = toMm(bwp.x, bwp.y);
    const bColor =
      beacon.kind === 'rally'
        ? '#fbbf24'
        : beacon.kind === 'rift'
          ? '#e879f9'
          : '#fb7185';
    const bPhase = (t * 2.2 + beacon.q * 0.37 + beacon.r * 0.53) % 1;
    mctx.save();
    mctx.beginPath();
    mctx.arc(bmp.x, bmp.y, 2.2 + bPhase * (isDenseGrid ? 4.5 : 5.5), 0, Math.PI * 2);
    mctx.strokeStyle = bColor;
    mctx.globalAlpha = (1 - bPhase) * 0.85;
    mctx.lineWidth = 1.2;
    mctx.stroke();
    mctx.globalAlpha = 1;
    mctx.beginPath();
    mctx.arc(bmp.x, bmp.y, isDenseGrid ? 2.1 : 2.5, 0, Math.PI * 2);
    mctx.fillStyle = bColor;
    mctx.fill();
    mctx.lineWidth = 0.8;
    mctx.strokeStyle = '#0f0a22';
    mctx.stroke();
    mctx.restore();
  }

  // Pulsing crimson-amber diamonds for globally Exposed Locations
  const mmExposed: ExposedHex[] = snap.exposedHexes ?? [];
  for (const exp of mmExposed) {
    if (exp.expiresAt <= nowMm) continue;
    const ewp = axialToPixel(exp.q, exp.r);
    const emp = toMm(ewp.x, ewp.y);
    const ePhase = (t * 2.6 + exp.q * 0.29 + exp.r * 0.41) % 1;
    const dHalf = isDenseGrid ? 2.6 : 3.2;
    mctx.save();
    mctx.beginPath();
    mctx.arc(emp.x, emp.y, 2.8 + ePhase * (isDenseGrid ? 5.6 : 6.8), 0, Math.PI * 2);
    mctx.strokeStyle = ePhase < 0.5 ? '#fb7185' : '#f59e0b';
    mctx.globalAlpha = (1 - ePhase) * 0.92;
    mctx.lineWidth = 1.4;
    mctx.stroke();
    mctx.globalAlpha = 1;
    mctx.translate(emp.x, emp.y);
    mctx.rotate(Math.PI / 4);
    mctx.fillStyle = '#e11d48';
    mctx.fillRect(-dHalf, -dHalf, dHalf * 2, dHalf * 2);
    mctx.lineWidth = 1;
    mctx.strokeStyle = '#fde68a';
    mctx.strokeRect(-dHalf, -dHalf, dHalf * 2, dHalf * 2);
    mctx.restore();
  }

  // Animated dashed lines + moving squad dot for visible active marches on minimap
  mctx.save();
  mctx.setLineDash([2.5, 2]);
  mctx.lineDashOffset = -t * 10;
  for (const march of snap.marches) {
    if (march.status === 'resolved' || march.status === 'expired') continue;
    const lordMm = snap.lords[march.attacker];
    const isMineMm = Boolean(myAddr && march.attacker === myAddr);
    const isAllyMm = Boolean(
      !isMineMm && myWarbandId !== null && lordMm?.warbandId === myWarbandId,
    );
    if (fogMode && !isMineMm && !isAllyMm) {
      const originTile = tileByCoord.get(`${march.fromQ},${march.fromR}`);
      if (originTile && getTileVisibility(originTile) === 'unexplored') continue;
    }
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
      const isKnownMm = Boolean(isMineMm || isAllyMm || march.revealedSquad);
      const mColor = isKnownMm ? '#ffffff' : '#c084fc';
      const totMm = Math.max(1500, march.etaAt - march.launchedAt);
      const progMm = Math.max(0, Math.min(1, (nowMm - march.launchedAt) / totMm));
      mctx.strokeStyle = mColor;
      mctx.lineWidth = 1.5;
      mctx.beginPath();
      mctx.moveTo(fromM.x, fromM.y);
      mctx.lineTo(toM.x, toM.y);
      mctx.stroke();

      mctx.fillStyle = isKnownMm ? lordMm?.color || '#fde047' : '#c084fc';
      mctx.beginPath();
      mctx.arc(
        fromM.x + (toM.x - fromM.x) * progMm,
        fromM.y + (toM.y - fromM.y) * progMm,
        isDenseGrid ? 1.8 : 2.2,
        0,
        Math.PI * 2,
      );
      mctx.fill();
    } else {
      // Hidden rival march origin ping (stealth violet!)
      const ping = 0.6 + 0.4 * Math.sin(t * 7 + march.fromQ);
      mctx.fillStyle = `rgba(192, 132, 252, ${ping})`;
      mctx.beginPath();
      mctx.arc(fromM.x, fromM.y, isDenseGrid ? 2.0 : 2.5, 0, Math.PI * 2);
      mctx.fill();
    }
  }
  mctx.restore();
  mctx.restore(); // end minimap content clip

  // Bright camera viewport rectangle showing visible map window
  const leftInset = leftCollapsed
    ? viewportWidth >= 900
      ? 64
      : 0
    : viewportWidth >= 1180
      ? 352
      : viewportWidth >= 900
        ? 312
        : 0;
  const rightInset = rightCollapsed
    ? 0
    : viewportWidth >= 1180
      ? 387
      : viewportWidth >= 900
        ? 342
        : 0;
  const visLeftW = (leftInset - cam.x) / cam.zoom;
  const visRightW = (viewportWidth - rightInset - cam.x) / cam.zoom;
  const visTopW = (68 - cam.y) / cam.zoom;
  const visBotW = (viewportHeight - 64 - cam.y) / cam.zoom;

  const pTL = toMm(visLeftW, visTopW);
  const pBR = toMm(visRightW, visBotW);
  const vx0 = Math.max(1, Math.min(mmW - 5, pTL.x));
  const vy0 = Math.max(1, Math.min(mmH - 5, pTL.y));
  const vx1 = Math.max(vx0 + 4, Math.min(mmW - 1, pBR.x));
  const vy1 = Math.max(vy0 + 4, Math.min(mmH - 1, pBR.y));

  mctx.save();
  mctx.strokeStyle = '#fef08a';
  mctx.lineWidth = 1.6;
  mctx.strokeRect(vx0, vy0, vx1 - vx0, vy1 - vy0);
  mctx.fillStyle = 'rgba(254, 240, 138, 0.09)';
  mctx.fillRect(vx0, vy0, vx1 - vx0, vy1 - vy0);
  mctx.restore();
}

export interface AtlasMinimapProps {
  gridSize: number;
  activeRiftCount: number;
  hiddenRiftCount?: number;
  fogMode?: boolean;
  exploredCount?: number;
  hasStronghold?: boolean;
  onExportMapChart?: () => Promise<void> | void;
  onImportMapChart?: (rawJson: string) => Promise<boolean | void> | void;
  collapsed: boolean;
  rightCollapsed: boolean;
  canvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  onToggleCollapse: (nextCollapsed: boolean) => void;
  onPanToClientPoint: (clientX: number, clientY: number, smooth: boolean) => void;
}

export const AtlasMinimap: React.FC<AtlasMinimapProps> = ({
  gridSize,
  activeRiftCount,
  hiddenRiftCount = 0,
  fogMode = false,
  exploredCount,
  hasStronghold = false,
  onExportMapChart,
  onImportMapChart,
  collapsed,
  rightCollapsed,
  canvasRef,
  onToggleCollapse,
  onPanToClientPoint,
}) => {
  const dragRef = React.useRef(false);
  const [importOpen, setImportOpen] = React.useState(false);
  const [importText, setImportText] = React.useState('');
  const [exportBusy, setExportBusy] = React.useState(false);
  const [importBusy, setImportBusy] = React.useState(false);
  const showChartRow = Boolean(
    fogMode && hasStronghold && (onExportMapChart || onImportMapChart),
  );
  const showHiddenPill = hiddenRiftCount > 0;
  const exploredPct =
    fogMode && typeof exploredCount === 'number'
      ? Math.max(0, Math.min(100, Math.round((exploredCount / Math.max(1, gridSize * gridSize)) * 100)))
      : null;
  const mapLabel =
    exploredPct !== null ? `${gridSize}×${gridSize} · ${exploredPct}%` : `${gridSize}×${gridSize} Map`;
  const headerLabel =
    exploredPct !== null ? `${gridSize}×${gridSize} · ${exploredPct}%` : `${gridSize}×${gridSize} Atlas`;
  const riftLabel =
    activeRiftCount > 0
      ? `${activeRiftCount} ${activeRiftCount === 1 ? 'Rift' : 'Rifts'}`
      : showHiddenPill
        ? `${hiddenRiftCount} Hidden`
        : '0 Rifts';
  const riftColor = activeRiftCount === 0 && showHiddenPill ? '#d8b4fe' : '#f472b6';

  const hiddenBadge = showHiddenPill ? (
    <span
      style={{
        color: '#d8b4fe',
        background: 'rgba(168, 85, 247, 0.22)',
        border: '1px solid rgba(192, 132, 252, 0.45)',
        borderRadius: 999,
        padding: '0 6px',
        fontSize: 11.5,
      }}
    >
      {hiddenRiftCount} Hidden
    </span>
  ) : null;

  const handleExportClick = async () => {
    if (!onExportMapChart || exportBusy) return;
    setExportBusy(true);
    try {
      await onExportMapChart();
    } finally {
      setExportBusy(false);
    }
  };

  const handleImportSubmit = async () => {
    const raw = importText.trim();
    if (!onImportMapChart || !raw || importBusy) return;
    setImportBusy(true);
    try {
      const ok = await onImportMapChart(raw);
      if (ok !== false) {
        setImportText('');
        setImportOpen(false);
      }
    } finally {
      setImportBusy(false);
    }
  };

  if (collapsed) {
    return (
      <button
        type="button"
        className={`minimap-pill ${rightCollapsed ? 'right-collapsed' : ''}`}
        aria-label="Expand Continent Minimap"
        title={`Expand ${gridSize}×${gridSize} interactive minimap${exploredPct !== null ? ` (${exploredPct}% explored)` : ''}${showHiddenPill ? ` (${hiddenRiftCount} Rifts hidden in fog)` : ''}`}
        onClick={() => onToggleCollapse(false)}
      >
        <span>{mapLabel}</span>
        <span style={{ color: 'rgba(184, 176, 216, 0.55)' }}>·</span>
        {activeRiftCount > 0 ? (
          <>
            <span style={{ color: riftColor }}>{riftLabel}</span>
            {hiddenBadge}
          </>
        ) : showHiddenPill ? (
          hiddenBadge
        ) : (
          <span style={{ color: riftColor }}>{riftLabel}</span>
        )}
        <ChevronUp size={13} color="#fde047" />
      </button>
    );
  }

  return (
    <div
      className={`minimap-dock ${rightCollapsed ? 'right-collapsed' : ''}`}
      aria-label="Continent Minimap"
    >
      <div className="minimap-header">
        <span>{headerLabel}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          {activeRiftCount > 0 ? (
            <span style={{ color: riftColor }}>{riftLabel}</span>
          ) : showHiddenPill ? (
            hiddenBadge
          ) : (
            <span style={{ color: riftColor }}>{riftLabel}</span>
          )}
          <button
            type="button"
            className="minimap-collapse-btn"
            aria-label="Collapse Continent Minimap"
            title="Collapse minimap"
            onClick={() => onToggleCollapse(true)}
          >
            <Minus size={11} strokeWidth={3} />
          </button>
        </span>
      </div>
      <canvas
        ref={canvasRef}
        className="minimap-canvas"
        title="Click or drag to pan across the continent"
        onPointerDown={(e) => {
          dragRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          onPanToClientPoint(e.clientX, e.clientY, true);
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          onPanToClientPoint(e.clientX, e.clientY, false);
        }}
        onPointerUp={(e) => {
          dragRef.current = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onPointerCancel={() => {
          dragRef.current = false;
        }}
      />
      {showChartRow && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 3,
            width: '100%',
            paddingTop: 1,
          }}
        >
          <div style={{ display: 'flex', gap: 3, width: '100%', flexWrap: 'wrap' }}>
            {onExportMapChart && (
              <button
                type="button"
                onClick={handleExportClick}
                disabled={exportBusy}
                title="Export signed fog map chart JSON to share with allies or agents"
                style={{
                  flex: '1 1 0',
                  minWidth: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 2.5,
                  padding: '3px 3px',
                  borderRadius: 6,
                  border: '1.5px solid #0e0a20',
                  background: 'rgba(56, 189, 248, 0.16)',
                  color: '#bae6fd',
                  fontFamily: 'var(--font-display)',
                  fontSize: 11.5,
                  fontWeight: 700,
                  lineHeight: 1.1,
                  whiteSpace: 'nowrap',
                  cursor: exportBusy ? 'wait' : 'pointer',
                  opacity: exportBusy ? 0.65 : 1,
                }}
              >
                <Download size={9} strokeWidth={2.5} />
                <span>{exportBusy ? 'Saving...' : 'Export Chart'}</span>
              </button>
            )}
            {onImportMapChart && (
              <button
                type="button"
                onClick={() => setImportOpen((prev) => !prev)}
                title="Import a signed fog map chart JSON (0 Scan Energy)"
                aria-expanded={importOpen}
                style={{
                  flex: '1 1 0',
                  minWidth: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 2.5,
                  padding: '3px 3px',
                  borderRadius: 6,
                  border: importOpen ? '1.5px solid #c084fc' : '1.5px solid #0e0a20',
                  background: importOpen ? 'rgba(168, 85, 247, 0.28)' : 'rgba(168, 85, 247, 0.16)',
                  color: '#e9d5ff',
                  fontFamily: 'var(--font-display)',
                  fontSize: 11.5,
                  fontWeight: 700,
                  lineHeight: 1.1,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                }}
              >
                <Upload size={9} strokeWidth={2.5} />
                <span>Import Chart</span>
              </button>
            )}
          </div>
          {importOpen && onImportMapChart && (
            <div style={{ display: 'flex', gap: 3, width: '100%', alignItems: 'center' }}>
              <input
                type="text"
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleImportSubmit();
                  } else if (e.key === 'Escape') {
                    setImportOpen(false);
                  }
                }}
                placeholder="Paste chart JSON..."
                aria-label="Map chart JSON"
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: '2.5px 5px',
                  borderRadius: 5,
                  border: '1px solid rgba(192, 132, 252, 0.5)',
                  background: 'rgba(9, 11, 29, 0.94)',
                  color: '#f1f5f9',
                  fontSize: 11.5,
                  outline: 'none',
                }}
              />
              <button
                type="button"
                onClick={() => void handleImportSubmit()}
                disabled={importBusy || !importText.trim()}
                style={{
                  padding: '2.5px 6px',
                  borderRadius: 5,
                  border: '1.5px solid #0e0a20',
                  background: importText.trim() ? '#9333ea' : 'rgba(75, 67, 118, 0.6)',
                  color: '#faf5ff',
                  fontFamily: 'var(--font-display)',
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: importBusy || !importText.trim() ? 'not-allowed' : 'pointer',
                  opacity: importBusy || !importText.trim() ? 0.65 : 1,
                  whiteSpace: 'nowrap',
                }}
              >
                {importBusy ? '...' : 'Load'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
