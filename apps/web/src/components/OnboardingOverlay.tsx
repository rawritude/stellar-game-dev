import React from 'react';
import {
  CROWN_DEEDS_ESSENCE_TARGET,
  CROWN_DEEDS_TARGET,
  CROWN_ESSENCE_TARGET,
} from '@hex-and-dagger/game-core';
import { BookOpen, Castle, Compass, Crown, EyeOff, Loader2, ShieldCheck } from 'lucide-react';
import { getKeepSprite } from '../lib/sprites';

interface OnboardingOverlayProps {
  busy: boolean;
  proving?: boolean;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  suggestedCoord?: { q: number; r: number } | null;
  onDropKeep: () => void;
  tutorialEnabled?: boolean;
  onToggleTutorial?: () => void;
  onOpenFieldGuide?: () => void;
}

export const OnboardingOverlay: React.FC<OnboardingOverlayProps> = ({
  busy,
  proving = false,
  leftCollapsed,
  rightCollapsed,
  suggestedCoord = null,
  onDropKeep,
  tutorialEnabled = true,
  onToggleTutorial,
  onOpenFieldGuide,
}) => {
  return (
    <div
      className={`onboarding-dock ${leftCollapsed ? 'left-collapsed' : ''} ${rightCollapsed ? 'right-collapsed' : ''}`}
      role="region"
      aria-label="Enter the Frontier"
    >
      <div className="game-panel onboarding-card">
        <div className="onboarding-card-top">
          <img
            src={getKeepSprite(1)}
            alt="Starter Critter Keep"
            className="pixel-art float-bob onboarding-keep-sprite"
          />
          <div className="onboarding-copy">
            <h2 className="font-display onboarding-title">Enter the Frontier</h2>
            <p className="onboarding-subtitle">
              Drop your Keep to claim your clearing, scout the mist for Rifts, and race to the Crown!
            </p>
          </div>
        </div>

        <div className="onboarding-expect-list" aria-label="What to Expect">
          <div className="onboarding-expect-item">
            <span className="onboarding-expect-icon" style={{ background: 'rgba(45, 212, 191, 0.16)', borderColor: 'rgba(45, 212, 191, 0.45)' }}>
              <ShieldCheck size={14} color="#5eead4" />
            </span>
            <p>
              <b>Safe 90s Start &amp; Mist:</b> Protected in the Outer Rim — scan glowing mist edges to uncover hexes &amp; Rift Seismic Echoes.
            </p>
          </div>
          <div className="onboarding-expect-item">
            <span className="onboarding-expect-icon" style={{ background: 'rgba(192, 132, 252, 0.18)', borderColor: 'rgba(192, 132, 252, 0.48)' }}>
              <EyeOff size={14} color="#d8b4fe" />
            </span>
            <p>
              <b>Cloaked ZK Armies:</b> Your browser proves your hidden defense (~1s) so rivals can&apos;t see your traps or march target.
            </p>
          </div>
          <div className="onboarding-expect-item">
            <span className="onboarding-expect-icon" style={{ background: 'rgba(250, 204, 21, 0.16)', borderColor: 'rgba(250, 204, 21, 0.45)' }}>
              <Crown size={14} color="#fde047" />
            </span>
            <p>
              <b>Race for the Crown:</b> Claim linked hexes &amp; Rift Dungeons ({CROWN_ESSENCE_TARGET}E or {CROWN_DEEDS_TARGET} Deeds + {CROWN_DEEDS_ESSENCE_TARGET}E wins!).
            </p>
          </div>
        </div>

        <button
          type="button"
          className="btn-chunky btn-mint onboarding-cta"
          disabled={busy}
          onClick={onDropKeep}
        >
          {busy || proving ? (
            <Loader2 size={17} className="spin-slow" />
          ) : (
            <Castle size={17} />
          )}
          <span>
            {proving
              ? 'Planting & Cloaking Keep...'
              : suggestedCoord
                ? `Drop Your Critter Keep (${suggestedCoord.q}, ${suggestedCoord.r})`
                : 'Drop Your Critter Keep'}
          </span>
        </button>

        <div className="onboarding-helper">
          <Compass size={12} color="#99f6e4" />
          <span>Or click any lit clearing hex to choose your landing spot</span>
        </div>

        {(onToggleTutorial || onOpenFieldGuide) && (
          <div className="onboarding-footer-row">
            {onToggleTutorial ? (
              <button
                type="button"
                className={`onboarding-toggle-btn ${tutorialEnabled ? 'is-on' : 'is-off'}`}
                onClick={onToggleTutorial}
                aria-pressed={tutorialEnabled}
              >
                <span className="onboarding-toggle-dot" aria-hidden="true" />
                <span>Guided Tutorial: {tutorialEnabled ? 'ON' : 'OFF'}</span>
              </button>
            ) : (
              <span />
            )}
            {onOpenFieldGuide && (
              <button
                type="button"
                className="onboarding-guide-link"
                onClick={onOpenFieldGuide}
              >
                <BookOpen size={12} />
                <span>Full Field Guide</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
