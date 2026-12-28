import React from 'react';
import { getPaceRules, pickNewcomerShard, type RealmSnapshot, type RealmSummary, type SeasonPace } from '@hex-and-dagger/game-core';
import { Castle, Loader2, Wallet } from 'lucide-react';
import { getKeepSprite } from '../lib/sprites';

const PACES: Array<{ pace: SeasonPace; name: string; note: string }> = [
  { pace: 'blitz', name: 'Quick match', note: 'About 10 minutes' },
  { pace: 'campaign', name: 'Long season', note: 'Two weeks' },
];

interface OnboardingOverlayProps {
  snapshot: RealmSnapshot;
  realms: RealmSummary[];
  onSwitchRealm: (realmId: number) => void;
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
  realms,
  onSwitchRealm,
  busy,
  proving = false,
  leftCollapsed,
  rightCollapsed,
  onDropKeep,
  signInAs = null,
  onSignIn,
}) => {
  const working = busy || proving;
  const pace = snapshot.pace ?? 'blitz';
  const shardFor = (p: SeasonPace) => pickNewcomerShard(realms, p);
  const canChoose = !signInAs && PACES.every((p) => shardFor(p.pace));
  const shieldMs = getPaceRules(pace).spawnShieldMs;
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
                : `Tap a “Settle?” hex, or let us pick. You’re safe for the first ${
                    shieldMs >= 86_400_000 ? 'day' : `${Math.round(shieldMs / 1000)} seconds`
                  }.`}
            </p>
          </div>
        </div>
        {canChoose && (
          <fieldset className="pace-choice" disabled={working}>
            <legend className="sr-only">How long do you want to play?</legend>
            {PACES.map((p) => (
              <label key={p.pace} className="pace-option">
                <input
                  type="radio"
                  name="pace"
                  className="sr-only"
                  checked={pace === p.pace}
                  onChange={() => onSwitchRealm(shardFor(p.pace)!.realmId)}
                />
                <span className="font-display">{p.name}</span>
                <small>{p.note}</small>
              </label>
            ))}
          </fieldset>
        )}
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
