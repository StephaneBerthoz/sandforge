import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, m } from 'framer-motion';
import { Check, Minus } from 'lucide-react';
import { cn } from '../../theme';
import { pageTransition, SPRING } from '../../motion/presets';
import { Button } from './Button';
import { formatNumber } from '../../utils/formatters';

/** Wizard step definition. */
export interface WizardStep {
  id: string;
  labelKey: string;
  descriptionKey?: string;
  /** Whether the step asks nothing to go on: Next passes it as it stands, and it says so. */
  optional?: boolean;
  /**
   * Whether the wizard went past the step without showing it: once passed,
   * it says it was skipped and is not ticked as done. Seed's Fields, passed
   * over below five objects, was ticked as a step filled in.
   */
  skipped?: boolean;
}

/** Props for the Wizard component. */
export interface WizardProps {
  steps: WizardStep[];
  currentStep: number;
  onStepChange: (step: number) => void;
  children: React.ReactNode;
  canGoNext?: boolean;
  canGoBack?: boolean;
  /**
   * Whether a completed step in the sidebar can be clicked to go back to it.
   * Off while the wizard must stay where it is — a run in flight — so a step
   * it would not go to is not drawn as one it would. Defaults to true.
   */
  canRevisitSteps?: boolean;
  onFinish?: () => void;
  /**
   * What the last step's button says: what it does, as Seed's "Start
   * seeding". Defaults to Confirm.
   */
  finishLabel?: string;
  isFinished?: boolean;
  /**
   * Whether the step shown draws its own way back and the button that does
   * what it is for: the wizard draws no footer under it. Under Seed Clone's
   * preview, the wizard's Next ran the clone beside the preview's own Execute
   * Clone, and on Autopilot's review its Confirm started the run beside Copy
   * into the target: two buttons that wrote, one under the other.
   */
  stepOwnsFooter?: boolean;
  /**
   * Escape hatch for a step that started long-running work: Back and Next are
   * both dead while a run is in flight, so without this the footer traps the
   * user until the backend answers. Rendered only when supplied.
   */
  onCancel?: () => void;
  /** i18n key for the cancel control. Defaults to `common.cancel`. */
  cancelLabelKey?: string;
  /**
   * Whether the step the wizard is first drawn on takes the keyboard, as a
   * step it moves to does. For a page that took the wizard away and brings it
   * back — Autopilot's running view, which gives the review back when the run
   * did not start: the focus the view held went with it. Read once, when the
   * wizard is drawn; off, a first render leaves the focus where it is.
   */
  focusStepOnMount?: boolean;
  testIdPrefix?: string;
  className?: string;
}

/** Build a prefixed test ID. */
function tid(prefix: string, id: string): string {
  return `${prefix}-${id}`;
}

/**
 * Generic multi-step wizard: its steps in a column at the left of the step
 * shown, or in a row above it in a panel narrower than 640 pixels.
 */
export const Wizard: React.FC<WizardProps> = ({
  steps,
  currentStep,
  onStepChange,
  children,
  canGoNext = true,
  canGoBack = true,
  canRevisitSteps = true,
  onFinish,
  finishLabel,
  isFinished = false,
  stepOwnsFooter = false,
  onCancel,
  cancelLabelKey = 'common.cancel',
  focusStepOnMount = false,
  testIdPrefix = 'wizard',
  className,
}) => {
  const { t } = useTranslation();

  const isFirst = currentStep === 0;
  const isLast = currentStep === steps.length - 1;
  const current = steps[currentStep];

  const wizardRef = useRef<HTMLDivElement>(null);
  const stepRef = useRef<HTMLDivElement>(null);
  /** Next, or Confirm on the last step. */
  const nextButtonRef = useRef<HTMLButtonElement>(null);

  /*
   * On a new step the keyboard goes to the step, which says its name, and not
   * to a button whose action changed under it. Left on Next, a second Enter
   * pressed while Seed Clone's preview was prepared ran the clone as soon as
   * the preview came; on Autopilot, whose review step turns Next into
   * Confirm, it started the run once the plan was built. The focus is taken
   * from a control of the wizard, or from one the step took off the page (the
   * preview's Execute), never from a control outside it. A wizard its page
   * brings back counts the step it is drawn on as one it came to.
   */
  const stepShown = useRef<number | null>(focusStepOnMount ? null : currentStep);
  useEffect(() => {
    if (stepShown.current === currentStep) return;
    stepShown.current = currentStep;
    const focused = document.activeElement;
    const inWizard =
      focused === null ||
      focused === document.body ||
      wizardRef.current?.contains(focused) === true;
    if (inWizard) stepRef.current?.focus();
  }, [currentStep]);

  // The same when what Next waited for comes on the step it is on, while the
  // keyboard waited on Next: the step now shows it, and Next may now do what
  // it could not before (run the clone of the preview that came).
  const couldGoNext = useRef(canGoNext);
  useEffect(() => {
    const could = couldGoNext.current;
    couldGoNext.current = canGoNext;
    if (!could && canGoNext && document.activeElement === nextButtonRef.current) {
      stepRef.current?.focus();
    }
  }, [canGoNext]);

  // The same when the step comes with its own footer and the wizard's goes:
  // the button the keyboard was on went with it, and the focus fell to the
  // page.
  const ownedFooter = useRef(stepOwnsFooter);
  useEffect(() => {
    const owned = ownedFooter.current;
    ownedFooter.current = stepOwnsFooter;
    if (owned || !stepOwnsFooter) return;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) stepRef.current?.focus();
  }, [stepOwnsFooter]);

  return (
    <div
      ref={wizardRef}
      className={cn('flex flex-col sm:flex-row gap-4', className)}
      data-testid={tid(testIdPrefix, 'wizard')}
    >
      {/* The steps: a column of 192 pixels beside the step from 640 pixels
          up, a row above it under them. Beside it in a 560-pixel panel, the
          column left Sync's and Autopilot's forms some 320. */}
      <nav
        className="flex flex-row flex-wrap gap-1 sm:w-48 sm:shrink-0 sm:flex-col sm:flex-nowrap"
        role="group"
        aria-label={t('a11y.stepProgress', 'Step progress')}
        data-testid={tid(testIdPrefix, 'step-indicator')}
      >
        {steps.map((step, i) => {
          // One status, so what a step paints for one state is never read with
          // what it paints for another.
          const status = i === currentStep ? 'current' : i < currentStep ? 'completed' : 'future';
          /** A completed step the wizard goes back to when it is clicked. */
          const revisitable = status === 'completed' && canRevisitSteps;
          /** A step passed without being shown: not ticked as one filled in. */
          const passedOver = status === 'completed' && step.skipped === true;

          return (
            <button
              key={step.id}
              className={cn(
                'flex items-start gap-2 px-2 py-1.5 rounded-sm text-left text-xs transition-colors sm:w-full',
                status === 'current' && 'bg-(--vscode-list-activeSelectionBackground,#094771)',
                status === 'completed' &&
                  (canRevisitSteps
                    ? 'hover:bg-(--vscode-list-hoverBackground,#2a2d2e) cursor-pointer'
                    : 'cursor-default'),
                status === 'future' && 'cursor-default',
              )}
              onClick={() => revisitable && onStepChange(i)}
              disabled={status !== 'current' && !revisitable}
              aria-current={status === 'current' ? 'step' : undefined}
              data-testid={tid(testIdPrefix, `step-${step.id}`)}
            >
              <span
                className={cn(
                  'w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 mt-0.5',
                  status === 'current'
                    ? 'bg-(--vscode-button-background,#0e639c) text-(--vscode-button-foreground,#fff)'
                    : status === 'completed' && !passedOver
                      ? 'bg-status-success text-(--sf-bg-primary)'
                      : 'bg-(--vscode-input-background,#3c3c3c) text-(--vscode-input-foreground,#d4d4d4)',
                )}
              >
                {passedOver ? (
                  <Minus size={12} aria-hidden="true" />
                ) : status === 'completed' ? (
                  <Check size={12} data-testid={tid(testIdPrefix, `check-${step.id}`)} />
                ) : (
                  formatNumber(i + 1)
                )}
              </span>
              <span className="flex flex-col min-w-0">
                <span
                  className={cn(
                    // Wrapped, never cut: in the sidebar's narrow column the
                    // title of Autopilot's first step lost its last words,
                    // and more of them in French and German.
                    'wrap-break-word',
                    // The current step sits on the list selection, so it takes the
                    // selection's own foreground; a completed step takes the list
                    // hover, on which description text falls under AA.
                    status === 'current' &&
                      'font-semibold text-(--vscode-list-activeSelectionForeground,#fff)',
                    status === 'completed' && 'text-text-primary',
                    status === 'future' && 'text-text-secondary',
                  )}
                >
                  {t(step.labelKey)}
                </span>
                {step.optional && (
                  <span
                    className={cn(
                      'text-[11px]',
                      status === 'current' && 'text-(--vscode-list-activeSelectionForeground,#fff)',
                      status === 'completed' && 'text-text-primary',
                      status === 'future' && 'text-text-secondary',
                    )}
                    data-testid={tid(testIdPrefix, `optional-${step.id}`)}
                  >
                    {t('common.optional')}
                  </span>
                )}
                {/* A step passed over is a completed one, said under that
                    status so its word is read on the completed step's
                    background, never on the current step's selection. */}
                {status === 'completed'
                  ? passedOver && (
                      <span
                        className="text-[11px] text-text-primary"
                        data-testid={tid(testIdPrefix, `skipped-${step.id}`)}
                      >
                        {t('common.stepSkipped')}
                      </span>
                    )
                  : null}
                {step.descriptionKey && (
                  <span
                    className={cn(
                      'text-[10px] truncate',
                      status === 'current' && 'text-(--vscode-list-activeSelectionForeground,#fff)',
                      status === 'completed' && 'text-text-primary',
                      status === 'future' && 'text-text-secondary',
                    )}
                  >
                    {t(step.descriptionKey)}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Content area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Named after the step it shows: focused, it tells a screen reader
            which step the keyboard is on. */}
        <div
          ref={stepRef}
          className="flex-1 min-h-0"
          role="group"
          aria-label={current ? t(current.labelKey) : undefined}
          tabIndex={-1}
          data-testid={tid(testIdPrefix, 'step-content')}
        >
          {/* One step at a time: the next is drawn once the last has left. */}
          <AnimatePresence mode="wait">
            <m.div
              key={currentStep}
              variants={pageTransition(1)}
              initial="enter"
              animate="center"
              exit="exit"
              transition={SPRING}
            >
              {children}
            </m.div>
          </AnimatePresence>
        </div>

        {/* Navigation. Back, Next and Confirm stay focusable while they cannot
            be used: Next turns unavailable under the Enter that asks for a
            scan or a plan, and a button that takes the `disabled` attribute
            hands the focus to the page, where the keyboard started again from
            the top. */}
        {!isFinished && !stepOwnsFooter && (
          <div className="flex justify-between items-center pt-2 border-t border-(--vscode-panel-border,#3c3c3c)">
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onStepChange(currentStep - 1)}
                disabled={isFirst || !canGoBack}
                focusableWhenDisabled
                data-testid={tid(testIdPrefix, 'wizard-back')}
              >
                {t('common.back')}
              </Button>
              {onCancel && (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={onCancel}
                  data-testid={tid(testIdPrefix, 'wizard-cancel')}
                >
                  {t(cancelLabelKey)}
                </Button>
              )}
            </div>
            {isLast ? (
              <Button
                ref={nextButtonRef}
                variant="primary"
                size="sm"
                onClick={onFinish}
                disabled={!canGoNext}
                focusableWhenDisabled
                data-testid={tid(testIdPrefix, 'wizard-finish')}
              >
                {finishLabel ?? t('common.confirm')}
              </Button>
            ) : (
              <Button
                ref={nextButtonRef}
                variant="primary"
                size="sm"
                onClick={() => onStepChange(currentStep + 1)}
                disabled={!canGoNext}
                focusableWhenDisabled
                data-testid={tid(testIdPrefix, 'wizard-next')}
              >
                {t('common.next')}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
