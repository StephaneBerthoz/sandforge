import React, { useState, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';
import type { PersonaMsg } from '@sandforge/shared';
import { useSeedWizardStore } from '../../stores/useSeedWizardStore';
import { useSendMessage } from '../../hooks/useMessageBus';
import { useWorkFocus } from '../../hooks/useOutcomeFocus';
import { buildMessage } from '../../bridge/messageHelpers';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { PageHeader } from '../../components/ui/PageHeader';
import { OrgBadge } from '../../components/ui/OrgBadge';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { SeedWizard } from './SeedWizard';
import type { WizardStep } from './SeedWizard';
import { SeedSelectStep } from './SeedSelectStep';
import { SeedConfigureStep } from './SeedConfigureStep';
import { SeedExecuteStep } from './SeedExecuteStep';
import { SeedResultsStep } from './SeedResultsStep';
import { SeedRunRemoval } from './SeedRunRemoval';
import { Step7Execute } from './Step7_Execute';
import { useSeedWizardState, type SeedWizardStart } from './useSeedWizardState';
import { PersonaGallery } from './Persona/PersonaGallery';
import { personaName } from './Persona/personaText';
import { refusedForEmails, useSeedAutomation } from './useSeedAutomation';
import { rulesOfTheRun } from './templateContactPoints';
import { objectLabelsOf } from '../../utils/objectLabels';
import { SeedFitProposalCard, SeedFitResultLine } from './SeedFitProposal';
import { orgDisplayName } from '@sandforge/shared';

/**
 * Objects, Fields, Options, Run. The third was Execute and ran nothing, under
 * a bar at 0 %; the run started from the fourth, Results, on Confirm.
 */
const SEED_STEPS: WizardStep[] = [
  { id: 'select', labelKey: 'seed.stepSelect' },
  { id: 'configure', labelKey: 'seed.stepConfigure' },
  { id: 'execute', labelKey: 'seed.stepExecute' },
  { id: 'results', labelKey: 'seed.stepResults' },
];

/** The steps with Fields said skipped: passed over, it was ticked as filled in. */
const SEED_STEPS_FIELDS_SKIPPED: WizardStep[] = SEED_STEPS.map((step) =>
  step.id === 'configure' ? { ...step, skipped: true } : step,
);

/** Threshold below which wizard auto-advances past Configure step. */
const AUTO_ADVANCE_THRESHOLD = 5;

/** Props for {@link SeedGenerateFlow}. */
export interface SeedGenerateFlowProps {
  /**
   * Whether the Seed page shows the wizard. Once opened it stays mounted,
   * hidden, while the page shows another way to seed: a run it started goes
   * on reporting to it, and the steps filled in are there on return.
   */
  active: boolean;
  /** Back to the Seed page's start. */
  onBack: () => void;
  /**
   * The org and objects a fill opened the wizard on, its own objects that
   * hold no record, read as it is first mounted in place of the draft kept.
   */
  start?: SeedWizardStart;
}

/**
 * The Seed wizard ("Generate data"): the org and objects, their fields, the
 * run and its results, a persona optional. A chunk of its own, loaded when it
 * is first opened: the Seed page parsed it, the CSV import and the clone
 * flow before it could show its gallery.
 */
export const SeedGenerateFlow: React.FC<SeedGenerateFlowProps> = ({ active, onBack, start }) => {
  const { t, i18n } = useTranslation();
  const state = useSeedWizardState(t, start);
  /** Tracks whether the configure step was auto-skipped (for the "Customize" banner). */
  const [configSkipped, setConfigSkipped] = useState(false);
  const prevStepRef = useRef(state.currentStep);
  const setSelectedPersona = useSeedWizardStore((s) => s.setSelectedPersona);
  const setCurrentStep = state.setCurrentStep;
  const sendMessage = useSendMessage();
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  // What the org runs as the wizard's records are created, read on its
  // Execute step before the run; past the emails the org has left, the run waits.
  const onExecuteStep = active && state.currentStep === 2 && !state.executionResult;
  const wizardAutomation = useSeedAutomation(
    onExecuteStep ? state.selectedOrgId : '',
    onExecuteStep ? state.selectedObjects : [],
  );
  const wizardRecords = Object.fromEntries(
    state.objectProgress.map((object) => [object.objectApiName, object.total]),
  );
  const wizardRefused =
    onExecuteStep && refusedForEmails(wizardAutomation, wizardRecords, state.muteAutomation);
  /** Whether the persona choice of the wizard is unfolded. */
  const [personaOpen, setPersonaOpen] = useState(false);

  /**
   * A persona picked in the wizard: its patterns fill the field rules of the
   * objects described, and of those described after. Optional, and chosen in
   * the wizard itself: it was a fork of its own before the wizard.
   */
  const handlePersonaSelected = useCallback(
    (persona: PersonaMsg) => {
      setSelectedPersona(persona);
      setPersonaOpen(false);
    },
    [setSelectedPersona],
  );

  /**
   * Custom step change handler that implements adaptive auto-advance.
   * When moving from Select (0) to Configure (1), if there are fewer than
   * AUTO_ADVANCE_THRESHOLD objects, skip Configure and go directly to Execute (2).
   * The selected-object count is read from the store at call time so this
   * callback stays memoised across wizard state changes.
   *
   * Leaving the results, by Seed again or by a step of the list, leaves the
   * run they are of: the last step is then where the next one is started.
   */
  const { isFinished, startAgain } = state;
  const handleStepChange = useCallback(
    (nextStep: number) => {
      if (isFinished) startAgain();
      const movingForwardFromSelect = prevStepRef.current === 0 && nextStep === 1;
      const selectedCount = useSeedWizardStore.getState().selectedObjects.length;
      if (movingForwardFromSelect && selectedCount < AUTO_ADVANCE_THRESHOLD) {
        setConfigSkipped(true);
        setCurrentStep(2);
      } else {
        if (nextStep === 1) {
          setConfigSkipped(false);
        }
        setCurrentStep(nextStep);
      }
      prevStepRef.current = nextStep;
    },
    [setCurrentStep, isFinished, startAgain],
  );

  /** Customize link on the Execute step: back to Configure, clear the skipped flag. */
  const handleCustomize = useCallback(() => {
    setConfigSkipped(false);
    setCurrentStep(1);
  }, [setCurrentStep]);

  /** "Seed again" on the Results step: restart at the Select step. */
  const handleSeedAgain = useCallback(() => handleStepChange(0), [handleStepChange]);

  /**
   * Stop a running seed. `execution:abort` is the channel that reaches the
   * AbortController SeedOpsHandler registers in the BackgroundOperationRegistry.
   *
   * The target is this wizard's own run: its operationId is the id of the
   * seed:execute request it sent. Aiming at the latest `operation:progress`
   * event stopped whichever run had reported last.
   */
  const runOperationId = state.operationId;
  const handleConfirmCancelRun = useCallback(() => {
    setShowCancelConfirm(false);
    if (!runOperationId) return;
    sendMessage(
      buildMessage<{ operationId: string }>('execution:abort', { operationId: runOperationId }),
    );
  }, [runOperationId, sendMessage]);

  /** Cancel is only offered once the run has reported progress, i.e. is registered. */
  const canCancelRun = state.isRunning && !!runOperationId;

  const selectedPersona = state.selectedPersona;
  const wizardOrgName = state.selectedOrg ? orgDisplayName(state.selectedOrg) : '';
  // The labels the describes the wizard read gave each object: an object's
  // own describe first, then the org's list of objects.
  const objectLabels = useMemo(
    () =>
      objectLabelsOf([
        ...state.fieldConfigs.map((c) => ({ apiName: c.objectApiName, label: c.objectLabel })),
        ...state.availableObjects,
      ]),
    [state.fieldConfigs, state.availableObjects],
  );

  // Start seeding goes as the run starts: the keyboard waits on its progress.
  const progress = useWorkFocus<HTMLDivElement>(state.isRunning ? 'running' : null);

  // Why the objects to pick from could not be read is said where they are
  // picked, with the button that reads them again: not a second time above.
  const objectsErrorInPlace =
    state.currentStep === 0 &&
    state.selectedOrgId !== '' &&
    state.objectsError !== null &&
    state.error === state.objectsError;

  return (
    <div hidden={!active}>
      <div className="flex flex-col gap-(--sf-space-4)" data-testid="seed-generate-flow">
        {active && (
          <>
            <PageHeader
              title={t('nav.seed')}
              subtitle={t(SEED_STEPS[state.currentStep].labelKey)}
              icon="sprout"
              actions={state.selectedOrg ? <OrgBadge org={state.selectedOrg} /> : undefined}
            />

            {state.error && !objectsErrorInPlace && (
              <ErrorBanner
                message={state.error}
                code={null}
                module="seed"
                onDismiss={() => state.setError(null)}
                data-testid="seed-error"
              />
            )}

            {/* Back to the start */}
            <button
              className="flex items-center gap-1 text-xs text-(--sf-text-link) hover:underline self-start"
              onClick={onBack}
              data-testid="back-to-modes"
            >
              <ArrowLeft className="w-3 h-3" />
              {t('seed.quickSeed.backToGallery')}
            </button>

            {state.currentStep === 0 && (
              <details
                open={personaOpen}
                onToggle={(e) => setPersonaOpen(e.currentTarget.open)}
                className="rounded-sm border border-(--sf-border) px-(--sf-space-3) py-(--sf-space-2)"
                data-testid="seed-persona-choice"
              >
                <summary className="cursor-pointer text-xs font-medium text-(--sf-text-primary)">
                  {selectedPersona
                    ? t('seed.persona.chosen', { name: personaName(selectedPersona, t, i18n) })
                    : t('seed.persona.optional')}
                </summary>
                {personaOpen && (
                  <div className="mt-(--sf-space-2)">
                    <PersonaGallery onPersonaSelected={handlePersonaSelected} />
                  </div>
                )}
              </details>
            )}
          </>
        )}

        <SeedWizard
          steps={configSkipped ? SEED_STEPS_FIELDS_SKIPPED : SEED_STEPS}
          currentStep={state.currentStep}
          onStepChange={handleStepChange}
          canGoNext={state.canGoNext && !wizardRefused}
          isFinished={state.isFinished}
          onFinish={state.handleExecute}
          finishLabel={t('seed.quickSeed.startSeeding')}
          onCancel={canCancelRun ? () => setShowCancelConfirm(true) : undefined}
          cancelLabelKey="common.stopRun"
        >
          {/* STEP 1: OBJECTS */}
          {state.currentStep === 0 && (
            <SeedSelectStep
              availableObjects={state.availableObjects}
              loadingObjects={state.loadingObjects}
              objectsError={state.objectsError}
              objectsErrorCode={state.objectsErrorCode}
              onReadObjectsAgain={state.readObjectsAgain}
              volumes={state.volumes}
              onChangeVolume={state.handleChangeVolume}
              ownObjects={state.ownObjects}
              filled={start}
            />
          )}

          {/* STEP 2: FIELDS — passed over below five objects, and said so */}
          {state.currentStep === 1 && (
            <SeedConfigureStep
              fieldConfigs={state.fieldConfigs}
              onChangeRule={state.handleChangeFieldRule}
              onChangeConfig={state.handleChangeFieldConfig}
              volumes={state.volumes}
              onChangeBatchSize={state.handleChangeBatchSize}
            />
          )}

          {/* STEP 3: OPTIONS — how the run writes; nothing runs here */}
          {state.currentStep === 2 && (
            <SeedExecuteStep
              isRunning={state.isRunning}
              configSkipped={configSkipped}
              onCustomize={handleCustomize}
              fieldsReady={state.fieldsReady}
              fieldsError={state.fieldsError}
              onRetryFields={state.retryFieldDescribes}
              fieldConfigs={state.fieldConfigs}
              volumes={state.volumes}
              automation={state.selectedOrgId ? wizardAutomation : undefined}
              orgName={wizardOrgName}
              orgId={state.selectedOrgId}
              records={wizardRecords}
              mute={{ checked: state.muteAutomation, onChange: state.setMuteAutomation }}
              checkpoint={{ checked: state.checkpointFirst, onChange: state.setCheckpointFirst }}
              contactPoints={{
                objects: rulesOfTheRun(state.fieldConfigs, state.selectedObjects),
                checked: state.keepContactPoints,
                onChange: state.setKeepContactPoints,
              }}
              {...(state.stoppedCheckpoint ? { stoppedCheckpoint: state.stoppedCheckpoint } : {})}
              fit={{ proposal: state.fitProposal, onSeed: state.seedFitted }}
            />
          )}

          {/* STEP 4: RUN — where the run is started, on Start seeding, and
              followed, object by object, until its results; and refused:
              the counts that fit under the refusal; and, for a run whose
              counts were fitted, which. */}
          {state.currentStep === 3 &&
            !state.executionResult &&
            state.executionError === undefined && (
              <div
                ref={progress}
                tabIndex={-1}
                className="focus:outline-hidden"
                {...(state.isRunning ? { role: 'group', 'aria-label': t('seed.running') } : {})}
                data-testid="seed-run-progress"
              >
                <Step7Execute
                  isRunning={state.isRunning}
                  objectProgress={state.objectProgress}
                  overallPercent={state.overallPercent}
                  elapsedMs={state.elapsedMs}
                />
              </div>
            )}
          {state.currentStep === 3 &&
            state.fitProposal &&
            !state.isRunning &&
            !state.executionResult && (
              <SeedFitProposalCard
                proposal={state.fitProposal}
                org={wizardOrgName}
                onSeed={state.seedFitted}
              />
            )}
          {state.currentStep === 3 && !state.isRunning && !state.executionResult && (
            <RewindBeforeRun
              checkpoint={state.stoppedCheckpoint}
              orgId={state.selectedOrgId}
              beside="run"
              compact
              testId="seed-results-error-checkpoint"
            />
          )}
          {/* What a run an error ended had created by then, and its deletion. */}
          {state.currentStep === 3 &&
            !state.isRunning &&
            !state.executionResult &&
            state.stoppedRunId !== undefined && <SeedRunRemoval runId={state.stoppedRunId} />}
          {state.currentStep === 3 && state.fitApplied && state.executionResult && (
            <SeedFitResultLine
              fitted={state.fitApplied}
              org={wizardOrgName}
              testId="seed-results-fitted"
            />
          )}
          {state.currentStep === 3 && (
            <SeedResultsStep
              executionResult={state.executionResult}
              isRunning={state.isRunning}
              stopped={state.executionError !== undefined}
              template={state.lastTemplate}
              orgName={wizardOrgName}
              orgId={state.selectedOrgId}
              objectLabels={objectLabels}
              onSeedAgain={handleSeedAgain}
            />
          )}
        </SeedWizard>

        <DangerConfirm
          open={showCancelConfirm}
          onClose={() => setShowCancelConfirm(false)}
          onConfirm={handleConfirmCancelRun}
          title={t('common.stopRun')}
          description={t('seed.cancelRunConfirm')}
          // Stopping writes nothing: a question, not a word to type.
          confirmLabel={t('common.stopRun')}
          dismissLabel={t('common.keepRunning')}
        />
      </div>
    </div>
  );
};
