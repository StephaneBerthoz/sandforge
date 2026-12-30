import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuickSyncFlow } from './useQuickSyncFlow';
import { syncOutcomeSentence } from '../SyncOutcome';
import { SyncRunResult } from '../SyncRunResult';
import { QuickSyncOrgStep } from './QuickSyncOrgStep';
import { QuickSyncObjectStep } from './QuickSyncObjectStep';
import { QuickSyncPreviewStep } from './QuickSyncPreviewStep';
import { QuickSyncRefusal, type QuickSyncPick } from './QuickSyncRefusal';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Icon } from '../../../components/ui/Icon';
import { ProgressAnnouncer } from '../../../components/ui/ProgressBar';
import { RewindBeforeRun } from '../../../components/ui/RewindBeforeRun';
import { useFocusOnChange } from '../../../hooks/useFocusOnChange';
import { useLatestRef } from '../../../hooks/useLatestRef';
import { useAppStore } from '../../../stores/useAppStore';
import { useOrgStore } from '../../../stores/useOrgStore';
import { formatNumber } from '../../../utils/formatters';
import { orgDisplayName } from '@sandforge/shared';

/**
 * Where the flow's run is: none, prepared since Go was pressed, or sent, from
 * when the extension holds it whatever becomes of the page: it begins it once
 * Production Guard lets it go, and says so (`operation:started`).
 */
export type QuickSyncRunPhase = 'none' | 'preparing' | 'sent';

/** Props for the QuickSyncFlow component. */
export interface QuickSyncFlowProps {
  /** Callback to return to the full wizard. */
  onBack: () => void;
  /** Open the history entry of a run the flow made, by its operation id. */
  onOpenHistory?: (operationId: string) => void;
  /**
   * The orgs the flow copies between, as they are picked: what the page's
   * header names while the flow is open, in place of the wizard's pair.
   */
  onPairChange?: (sourceOrgId: string, targetOrgId: string) => void;
  /**
   * Open what the flow picked in the wizard — the pair, the objects — where
   * each object takes a filter: Back to wizard left them behind.
   */
  onOpenInWizard?: (pick: QuickSyncPick) => void;
  /**
   * Where the flow's run is, from Go to its end: what the page keeps from
   * being opened over it, and what it says if the flow breaks meanwhile. Of a
   * run sent, the request its answer names, which the page hears without the flow.
   */
  onRunChange?: (phase: QuickSyncRunPhase, operationId?: string) => void;
  /** Whether the extension has begun the run the flow sent, as the page heard it. */
  runBegan?: boolean;
}

/**
 * Container component that orchestrates the Quick Sync 3-screen flow.
 *
 * Renders a step indicator and conditionally renders the appropriate
 * step component based on the current flow state.
 */
export const QuickSyncFlow: React.FC<QuickSyncFlowProps> = ({
  onBack,
  onOpenHistory,
  onPairChange,
  onOpenInWizard,
  onRunChange,
  runBegan,
}) => {
  const { t } = useTranslation();
  const flow = useQuickSyncFlow();
  const { state } = flow;

  /*
   * The page's header names the pair this flow copies between. It named the
   * wizard's above the button that runs Quick Sync: none with no wizard
   * draft, another pair with one left on it.
   */
  const pairChanged = useLatestRef(onPairChange);
  useEffect(() => {
    pairChanged.current?.(state.sourceOrgId, state.targetOrgId);
  }, [pairChanged, state.sourceOrgId, state.targetOrgId]);
  // Once sent, the run is the extension's whatever becomes of this flow: the
  // page says where it is in place of the flow, should the flow break meanwhile.
  const { runOperationId } = state;
  const runPhase: QuickSyncRunPhase =
    runOperationId !== null ? 'sent' : state.isExecuting ? 'preparing' : 'none';
  const runChanged = useLatestRef(onRunChange);
  useEffect(() => {
    if (runOperationId !== null) runChanged.current?.(runPhase, runOperationId);
    else runChanged.current?.(runPhase);
  }, [runChanged, runPhase, runOperationId]);
  // Broken while it prepares, the flow never sends its run: the page held
  // every saved configuration's Run for one that was not to come.
  const phaseNow = useLatestRef(runPhase);
  useEffect(
    () => () => {
      if (phaseNow.current === 'preparing') runChanged.current?.('none');
    },
    [phaseNow, runChanged],
  );
  const navigate = useAppStore((s) => s.navigate);
  /** The target, as the box that mutes its automation names it. */
  const target = useOrgStore((s) => s.orgs.find((o) => o.id === state.targetOrgId));
  const targetOrgName = orgDisplayName(target, state.targetOrgId);

  const steps = [
    { id: 'orgs' as const, label: t('quickSync.orgs') },
    { id: 'objects' as const, label: t('quickSync.objects') },
    { id: 'preview' as const, label: t('quickSync.preview') },
  ];

  const stepIndex = steps.findIndex((s) => s.id === state.step);
  const activeIndex = state.step === 'executing' || state.step === 'results' ? 2 : stepIndex;

  /*
   * Each screen is drawn in place of the last, with the button that moved on
   * (Next, Sync into …): the keyboard goes to the screen, named after what it
   * shows, as the wizard's steps take it.
   */
  const flowRef = useRef<HTMLDivElement>(null);
  const stepRef = useRef<HTMLDivElement>(null);
  useFocusOnChange(stepRef, state.step, { scope: flowRef });
  const stepName: Record<typeof state.step, string> = {
    orgs: t('quickSync.selectOrgs'),
    objects: t('quickSync.selectObjects'),
    preview: t('quickSync.preview'),
    executing: t('quickSync.executing'),
    results: t('sync.results'),
  };

  /*
   * The run's start, each object it goes to and its end, said: the bar has no
   * figure to read out, the count under it moves too often to be, and the
   * results replace it in the pass that ends the run.
   */
  const { result, underWay } = state;
  const spoken =
    state.step === 'executing'
      ? underWay
        ? t('quickSync.underWay', {
            object: underWay.apiName,
            at: formatNumber(underWay.at),
            of: formatNumber(underWay.of),
          })
        : t('quickSync.executing')
      : result
        ? syncOutcomeSentence(t, result, targetOrgName)
        : '';

  return (
    <div ref={flowRef} className="flex flex-col gap-4" data-testid="quick-sync-flow">
      <ProgressAnnouncer message={spoken} immediate testId="quick-sync-status" />
      {/* Back to wizard link: not offered over a run, whose progress, Pause
          and Cancel are here alone. */}
      {!state.isExecuting && (
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 text-xs text-(--sf-text-link) hover:underline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-(--sf-accent) self-start"
          data-testid="quick-sync-back-to-wizard"
        >
          <Icon name="arrow-left" />
          {t('quickSync.backToWizard')}
        </button>
      )}

      {/* A run this page no longer follows, said until another one starts. */}
      {state.leftRunning && (
        <div
          role="alert"
          className="flex flex-col items-start gap-2 rounded-sm border border-status-warning p-3 text-xs text-text-primary"
          data-testid="quick-sync-left-running"
        >
          <p>{t('quickSync.leftRunning')}</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => navigate('monitor')}
            data-testid="quick-sync-left-running-monitor"
          >
            {t('quickSync.openLiveOps')}
          </Button>
        </div>
      )}

      {/* Step indicator */}
      <div className="flex items-center gap-2" data-testid="quick-sync-step-indicator">
        {steps.map((s, i) => (
          <React.Fragment key={s.id}>
            {i > 0 && <Icon name="chevron-right" className="text-[10px] text-text-secondary" />}
            <Badge variant={i === activeIndex ? 'info' : i < activeIndex ? 'success' : 'default'}>
              {s.label}
            </Badge>
          </React.Fragment>
        ))}
      </div>

      {/* Step content */}
      <div
        ref={stepRef}
        tabIndex={-1}
        role="group"
        aria-label={stepName[state.step]}
        data-testid="quick-sync-step"
      >
        {state.step === 'orgs' && (
          <QuickSyncOrgStep
            sourceOrgId={state.sourceOrgId}
            targetOrgId={state.targetOrgId}
            onSourceChange={flow.setSourceOrg}
            onTargetChange={flow.setTargetOrg}
            onNext={flow.goToObjects}
            canGoNext={flow.canGoToObjects}
          />
        )}

        {state.step === 'objects' && (
          <QuickSyncObjectStep
            selectedObjects={state.selectedObjects}
            parentObjects={state.parentObjects}
            sourceOrgId={state.sourceOrgId}
            onAddObject={flow.addObject}
            onRemoveObject={flow.removeObject}
            onAddParentObject={flow.addParentObject}
            onNext={flow.goToPreview}
            canGoNext={flow.canGoToPreview}
            onBack={flow.goToOrgs}
          />
        )}

        {(state.step === 'preview' || state.step === 'executing' || state.step === 'results') && (
          <QuickSyncPreviewStep
            preview={state.preview}
            previewLoading={state.previewLoading}
            result={state.result}
            isExecuting={state.isExecuting}
            runOperationId={state.runOperationId}
            runBegan={runBegan}
            {...(state.underWay ? { underWay: state.underWay } : {})}
            onExecute={flow.execute}
            onReset={flow.reset}
            onBack={() => flow.goToObjects()}
            sourceOrgId={state.sourceOrgId}
            targetOrgId={state.targetOrgId}
            mute={{
              checked: state.muteAutomation,
              onChange: flow.setMuteAutomation,
              org: targetOrgName,
            }}
            checkpoint={{ checked: state.checkpointFirst, onChange: flow.setCheckpointFirst }}
            {...(onOpenHistory ? { onOpenHistory } : {})}
          />
        )}
      </div>

      {/* Error display: an alert, said when it appears wherever the focus is,
          with what this flow can do about it. */}
      {state.error && (
        <QuickSyncRefusal
          message={state.error}
          code={state.errorCode}
          pick={{
            sourceOrgId: state.sourceOrgId,
            targetOrgId: state.targetOrgId,
            objects: state.selectedObjects,
          }}
          onOpenInWizard={onOpenInWizard ?? (() => onBack())}
        />
      )}
      {/* Cut once it had written: Go inserts every record again, those that
          reached the target with them. */}
      {state.cutRunId !== null && (
        <div
          className="flex flex-col items-start gap-2 text-xs text-status-warning"
          data-testid="quick-sync-wrote-before-cut"
        >
          <p>{t('quickSync.wroteBeforeCut')}</p>
          {onOpenHistory && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => state.cutRunId !== null && onOpenHistory(state.cutRunId)}
              data-testid="quick-sync-cut-open-history"
            >
              {t('quickSync.openHistory')}
            </Button>
          )}
        </div>
      )}
      {/* What a run an error ended had written by then, its removal and its
          checkpoint; of one that wrote nothing, what became of its checkpoint. */}
      {state.stoppedRun ? (
        <SyncRunResult
          result={state.stoppedRun}
          targetOrg={targetOrgName}
          targetOrgId={state.targetOrgId}
        />
      ) : (
        <RewindBeforeRun
          checkpoint={state.stoppedCheckpoint}
          orgId={state.targetOrgId}
          beside="run"
          compact
          testId="quick-sync-error-checkpoint"
        />
      )}
    </div>
  );
};
