import React, { useEffect, useState } from 'react';
import { UNIT_SPECS, type UnitKey } from '@hex-and-dagger/game-core';
import { Coins, Eye, Footprints, MapPin, Radio, ShieldAlert, Sparkles, Trophy, X } from 'lucide-react';
import type { BattleReportPayload } from '../lib/api';
import {
  BADGE_WARBAND,
  FX_SWORDS,
  LOOT_CHEST_SPRITE,
  TRAP_ICONS,
  UNIT_PORTRAITS,
} from '../lib/sprites';

export type BattleReportData = BattleReportPayload & {
  marchLogisticsPct?: number;
  attackerAddress?: string;
  defenderAddress?: string;
};

interface BattleReportCardProps {
  report: BattleReportData;
  myAddress?: string | null;
  myCallsign?: string | null;
  onClose: () => void;
  onFocusTile: (q: number, r: number) => void;
  leftCollapsed?: boolean;
  rightCollapsed?: boolean;
}

const UNIT_KEYS: UnitKey[] = ['vanguard', 'ranger', 'arcanist', 'raider'];

function resolveTrapIcon(trapTriggered?: string | null): string | null {
  if (!trapTriggered) return null;
  const lower = trapTriggered.toLowerCase();
  if (lower.includes('spike') || lower.includes('spiky') || lower.includes('pit')) {
    return TRAP_ICONS[1] ?? null;
  }
  if (lower.includes('snare') || lower.includes('fizzle') || lower.includes('arcane')) {
    return TRAP_ICONS[2] ?? null;
  }
  if (lower.includes('decoy') || lower.includes('banner')) {
    return TRAP_ICONS[3] ?? null;
  }
  return TRAP_ICONS[1] ?? null;
}

export const BattleReportCard: React.FC<BattleReportCardProps> = ({
  report,
  myAddress = null,
  myCallsign = null,
  onClose,
  onFocusTile,
  leftCollapsed = false,
  rightCollapsed = false,
}) => {
  const totalPower = Math.max(1, report.attackerPower + report.defenderPower);
  const atkPct = Math.max(10, Math.min(90, Math.round((report.attackerPower / totalPower) * 100)));
  const [displayAtkPct, setDisplayAtkPct] = useState(50);

  useEffect(() => {
    setDisplayAtkPct(50);
    const raf = window.requestAnimationFrame(() => {
      setDisplayAtkPct(atkPct);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [report.attackerName, report.defenderName, report.targetQ, report.targetR, report.drandRound, atkPct]);

  const trapIcon = resolveTrapIcon(report.trapTriggered);
  const critMult =
    typeof report.critMultiplierBps === 'number'
      ? (report.critMultiplierBps / 10000).toFixed(2)
      : null;
  const isHighCrit = (report.critMultiplierBps ?? 10000) >= 10500;

  const isMeAttacker = Boolean(
    (myAddress && report.attackerAddress === myAddress) ||
      (myCallsign && report.attackerName === myCallsign),
  );
  const isMeDefender = Boolean(
    (myAddress && report.defenderAddress === myAddress) ||
      (myCallsign && report.defenderName === myCallsign),
  );
  const isParticipant = isMeAttacker || isMeDefender;
  const viewerWon = isMeAttacker ? report.attackerWins : isMeDefender ? !report.attackerWins : null;

  const outcomeTitle = report.riftClaimed
    ? isParticipant && viewerWon === false
      ? 'DEFEAT!'
      : 'RIFT CLAIMED!'
    : isParticipant
      ? viewerWon
        ? 'VICTORY!'
        : 'DEFEAT!'
      : report.attackerWins
        ? 'ATTACKER VICTORY!'
        : 'DEFENDER HELD!';

  const accentColor = isParticipant
    ? viewerWon
      ? '#fde047'
      : '#fb7185'
    : report.attackerWins
      ? '#fde047'
      : '#5eead4';

  const hasLongMarch = Boolean(
    typeof report.marchLogisticsPct === 'number' && report.marchLogisticsPct < 100,
  );
  const hasModifiers = Boolean(
    report.warbandRally ||
      report.trapTriggered ||
      report.scoutedIntelAdvantage ||
      hasLongMarch ||
      critMult ||
      report.defenderRouted,
  );
  const hasRewards = Boolean(
    report.deedTransferred ||
      (report.rewardGold ?? 0) > 0 ||
      (report.essenceSiphoned ?? 0) > 0 ||
      (report.rewardEssence ?? 0) > 0,
  );

  return (
    <div
      className={`battle-report-dock ${leftCollapsed ? 'left-collapsed' : ''} ${rightCollapsed ? 'right-collapsed' : ''}`}
      role="dialog"
      aria-label="Battle Report"
    >
      <div
        className="game-panel battle-report-card"
        style={{
          borderColor: accentColor,
          boxShadow: `0 6px 0 var(--ink-border), 0 0 24px ${
            isParticipant && !viewerWon
              ? 'rgba(251, 113, 133, 0.28)'
              : report.attackerWins
                ? 'rgba(253, 224, 71, 0.28)'
                : 'rgba(45, 212, 191, 0.28)'
          }`,
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            paddingBottom: 7,
            borderBottom: '1.5px solid rgba(255,255,255,0.1)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <img
              src={report.riftClaimed ? LOOT_CHEST_SPRITE : FX_SWORDS}
              alt="Battle"
              className="pixel-art float-bob"
              style={{ width: 28, height: 28, flexShrink: 0, filter: 'drop-shadow(0 2px 0 #0e0a20)' }}
            />
            <div style={{ minWidth: 0 }}>
              <div
                className="font-display"
                style={{ fontSize: 14.5, fontWeight: 700, color: accentColor, lineHeight: 1.1 }}
              >
                {outcomeTitle}
              </div>
              <div style={{ fontSize: 11.5, color: '#cbd5e1', display: 'flex', alignItems: 'center', gap: 5, marginTop: 1 }}>
                {report.isRift && report.riftName ? (
                  <span style={{ color: '#f9a8d4', fontWeight: 700 }}>{report.riftName}</span>
                ) : (
                  <span>{isParticipant ? (isMeAttacker ? 'Your Attack' : 'Your Defense') : 'Tactical Clash'}</span>
                )}
                <button
                  className="badge"
                  onClick={() => onFocusTile(report.targetQ, report.targetR)}
                  style={{
                    background: '#171230',
                    color: '#7dd3fc',
                    cursor: 'pointer',
                    fontSize: 11.5,
                    padding: '1px 6px',
                  }}
                  title="Jump camera to battle hex"
                >
                  <MapPin size={9} /> ({report.targetQ},{report.targetR})
                </button>
              </div>
            </div>
          </div>

          <button
            className="btn-chunky btn-slate btn-sm"
            style={{ padding: '4px 6px' }}
            onClick={onClose}
            aria-label="Dismiss battle report"
          >
            <X size={13} />
          </button>
        </div>

        {/* Attacker vs Defender Squad Columns */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr auto 1fr',
            gap: 8,
            alignItems: 'center',
            marginTop: 8,
          }}
        >
          {/* Attacker */}
          <div className="battle-side-box" style={{ borderColor: report.attackerWins ? '#fde04788' : 'rgba(255,255,255,0.08)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
              <span
                className="font-display"
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: '#fdba74',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {report.attackerName}
              </span>
              <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: '#fef08a' }}>
                {report.attackerPower}
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 5 }}>
              {UNIT_KEYS.filter((k) => report.attackerSquad[k] > 0).map((k) => (
                <span key={k} className="battle-unit-pill" title={UNIT_SPECS[k].name}>
                  <img src={UNIT_PORTRAITS[k]} alt={UNIT_SPECS[k].name} className="monster-avatar-sm" style={{ width: 17, height: 17 }} />
                  <b style={{ color: UNIT_SPECS[k].color }}>{report.attackerSquad[k]}</b>
                </span>
              ))}
              {UNIT_KEYS.every((k) => report.attackerSquad[k] === 0) && (
                <span style={{ fontSize: 11.5, color: '#94a3b8' }}>No units</span>
              )}
            </div>
          </div>

          <span className="font-display" style={{ fontSize: 12, fontWeight: 700, color: '#c4b5fd' }}>
            VS
          </span>

          {/* Defender */}
          <div className="battle-side-box" style={{ borderColor: !report.attackerWins ? '#5eead488' : 'rgba(255,255,255,0.08)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
              <span
                className="font-display"
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: '#7dd3fc',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {report.defenderName}
              </span>
              <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: '#5eead4' }}>
                {report.defenderPower}
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 5 }}>
              {UNIT_KEYS.filter((k) => report.defenderSquad[k] > 0).map((k) => (
                <span key={k} className="battle-unit-pill" title={UNIT_SPECS[k].name}>
                  <img src={UNIT_PORTRAITS[k]} alt={UNIT_SPECS[k].name} className="monster-avatar-sm" style={{ width: 17, height: 17 }} />
                  <b style={{ color: UNIT_SPECS[k].color }}>{report.defenderSquad[k]}</b>
                </span>
              ))}
              {UNIT_KEYS.every((k) => report.defenderSquad[k] === 0) && (
                <span style={{ fontSize: 11.5, color: '#94a3b8' }}>Undefended</span>
              )}
            </div>
          </div>
        </div>

        {/* Power Clash Bar */}
        <div style={{ marginTop: 8 }}>
          <div className="battle-power-track">
            <div
              className="battle-power-atk"
              style={{ width: `${displayAtkPct}%` }}
            />
            <div
              className="battle-power-def"
              style={{ width: `${100 - displayAtkPct}%` }}
            />
          </div>
        </div>

        {/* Compact Modifiers Strip: Why the Battle Went This Way */}
        {hasModifiers && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 5,
              marginTop: 8,
              padding: '5px 7px',
              borderRadius: 8,
              background: 'rgba(12, 9, 28, 0.58)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
            }}
          >
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
                color: '#94a3b8',
                marginRight: 2,
              }}
            >
              Modifiers
            </span>

            {report.warbandRally && (
              <span
                className="badge"
                style={{
                  background: 'rgba(6, 182, 212, 0.24)',
                  color: '#a5f3fc',
                  borderColor: '#22d3ee',
                  fontSize: 11.5,
                }}
              >
                <img src={BADGE_WARBAND} alt="Warband Rally" className="pixel-art" style={{ width: 13, height: 13 }} />
                Warband Rally +20%
              </span>
            )}

            {report.scoutedIntelAdvantage && (
              <span
                className="badge"
                style={{
                  background: 'rgba(13, 148, 136, 0.25)',
                  color: '#5eead4',
                  borderColor: '#2dd4bf',
                  fontSize: 11.5,
                }}
              >
                <Eye size={10} /> Scout Intel +10%
              </span>
            )}

            {hasLongMarch && (
              <span
                className="badge"
                style={{
                  background: 'rgba(217, 119, 6, 0.24)',
                  color: '#fde68a',
                  borderColor: '#f59e0b',
                  fontSize: 11.5,
                }}
              >
                <Footprints size={10} /> Long March -{100 - report.marchLogisticsPct!}%
              </span>
            )}

            {report.trapTriggered && (
              <span
                className="badge"
                style={{
                  background: 'rgba(236, 72, 153, 0.25)',
                  color: '#fbcfe8',
                  borderColor: '#f472b6',
                  fontSize: 11.5,
                }}
              >
                {trapIcon && (
                  <img src={trapIcon} alt="Trap" className="pixel-art" style={{ width: 13, height: 13 }} />
                )}
                {report.trapTriggered}
              </span>
            )}

            {critMult && (
              <span
                className="badge"
                style={{
                  background: isHighCrit ? 'rgba(250, 204, 21, 0.22)' : 'rgba(56, 189, 248, 0.16)',
                  color: isHighCrit ? '#fde047' : '#7dd3fc',
                  borderColor: isHighCrit ? '#fbbf24' : '#38bdf8',
                  fontSize: 11.5,
                }}
              >
                <Radio size={10} /> Crit {critMult}× {report.drandRound ? `· #${report.drandRound}` : ''}
              </span>
            )}

            {report.defenderRouted && (
              <span
                className="badge"
                style={{
                  background: 'rgba(251, 113, 133, 0.2)',
                  color: '#fecdd3',
                  borderColor: '#fb7185',
                  fontSize: 11.5,
                }}
              >
                <ShieldAlert size={10} /> Defender Routed
              </span>
            )}
          </div>
        )}

        {/* Spoils & Loot Badges */}
        {hasRewards && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginTop: 6 }}>
            {report.deedTransferred && (
              <span className="badge" style={{ background: '#0f766e', color: '#99f6e4', fontSize: 11.5 }}>
                <Trophy size={10} /> Deed Captured!
              </span>
            )}

            {(report.rewardGold ?? 0) > 0 && (
              <span className="badge" style={{ background: '#78350f', color: '#fde047', fontSize: 11.5 }}>
                <Coins size={10} /> +{Math.round(report.rewardGold!)}g
              </span>
            )}

            {(report.essenceSiphoned ?? 0) > 0 && (
              <span
                className="badge"
                style={{
                  background: 'rgba(192, 38, 211, 0.26)',
                  color: '#f5d0fe',
                  borderColor: '#e879f9',
                  fontSize: 11.5,
                }}
              >
                <Sparkles size={10} /> +{Math.round(report.essenceSiphoned!)}E Siphoned
              </span>
            )}

            {(report.rewardEssence ?? 0) > 0 && (
              <span className="badge" style={{ background: '#701a75', color: '#f5d0fe', fontSize: 11.5 }}>
                <Sparkles size={10} /> +{Math.round(report.rewardEssence!)}E
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
