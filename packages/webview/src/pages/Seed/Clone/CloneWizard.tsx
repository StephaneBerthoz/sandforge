import React, { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { orgDisplayName } from '@sandforge/shared';
import { sendBridgeMessage } from '../../../bridge/sendBridgeMessage';
import { useOperationCancel } from '../../../hooks/useOperationCancel';
import { useLatestRef } from '../../../hooks/useLatestRef';
import { useWorkFocus } from '../../../hooks/useOutcomeFocus';
import { Button } from '../../../components/ui/Button';
import { useOrgStore } from '../../../stores/useOrgStore';
import { Wizard } from '../../../components/ui/Wizard';
import type { WizardStep } from '../../../components/ui/Wizard';
import { Skeleton } from '../../../components/ui/Skeleton';
import { Badge } from '../../../components/ui/Badge';
import { AwaitedRead } from '../../../components/ui/AwaitedRead';
import { ErrorBanner } from '../../../components/ui/ErrorBanner';
import { AdminCopy } from '../../../components/ui/AdminCopy';
import { RewindBeforeRun } from '../../../components/ui/RewindBeforeRun';
import { SeedRunRemoval } from '../SeedRunRemoval';
import { CloneSourcePicker } from './CloneSourcePicker';
import { CloneObjectSelector } from './CloneObjectSelector';
import { ClonePreviewPanel } from './ClonePreviewPanel';
import { CloneResultsPanel } from './CloneResultsPanel';
import { useClone } from './useClone';
import type { CloneStep } from './useClone';

/** Clone wizard step definitions. */
const CLONE_STEPS: WizardStep[] = [
  { id: 'source', labelKey: 'seed.clone.wizard.stepOrgs' },
  { id: 'objects', labelKey: 'seed.clone.wizard.stepObjects' },
  { id: 'preview', labelKey: 'seed.clone.wizard.stepPreview' },
  { id: 'execute', labelKey: 'seed.clone.wizard.stepExecute' },
];

/** Map CloneStep to numeric step index. */
const STEP_INDEX: Record<CloneStep, number> = {
  source: 0,
  objects: 1,
  preview: 2,
  execute: 3,
};

/** Map numeric index to CloneStep. */
const INDEX_STEP: CloneStep[] = ['source', 'objects', 'preview', 'execute'];

/** Props for the CloneWizard component. */
export interface CloneWizardProps {
  /** Callback when the user exits the clone flow (back to mode selector). */
  onBack: () => void;
  /** Source org selected on open (Home's clone recommendation), if any. */
  initialSourceOrgId?: string;
  /**
   * Told whether a clone is running: the page hides its way back while it
   * does, since leaving loses the clone's answer and stops nothing.
   */
  onRunningChange?: (running: boolean) => void;
}

/**
 * The title of the running step. It is drawn once the preview has left, and
 * takes the keyboard its Execute held then.
 */
const CloneRunning: React.FC = () => {
  const { t } = useTranslation();
  const title = useWorkFocus<HTMLSpanElement>('running');
  return (
    <span
      ref={title}
      tabIndex={-1}
      className="text-sm font-semibold text-(--sf-text-primary) focus:outline-hidden"
      data-testid="clone-running"
    >
      {t('seed.running')}
    </span>
  );
};

/**
 * Four-step wizard for the clone operation:
 * 1. Orgs -- pick the source org and the target org
 * 2. Select Objects -- choose which objects to clone with optional WHERE filters
 * 3. Preview -- view record counts, insert order, sample data
 * 4. Execute & Results -- progress tracking and final results
 */
export const CloneWizard: React.FC<CloneWizardProps> = ({
  onBack,
  initialSourceOrgId,
  onRunningChange,
}) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const selectOrg = useOrgStore((s) => s.selectOrg);
  const targetOrgId = selectedOrgId ?? '';

  const clone = useClone(targetOrgId, initialSourceOrgId);

  /*
   * The target is the org selected in SandForge, picked on the first step:
   * the org picked here is the org picked everywhere, as Checkpoints' and
   * Monitor's are. Picked after a preview, it sets that preview aside, which
   * says why.
   */
  const selectTarget = useCallback(
    (id: string) => {
      // The picker's empty line picks no org: nothing is sent, which the
      // extension would refuse.
      selectOrg(id || null);
      if (id) sendBridgeMessage('org:select', { orgId: id });
    },
    [selectOrg],
  );

  /*
   * The clone runs in the extension under the id of its request, which a
   * Cancel names on `execution:abort`, as Live Operations' does: it stops
   * before its next object or batch. The running view drew bars and nothing
   * to stop them with.
   */
  const running = clone.executionStatus === 'executing';
  const { requested: stopRequested, cancel: stopClone } = useOperationCancel(
    running ? clone.runRequestId : null,
    { title: t('common.runCancelRefused'), message: t('common.runCancelRefusedDetail') },
  );
  const toldRunning = useLatestRef(onRunningChange);
  useEffect(() => {
    toldRunning.current?.(running);
  }, [running, toldRunning]);
  useEffect(() => () => toldRunning.current?.(false), [toldRunning]);

  const currentStepIndex = STEP_INDEX[clone.step];

  /**
   * Whether both orgs are there. Next on the objects step sends the preview,
   * which goes from one to the other: sent with no org selected, it came back
   * as the bridge's refusal, "Invalid payload — targetOrgId: …".
   */
  const bothOrgs = !!clone.sourceOrgId && !!targetOrgId;

  /** Determine if the user can advance to the next step. */
  const canGoNext = (): boolean => {
    switch (clone.step) {
      // Both orgs are picked on the first step, which says to pick them.
      case 'source':
        return bothOrgs && clone.sourceObjects.length > 0;
      case 'objects':
        return clone.selectedObjects.length > 0 && bothOrgs;
      // Next on the preview only shows a run of it that ended: the preview's
      // own Execute Clone runs it.
      case 'preview':
        return clone.executionResult !== null;
      case 'execute':
        return false;
      default:
        return false;
    }
  };

  /** Handle step changes from the Wizard navigation. */
  const handleStepChange = (stepIndex: number): void => {
    const targetStep = INDEX_STEP[stepIndex];
    if (!targetStep) return;

    // While the clone runs, the wizard stays on it: a step left for another
    // could preview again, or run a second clone, over the one in flight.
    if (clone.executionStatus === 'executing') return;

    // If advancing to preview, trigger preview first
    if (targetStep === 'preview' && clone.step === 'objects') {
      clone.handlePreview();
      return;
    }

    // The preview's own Execute Clone runs the clone, and the wizard draws no
    // Next under it: Next ran it too, a second button that wrote. Back on the
    // preview of a run that ended, the wizard's Next is there again, and
    // shows that run rather than sending another.
    if (targetStep === 'execute' && clone.step === 'preview') {
      if (clone.executionResult) clone.setStep('execute');
      return;
    }

    clone.setStep(targetStep);
  };

  /** Handle the wizard "finish" action. */
  const handleFinish = (): void => {
    if (clone.step === 'execute' && clone.executionResult) {
      onBack();
    }
  };

  const isFinished = clone.step === 'execute' && clone.executionResult !== null;

  /**
   * Whether the preview shown draws the step's footer: its Back and its
   * Execute Clone, the one button that runs the clone. Not while it is
   * prepared, when the wizard's Back sets it aside, nor once its run ended.
   */
  const previewOwnsFooter =
    clone.step === 'preview' &&
    clone.executionStatus !== 'previewing' &&
    clone.previewResult !== null &&
    clone.executionResult === null;

  // Why the source's objects could not be read is said on the two steps that
  // wait for them, with the button that reads them again: not above as well.
  const awaitsSource = clone.step === 'source' || clone.step === 'objects';
  const sourceErrorInPlace =
    awaitsSource && clone.sourceError !== null && clone.error === clone.sourceError;
  const sourceRead = clone.sourceOrgId !== '' && (
    <AwaitedRead
      reading={clone.loadingSource}
      readingText={t('common.readingObjects', {
        org: orgDisplayName(
          orgs.find((org) => org.id === clone.sourceOrgId),
          clone.sourceOrgId,
        ),
      })}
      error={clone.sourceError}
      errorCode={clone.sourceErrorCode}
      onRetry={clone.readSourceAgain}
      testId="clone-objects"
    />
  );

  return (
    <div className="flex flex-col gap-(--sf-space-3)" data-testid="clone-wizard-container">
      {/* Dismissed, the banner goes and nothing else: it reset the whole
          wizard, the objects picked and the preview with it. */}
      {clone.error && !sourceErrorInPlace && (
        <ErrorBanner
          message={clone.error}
          code={null}
          onDismiss={clone.dismissError}
          data-testid="clone-error"
        />
      )}
      {/* Under the refusal of an object the target does not show: what its
          admin has to do, to hand over rather than write out again. */}
      {clone.error && clone.adminCopy !== '' && (
        <AdminCopy text={clone.adminCopy} testId="clone-admin-copy" />
      )}
      {/* What became of the checkpoint a stopped clone took first. */}
      {!running && (
        <RewindBeforeRun
          checkpoint={clone.stoppedCheckpoint}
          orgId={clone.resultTargetOrgId}
          beside="run"
          compact
          testId="clone-error-checkpoint"
        />
      )}
      {/* What a clone an error ended had created by then, and its deletion. */}
      {!running && clone.stoppedRunId !== undefined && (
        <SeedRunRemoval runId={clone.stoppedRunId} />
      )}

      <Wizard
        steps={CLONE_STEPS}
        currentStep={currentStepIndex}
        onStepChange={handleStepChange}
        canGoNext={canGoNext()}
        canGoBack={clone.executionStatus !== 'executing'}
        // The steps passed ignore a click while the clone runs: drawn as
        // steps to go back to, they kept the hover and the pointer of one.
        canRevisitSteps={clone.executionStatus !== 'executing'}
        isFinished={isFinished}
        onFinish={handleFinish}
        stepOwnsFooter={previewOwnsFooter}
        testIdPrefix="clone"
      >
        {/* Step 1: Orgs */}
        {clone.step === 'source' && (
          <>
            <CloneSourcePicker
              sourceOrgId={clone.sourceOrgId}
              targetOrgId={targetOrgId}
              orgs={orgs}
              onSourceSelected={clone.handleSourceOrgSelected}
              onTargetSelected={selectTarget}
              loading={clone.loadingSource}
            />
            {sourceRead && <div className="mt-(--sf-space-2)">{sourceRead}</div>}
          </>
        )}

        {/* Step 2: Select Objects */}
        {clone.step === 'objects' && (
          <>
            {sourceRead}
            <CloneObjectSelector
              sourceObjects={clone.sourceObjects}
              selectedObjects={clone.selectedObjects}
              onObjectToggle={clone.handleObjectToggle}
              onWhereClauseChange={clone.handleWhereClauseChange}
              // Asked for again for another target, the list and its ticks stay on show.
              loading={clone.loadingSource && clone.sourceObjects.length === 0}
            />
            {/* Why Next stays off: the preview it sends needs both orgs, and
                the target was lost since the first step (the org removed). */}
            {!bothOrgs && (
              <p
                className="mt-(--sf-space-2) text-xs text-(--sf-text-secondary)"
                role="status"
                data-testid="clone-needs-both-orgs"
              >
                {t('seed.clone.wizard.needsBothOrgs')}
              </p>
            )}
          </>
        )}

        {/* Step 3: Preview */}
        {clone.step === 'preview' && (
          <>
            {clone.executionStatus === 'previewing' ? (
              <div className="flex flex-col gap-(--sf-space-3)" data-testid="clone-preview-loading">
                {/* Said as well as drawn: the placeholders are hidden from a
                    screen reader, and this is what it reads out. */}
                <p role="status" className="text-xs text-(--sf-text-secondary)">
                  {t('seed.clone.preview.loading')}
                </p>
                <Skeleton variant="text" width="40%" height="1em" />
                <Skeleton variant="rect" height="100px" />
                <Skeleton variant="rect" height="80px" />
                <Skeleton variant="text" width="60%" height="1em" />
              </div>
            ) : clone.previewResult ? (
              <ClonePreviewPanel
                previewResult={clone.previewResult}
                onExecute={clone.handleExecute}
                onBack={() => clone.setStep('objects')}
                keepContactPoints={clone.keepContactPoints}
                onKeepContactPointsChange={clone.setKeepContactPoints}
                checkpoint={{
                  checked: clone.checkpointFirst,
                  onChange: clone.setCheckpointFirst,
                  orgId: targetOrgId,
                }}
                showActions={previewOwnsFooter}
              />
            ) : null}
          </>
        )}

        {/* Step 4: Execute & Results */}
        {clone.step === 'execute' && (
          <>
            {clone.executionStatus === 'executing' ? (
              <div className="flex flex-col gap-(--sf-space-3)" data-testid="clone-executing">
                <CloneRunning />
                {clone.selectedObjects.map((obj) => (
                  <div key={obj.objectApiName} className="flex items-center gap-2 text-xs">
                    <Badge variant="info">{obj.objectApiName}</Badge>
                    <div className="flex-1 h-2 rounded-full bg-(--sf-bg-input) overflow-hidden">
                      <div className="h-full bg-(--sf-accent) animate-pulse w-1/2 rounded-full" />
                    </div>
                  </div>
                ))}
                {clone.runRequestId && (
                  <Button
                    variant="danger"
                    size="sm"
                    className="self-start"
                    disabled={stopRequested}
                    focusableWhenDisabled
                    onClick={stopClone}
                    data-testid="clone-stop"
                  >
                    {t('common.stopRun')}
                  </Button>
                )}
                {stopRequested && (
                  <p
                    role="status"
                    className="text-[11px] text-(--sf-text-secondary)"
                    data-testid="clone-stopping"
                  >
                    {t('common.runStopping')}
                  </p>
                )}
              </div>
            ) : clone.executionResult ? (
              <CloneResultsPanel
                result={clone.executionResult}
                targetOrgId={clone.resultTargetOrgId}
                onDone={onBack}
              />
            ) : null}
          </>
        )}
      </Wizard>
    </div>
  );
};
