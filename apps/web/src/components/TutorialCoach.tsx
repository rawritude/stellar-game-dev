import React from 'react';
import {
  CROWN_DEEDS_ESSENCE_TARGET,
  CROWN_DEEDS_TARGET,
  CROWN_ESSENCE_TARGET,
} from '@hex-and-dagger/game-core';
import {
  ArrowRight,
  BookOpen,
  Castle,
  Check,
  CheckCircle2,
  ChevronUp,
  Compass,
  Crown,
  Hammer,
  Radar,
  ShieldCheck,
  Swords,
  X,
  type LucideIcon,
} from 'lucide-react';

export type TutorialStepId =
  | 'drop_keep'
  | 'scan_mist'
  | 'capture_hex'
  | 'recruit_build'
  | 'seal_trap'
  | 'hunt_rift';

export interface TutorialStepSpec {
  id: TutorialStepId;
  index: number;
  shortTitle: string;
  title: string;
  whatToDo: string;
  whatToExpect: string;
  actionLabel: string;
}

export const TUTORIAL_STEPS: TutorialStepSpec[] = [
  {
    id: 'drop_keep',
    index: 1,
    shortTitle: 'Keep',
    title: 'Drop Your Keep',
    whatToDo:
      'Click any lit Outer Rim clearing hex or press the button below to plant your starting Stronghold.',
    whatToExpect:
      'Your Keep opens with a 90s Spawn Veil against raids, and your browser runs a ~1s local ZK proof to cloak your starting garrison.',
    actionLabel: 'Drop Your Keep',
  },
  {
    id: 'scan_mist',
    index: 2,
    shortTitle: 'Scan',
    title: 'Scan the Mist',
    whatToDo:
      'Click glowing fog-edge hexes or enable Auto-Scan to push outward and uncover fresh terrain and Rifts.',
    whatToExpect:
      'Scans consume regenerating Scan Energy. Watch for Rift Seismic Echoes pulsing through the mist to guide your expansion.',
    actionLabel: 'Toggle Auto-Scan',
  },
  {
    id: 'capture_hex',
    index: 3,
    shortTitle: 'March',
    title: 'Capture a Hex',
    whatToDo:
      'Aim a march from your Keep onto a nearby neutral clearing to claim your second Land Deed.',
    whatToExpect:
      'Preview live flight-arc & ETA before launching. Adjacent hexes form +10% Gold Domain Links, and neutral captures preserve your 90s Spawn Veil.',
    actionLabel: 'Aim March from Keep',
  },
  {
    id: 'recruit_build',
    index: 4,
    shortTitle: 'Build',
    title: 'Recruit & Build',
    whatToDo:
      'Open Recruit & Build on your Keep, hire a monster squad, and upgrade your Keep or Vault when you have the Gold.',
    whatToExpect:
      'Monsters follow RPS counters (check Field Guide for matchups). Upgrading your Keep or Vault to Lv.2 unlocks +5E/m Essence income.',
    actionLabel: 'Open Recruit & Build',
  },
  {
    id: 'seal_trap',
    index: 5,
    shortTitle: 'Trap',
    title: 'Seal a Secret Trap',
    whatToDo:
      'Open Secret Defense on your Keep, pick a hidden trap, and commit Hide + Trap to seal your garrison.',
    whatToExpect:
      'A local ZK proof hides both your trap and army count on-chain—forcing rivals to spend 5g on Scouts or march blindly into an ambush.',
    actionLabel: 'Open Secret Defense',
  },
  {
    id: 'hunt_rift',
    index: 6,
    shortTitle: 'Crown',
    title: 'Hunt Rifts & Crown',
    whatToDo:
      'Chase Rift Seismic Echoes or push Auto-Scan into the Abyssal Core to delve Rifts and rally allies.',
    whatToExpect: `Abyssal Core hexes yield +30%g +2E/m and Rift Delves burst Essence + Relics. First Lord to ${CROWN_ESSENCE_TARGET}E or ${CROWN_DEEDS_TARGET} Deeds + ${CROWN_DEEDS_ESSENCE_TARGET}E claims the Crown!`,
    actionLabel: 'Find Rift / Push Core',
  },
];

export interface TutorialCoachProps {
  activeStep: TutorialStepId;
  completedSteps: TutorialStepId[];
  minimized: boolean;
  leftCollapsed: boolean;
  hasTopBanner?: boolean;
  allComplete: boolean;
  onSelectStep: (step: TutorialStepId) => void;
  onRunStepAction: (step: TutorialStepId) => void;
  onToggleMinimize: () => void;
  onSkip: () => void;
  onFinish: () => void;
  onOpenFieldGuide: () => void;
}

const STEP_META: Record<
  TutorialStepId,
  { Icon: LucideIcon; color: string; bg: string }
> = {
  drop_keep: { Icon: Castle, color: '#5eead4', bg: 'rgba(20, 184, 166, 0.18)' },
  scan_mist: { Icon: Radar, color: '#7dd3fc', bg: 'rgba(56, 189, 248, 0.18)' },
  capture_hex: { Icon: Swords, color: '#fdba74', bg: 'rgba(251, 146, 60, 0.18)' },
  recruit_build: { Icon: Hammer, color: '#fde047', bg: 'rgba(250, 204, 21, 0.18)' },
  seal_trap: { Icon: ShieldCheck, color: '#f9a8d4', bg: 'rgba(244, 114, 182, 0.18)' },
  hunt_rift: { Icon: Crown, color: '#fde047', bg: 'rgba(192, 132, 252, 0.22)' },
};

export const TutorialCoach: React.FC<TutorialCoachProps> = ({
  activeStep,
  completedSteps,
  minimized,
  leftCollapsed,
  hasTopBanner = false,
  allComplete,
  onSelectStep,
  onRunStepAction,
  onToggleMinimize,
  onSkip,
  onFinish,
  onOpenFieldGuide,
}) => {
  const completedSet = new Set(completedSteps);
  const completedCount = TUTORIAL_STEPS.filter((s) => completedSet.has(s.id)).length;
  const currentIndex = Math.max(
    0,
    TUTORIAL_STEPS.findIndex((s) => s.id === activeStep),
  );
  const currentSpec = TUTORIAL_STEPS[currentIndex] ?? TUTORIAL_STEPS[0];
  const isLastStep = currentIndex === TUTORIAL_STEPS.length - 1;
  const { Icon: StepIcon, color: stepColor, bg: stepBg } = STEP_META[currentSpec.id];

  const handleAdvance = () => {
    if (isLastStep) {
      onFinish();
      return;
    }
    const nextSpec = TUTORIAL_STEPS[currentIndex + 1];
    if (nextSpec) onSelectStep(nextSpec.id);
  };

  return (
    <aside
      className={`tutorial-coach-dock ${leftCollapsed ? 'left-collapsed' : ''} ${hasTopBanner ? 'has-top-banner' : ''}`}
      aria-label="Interactive Tutorial Guide"
    >
      {minimized ? (
        <button
          type="button"
          className={`tutorial-pill-minimized ${allComplete ? 'is-done' : ''}`}
          onClick={onToggleMinimize}
          aria-label={`Expand tutorial guide (${completedCount} of ${TUTORIAL_STEPS.length} complete)`}
        >
          {allComplete ? (
            <CheckCircle2 size={14} color="#6ee7b7" />
          ) : (
            <>
              <span className="tutorial-pill-dot" aria-hidden="true" />
              <Compass size={14} color="#5eead4" />
            </>
          )}
          <span className="font-display">
            Guide · {completedCount}/{TUTORIAL_STEPS.length}
          </span>
        </button>
      ) : allComplete ? (
        <div className="game-panel tutorial-coach-card is-celebration" role="region" aria-label="Tutorial Complete">
          <div className="tutorial-coach-header">
            <div className="tutorial-coach-kicker" style={{ color: '#6ee7b7' }}>
              <CheckCircle2 size={14} color="#6ee7b7" />
              <span>All {TUTORIAL_STEPS.length} Steps Complete</span>
            </div>
            <div className="tutorial-coach-header-actions">
              <button
                type="button"
                className="tutorial-icon-btn"
                onClick={onToggleMinimize}
                title="Minimize guide"
                aria-label="Minimize tutorial guide"
              >
                <ChevronUp size={14} />
              </button>
              <button
                type="button"
                className="tutorial-icon-btn"
                onClick={onFinish}
                title="Close tutorial — replay anytime from Field Guide (?)"
                aria-label="Close tutorial"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="tutorial-celebration-body">
            <div className="tutorial-celebration-badge">
              <CheckCircle2 size={22} color="#6ee7b7" />
            </div>
            <div>
              <h3 className="font-display tutorial-celebration-title">Frontier Ready!</h3>
              <p className="tutorial-celebration-copy">
                You mastered mist scans, marches, upgrades, secret ZK traps, and Rift hunting. Go claim the Crown!
              </p>
            </div>
          </div>

          <div className="tutorial-coach-footer">
            <button
              type="button"
              className="btn-chunky btn-slate btn-sm"
              onClick={onOpenFieldGuide}
            >
              <BookOpen size={13} />
              <span>Field Guide</span>
            </button>
            <button
              type="button"
              className="btn-chunky btn-mint btn-sm"
              style={{ flex: 1 }}
              onClick={onFinish}
            >
              <Crown size={13} />
              <span>Start Conquering!</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="game-panel tutorial-coach-card" role="region" aria-label={`How to Play: Step ${currentSpec.index} of ${TUTORIAL_STEPS.length}`}>
          <div className="tutorial-coach-header">
            <div className="tutorial-coach-kicker">
              <Compass size={13} color="#5eead4" />
              <span>
                How to Play · Step {currentSpec.index}/{TUTORIAL_STEPS.length}
              </span>
            </div>
            <div className="tutorial-coach-header-actions">
              <button
                type="button"
                className="tutorial-icon-btn"
                onClick={onToggleMinimize}
                title="Minimize guide"
                aria-label="Minimize tutorial guide"
              >
                <ChevronUp size={14} />
              </button>
              <button
                type="button"
                className="tutorial-icon-btn"
                onClick={onSkip}
                title="Skip tutorial — replay anytime from Field Guide (?)"
                aria-label="Skip tutorial"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="tutorial-step-dots" role="tablist" aria-label="Tutorial steps">
            {TUTORIAL_STEPS.map((step) => {
              const isDone = completedSet.has(step.id);
              const isActive = step.id === currentSpec.id;
              return (
                <button
                  key={step.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-label={`Step ${step.index}: ${step.title}${isDone ? ' (completed)' : ''}`}
                  title={`${step.index}. ${step.title}`}
                  className={`tutorial-step-dot ${isActive ? 'is-active' : ''} ${isDone ? 'is-done' : ''}`}
                  onClick={() => onSelectStep(step.id)}
                >
                  {isDone ? <Check size={11} strokeWidth={3} /> : <span>{step.index}</span>}
                </button>
              );
            })}
          </div>

          <div className="tutorial-step-body">
            <div className="tutorial-step-heading">
              <span
                className="tutorial-step-icon-wrap"
                style={{ background: stepBg, borderColor: `${stepColor}66` }}
              >
                <StepIcon size={15} color={stepColor} />
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="font-display tutorial-step-title">{currentSpec.title}</div>
              </div>
              {completedSet.has(currentSpec.id) && (
                <span className="tutorial-step-done-tag">
                  <Check size={10} strokeWidth={3} />
                  <span>Done</span>
                </span>
              )}
            </div>

            <div className="tutorial-what-to-do">
              <span className="tutorial-label-todo">What to do:</span> {currentSpec.whatToDo}
            </div>

            <div className="tutorial-expect-box">
              <span className="tutorial-label-expect">What to expect:</span> {currentSpec.whatToExpect}
            </div>
          </div>

          <div className="tutorial-coach-footer">
            <button
              type="button"
              className="btn-chunky btn-mint btn-sm tutorial-action-btn"
              onClick={() => onRunStepAction(currentSpec.id)}
            >
              <span>{currentSpec.actionLabel}</span>
            </button>
            <button
              type="button"
              className="btn-chunky btn-slate btn-sm tutorial-next-btn"
              onClick={handleAdvance}
            >
              <span>{isLastStep ? 'Done' : 'Next'}</span>
              {!isLastStep && <ArrowRight size={12} />}
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};
