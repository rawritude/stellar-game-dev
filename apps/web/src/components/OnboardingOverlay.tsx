import React from 'react';
import { formatDuration, getPaceRules, type RealmSnapshot } from '@hex-and-dagger/game-core';
import { Castle, Loader2, Wallet } from 'lucide-react';
import { getKeepSprite } from '../lib/sprites';

interface OnboardingOverlayProps {
  snapshot: RealmSnapshot;
  busy: boolean;
  proving?: boolean;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  onDropKeep: () => void;
  /** Set when a connected wallet must approve this browser before its realm can be shown. */
  signInAs?: string | null;
  onSignIn: () => void;
}

export const OnboardingOverlay: React.FC<OnboardingOverlayProps> = ({
  snapshot,
  busy,
  proving = false,
  leftCollapsed,
  rightCollapsed,
  onDropKeep,
  signInAs = null,
  onSignIn,
}) => {
  const working = busy || proving;
  return (
    <section
      className={`onboarding-dock ${leftCollapsed ? 'left-collapsed' : ''} ${rightCollapsed ? 'right-collapsed' : ''}`}
      aria-label={signInAs ? 'Sign in' : 'Start playing'}
    >
      <div className="game-panel onboarding-card">
        <div className="onboarding-card-top">
          <img src={getKeepSprite(1)} alt="" className="pixel-art float-bob onboarding-keep-sprite" />
          <div className="onboarding-copy">
            <h2 className="font-display onboarding-title">{signInAs ? `Welcome back, ${signInAs}` : 'Claim your first hex'}</h2>
            <p className="onboarding-subtitle">
              {signInAs
                ? 'Your wallet approves this browser once a day. Sign in to see your realm.'
                : `Tap a hex marked “Settle?”, or let us pick. Nobody can attack you for the first ${formatDuration(
                    getPaceRules(snapshot.pace).spawnShieldMs,
                  )}.`}
            </p>
          </div>
        </div>
        <button
          type="button"
          className={`btn-chunky ${signInAs ? 'btn-gold' : 'btn-mint'} onboarding-cta`}
          disabled={working}
          onClick={signInAs ? onSignIn : onDropKeep}
        >
          {working ? <Loader2 size={17} className="spin-slow" /> : signInAs ? <Wallet size={17} /> : <Castle size={17} />}
          <span>{signInAs ? 'Sign in with your wallet' : proving ? 'Building your keep…' : 'Drop Your Critter Keep'}</span>
        </button>
      </div>
    </section>
  );
};
