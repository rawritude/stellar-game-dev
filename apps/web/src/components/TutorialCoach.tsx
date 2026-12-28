import React from 'react';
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
  actionLabel: string;
}

export const TUTORIAL_STEPS: TutorialStepSpec[] = [
  {
    id: 'drop_keep',
    index: 1,
    shortTitle: 'Keep',
    title: 'Drop your keep',
    whatToDo: 'Pick a lit clearing. This is your home, and it starts shielded.',
    actionLabel: 'Drop my keep',
  },
  {
    id: 'scan_mist',
    index: 2,
    shortTitle: 'Scan',
    title: 'Scan the mist',
    whatToDo: 'Click a glowing hex at the edge of the fog, or let Auto-Scan do it.',
    actionLabel: 'Auto-Scan',
  },
  {
    id: 'capture_hex',
    index: 3,
    shortTitle: 'March',
    title: 'Capture a hex',
    whatToDo: 'March from your keep onto a neighboring hex to own it.',
    actionLabel: 'Pick a target',
  },
  {
    id: 'recruit_build',
    index: 4,
    shortTitle: 'Build',
    title: 'Recruit and build',
    whatToDo: 'Hire critters, then upgrade your keep or vault for more income.',
    actionLabel: 'Recruit',
  },
  {
    id: 'seal_trap',
    index: 5,
    shortTitle: 'Trap',
    title: 'Hide your defense',
    whatToDo: 'Seal your critters with a trap. Attackers will not know what is waiting.',
    actionLabel: 'Set a trap',
  },
  {
    id: 'hunt_rift',
    index: 6,
    shortTitle: 'Crown',
    title: 'Hunt a Rift',
    whatToDo: 'Rifts pay the most essence, and essence wins the Crown.',
    actionLabel: 'Find a Rift',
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
            Guide · {allComplete ? 'done' : `step ${currentSpec.index} of ${TUTORIAL_STEPS.length}`}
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
                You know the basics. Now go take the Crown.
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
                Step {currentSpec.index} of {TUTORIAL_STEPS.length}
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

            <div className="tutorial-what-to-do">{currentSpec.whatToDo}</div>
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
