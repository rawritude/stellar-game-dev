import React from 'react';
import { Castle, Compass, Loader2 } from 'lucide-react';
import { getKeepSprite } from '../lib/sprites';

interface OnboardingOverlayProps {
  busy: boolean;
  proving?: boolean;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  suggestedCoord?: { q: number; r: number } | null;
  onDropKeep: () => void;
}

export const OnboardingOverlay: React.FC<OnboardingOverlayProps> = ({
  busy,
  proving = false,
  leftCollapsed,
  rightCollapsed,
  suggestedCoord = null,
  onDropKeep,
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
      </div>
    </div>
  );
};
