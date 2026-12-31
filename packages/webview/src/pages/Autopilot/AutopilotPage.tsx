import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  BaseMessage,
  AutopilotCompleted,
  AutopilotGraph as AutopilotGraphType,
  AutopilotNodeProgress,
  AutopilotPauseResponse,
  AutopilotResumeResponse,
  AutopilotOneLineTexts,
  AutopilotPlanDuplicateRules,
  AutopilotPlanPicklists,
  AutopilotPlanRequiredFields,
  AutopilotPlanValidationRules,
  AutopilotPlanWriteGate,
  EarlierCopies,
  EarlierRunsUnread,
  ExecutionPlan,
} from '@sandforge/shared';
import { useAutopilotStore } from '../../stores/useAutopilotStore';
import type { AutopilotStep } from '../../stores/useAutopilotStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { EmptyState } from '../../components/ui/EmptyState';
import { OrgRibbon } from '../../components/ui/OrgRibbon';
import { ribbonOrg } from '../../components/ui/ribbonOrg';
import { useMessageListener } from '../../hooks/useMessageBus';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { RUN_OUTLIVED_WAIT } from '../../hooks/useMessageResponse';
import { actStarted, useWorkFocus } from '../../hooks/useOutcomeFocus';
import { WRITE_RUN_TIMEOUT_MS } from '../../hooks/writeRunTimeout';
import { AutopilotWizard } from './AutopilotWizard';
import { ControlPanel } from './ControlPanel';
import { ComplianceReport } from './ComplianceReport';
import { GrappeProgressPanel } from '../../components/GrappeProgressPanel';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { useGrappeStore } from '../../stores/useGrappeStore';
import { withEnglish } from '../../i18n/englishNamespaces';
import {
  applyLeftRunError,
  applyNodeProgress,
  applyRunCompleted,
  applyRunError,
  applyRunHeld,
  backToReview,
  followRunWhileAway,
  runRefusalWords,
  sourceRefusalOf,
} from './autopilotRun';
import type { AutopilotRunError, SourceRefusal } from './autopilotRun';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { lazyPart } from '../../utils/loadOnce';

/**
 * The run's graph, in a chunk of its own fetched once the run starts: React
 * Flow, 167 kB, was parsed before the wizard painted, which draws no graph,
 * and took the page past its first-paint budget. Its words are the page's.
 */
const AutopilotGraph = lazyPart(() =>
  withEnglish(() => import('./AutopilotGraph'), ['graph'])().then((module) => ({
    default: module.AutopilotGraph,
  })),
);

/** Wrapper that only mounts GrappeProgressPanel when grappe is active. */
const AutopilotGrappePanel: React.FC = () => {
  const { active, operationId } = useGrappeStore();
  if (!active && !operationId) return null;
  return (
    <div className="px-4 py-2">
      <GrappeProgressPanel />
    </div>
  );
};

/** The steps the wizard shows; the others are the running view's. */
const WIZARD_STEPS: readonly AutopilotStep[] = ['connect', 'objects', 'review'];

/** Stops following the run of a page that was left, which the next one drawn does itself. */
let followed: (() => void) | undefined;

/** Main Autopilot page layout. */
export const AutopilotPage: React.FC = () => {
  const { t } = useTranslation();
  const step = useAutopilotStore((s) => s.step);
  const sourceOrgId = useAutopilotStore((s) => s.sourceOrgId);
  const targetOrgId = useAutopilotStore((s) => s.targetOrgId);
  const [showReport, setShowReport] = useState(false);
  /** What the last run came to: kept in the store, which outlives the page. */
  const outcome = useAutopilotStore((s) => s.runOutcome);
  /** The run ended before its last object: stopped, or cut short by the org. */
  const cutBeforeItsEnd = outcome?.stopped === true || outcome?.diedWith !== undefined;
  const run = useAutopilotStore((s) => s.run);
  /** Set once New run gave the wizard back: it takes the keyboard its button held. */
  const [startedOver, setStartedOver] = useState(false);
  /** Of a run refused for its reads of the source, their figures, said in its refusal. */
  const [refusedAtSource, setRefusedAtSource] = useState<SourceRefusal | undefined>(undefined);
  // Listen for push messages from the AutopilotHandler and update the store
  useMessageListener<BaseMessage & { payload: { graph: AutopilotGraphType } }>(
    'autopilot:schema-result',
    (msg) => {
      useAutopilotStore.getState().setGraph(msg.payload.graph);
    },
  );

  // The plan made, fitted or given back by Undo fit, and what it comes to
  // against the target.
  useMessageListener<
    BaseMessage & {
      payload: {
        plan: ExecutionPlan;
        graph: AutopilotGraphType;
        writeGate?: AutopilotPlanWriteGate;
        validationRules?: AutopilotPlanValidationRules;
        duplicateRules?: AutopilotPlanDuplicateRules;
        earlierCopies?: EarlierCopies;
        earlierRunsUnread?: EarlierRunsUnread;
        requiredInTarget?: AutopilotPlanRequiredFields;
        picklistValues?: AutopilotPlanPicklists;
        emailRelationsWithoutAddress?: number;
        emailRelationsUntied?: number;
        emailRelationsMayBeUntied?: number;
        leftToThePlatform?: Array<{ objectApiName: string; rows: number }>;
        oneLineTexts?: AutopilotOneLineTexts;
      };
    }
  >('autopilot:plan-ready', (msg) => {
    useAutopilotStore.getState().setPlan(msg.payload.plan);
    useAutopilotStore.getState().setGraph(msg.payload.graph);
    useAutopilotStore.getState().setWriteGate(msg.payload.writeGate ?? null);
    useAutopilotStore.getState().setValidationRules(msg.payload.validationRules ?? null);
    useAutopilotStore.getState().setDuplicateRules(msg.payload.duplicateRules ?? null);
    useAutopilotStore
      .getState()
      .setEarlierCopies(msg.payload.earlierCopies ?? null, msg.payload.earlierRunsUnread ?? null);
    useAutopilotStore.getState().setRequiredInTarget(msg.payload.requiredInTarget ?? null);
    useAutopilotStore.getState().setPicklistValues(msg.payload.picklistValues ?? null);
    const {
      emailRelationsWithoutAddress: withoutAddress,
      emailRelationsUntied: untied,
      emailRelationsMayBeUntied: mayBeUntied,
      leftToThePlatform,
    } = msg.payload;
    useAutopilotStore
      .getState()
      .setRowsLeftOut(
        withoutAddress || untied || mayBeUntied || leftToThePlatform
          ? { withoutAddress, untied, mayBeUntied, leftToThePlatform }
          : null,
      );
    useAutopilotStore.getState().setOneLineTexts(msg.payload.oneLineTexts ?? null);
    useAutopilotStore.getState().setStep('review');
  });

  useMessageListener<AutopilotNodeProgress>('autopilot:node-progress', applyNodeProgress);
  useMessageListener<AutopilotPauseResponse>('autopilot:pause:response', applyRunHeld);
  useMessageListener<AutopilotResumeResponse>('autopilot:resume:response', applyRunHeld);
  useMessageListener<AutopilotCompleted>('autopilot:completed', applyRunCompleted);

  // Left while its run writes, the page still learns how it went.
  useEffect(() => {
    const comeBack = followed;
    followed = undefined;
    comeBack?.();
    return () => {
      if (useAutopilotStore.getState().run) followed = followRunWhileAway();
    };
  }, []);

  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const navigate = useAppStore((s) => s.navigate);

  // Execute request — owned by the page (not the wizard) so the response/error
  // listeners survive the wizard unmounting when the view flips to execution.
  // A run goes on in the extension until it ends, and answers then: held to
  // ten minutes — the Production Guard's and the gate's questions counted in
  // them — the page went back to the review saying "Try again" while the run
  // went on writing, and a second Execute wrote every table again.
  const executeMutation = useBridgeMutation<{
    totalRecords: number;
    totalSuccessCount: number;
    totalFailureCount: number;
    totalElapsedMs: number;
    totalApiCalls: number;
  }>('autopilot:execute', {
    responseType: 'autopilot:completed',
    errorType: 'autopilot:error',
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
    runOutlivesWait: true,
  });

  /** Start execution: flip to the execution view and post `autopilot:execute`. */
  const handleExecute = useCallback((): void => {
    actStarted();
    setRefusedAtSource(undefined);
    setStartedOver(false);
    const store = useAutopilotStore.getState();
    const plan = store.plan;
    store.beginRun();
    store.setExecutionStatus('executing');
    store.setStep('executing');
    store.updateLiveStats({
      recordsProcessed: 0,
      recordsTotal: plan?.totalRecords ?? 0,
      apiCallsUsed: 0,
      apiCallsEstimated: plan?.estimatedApiCalls ?? 0,
      elapsedMs: 0,
      currentWave: plan?.waves.length ? 1 : 0,
      totalWaves: plan?.waves.length ?? 0,
    });
    // Emails and phone numbers neutralized unless the review's box was unticked.
    executeMutation.mutate({
      grappeThreshold: 0,
      // The orgs the review named: the run is refused if its plan is not theirs.
      ...(store.sourceOrgId ? { sourceOrgId: store.sourceOrgId } : {}),
      ...(store.targetOrgId ? { targetOrgId: store.targetOrgId } : {}),
      ...(store.neutralizeContactPoints === false ? { keepContactPoints: true } : {}),
      // The target's automation muted through its own bypass, as ticked there too.
      ...(store.muteAutomation ? { muteAutomation: true } : {}),
      // A checkpoint of what it writes taken first, kept as the setting says.
      ...(store.checkpointFirst ? { checkpointFirst: {} } : {}),
    });
  }, [executeMutation]);

  // The run just sent, by the id its request went out with.
  const sentRequestId = executeMutation.requestId;
  useEffect(() => {
    if (sentRequestId === null) return;
    useAutopilotStore.getState().setRun({ requestId: sentRequestId, sentAt: Date.now() });
  }, [sentRequestId]);

  // A run that died once its checkpoint was through says what became of it
  // beside its error: deleted, as it wrote nothing — its mute refused —, or
  // kept for what it wrote, the one way back this page gives a run. The
  // mutation keeps the words and the code alone; the review says it.
  useMessageListener<AutopilotRunError>('autopilot:error', (msg) => {
    if (msg.correlationId === executeMutation.requestId) {
      // A run refused for its reads of the source: its refusal says the
      // source's figures. Set before the error's code is read, which this
      // listener, subscribed first, is handed before the run's own.
      setRefusedAtSource(sourceRefusalOf(msg.payload.source));
      applyRunError(msg);
      return;
    }
    // The run of a page that was left and came back: its request was the
    // other page's, and no one but this listener waits for its answer.
    const left = useAutopilotStore.getState().run;
    if (left && msg.correlationId === left.requestId) applyLeftRunError(msg);
  });

  // Execute rejected (validation, production guard declined, execution crash):
  // surface the error back on the review step — the store keeps the wizard state.
  // A run refused because Production Guard is missing is said by its code:
  // the host words it in English, and a notification beside it said the
  // same in English.
  // A wait that ended before the run did is not a failed run: the page stays
  // on the run, which may still be writing, and says where to follow it.
  const outlivedWait = executeMutation.errorCode === RUN_OUTLIVED_WAIT;
  const executeError = outlivedWait
    ? null
    : (runRefusalWords(executeMutation.errorCode, refusedAtSource) ?? executeMutation.error);
  useEffect(() => {
    if (executeError) backToReview(executeError);
  }, [executeError]);

  /** Another run: back to the wizard, between the same two orgs. */
  const forgetRequest = executeMutation.reset;
  const handleNewRun = useCallback((): void => {
    forgetRequest();
    setRefusedAtSource(undefined);
    useGrappeStore.getState().reset();
    useAutopilotStore.getState().startOver();
    setStartedOver(true);
  }, [forgetRequest]);

  // Execute leaves with the wizard, and the focus it held fell to the page:
  // the running view takes it, announced by its heading, until what says how
  // the run ended does. A page opened on a run already under way has nothing
  // to hand on, and leaves the focus alone.
  const executionHeading = useWorkFocus<HTMLHeadingElement>(
    step === 'executing' ? 'executing' : null,
  );

  // Removed once the page is open, the selected org takes neither a run
  // between two others off the screen, nor the plan under review.
  const [opened, setOpened] = useState(false);
  if (selectedOrgId && !opened) setOpened(true);

  if ((!selectedOrgId && !opened) || orgs.length === 0) {
    return (
      <EmptyState
        module="autopilot"
        title={t('nav.autopilot')}
        description={t('moduleSummary.autopilot')}
        actionLabel={orgs.length === 0 ? t('emptyState.connectOrg') : t('autopilot.emptyState.cta')}
        onAction={() => navigate('orgs')}
      />
    );
  }

  const isWizardStep = WIZARD_STEPS.includes(step);
  const isExecutionStep = step === 'executing' || step === 'completed';

  if (showReport) {
    return (
      <div className="flex flex-col h-full" data-testid="autopilot-page">
        <div className="flex items-center gap-2 px-4 py-2 border-b border-(--sf-border)">
          <button
            className="px-3 py-1 text-xs rounded-sm bg-(--sf-bg-input) text-text-primary hover:bg-(--sf-bg-hover) transition-colors"
            onClick={() => setShowReport(false)}
            data-testid="back-from-report"
          >
            {t('common.back')}
          </button>
          <h1 tabIndex={-1} className="text-sm font-semibold text-text-primary">
            {t('autopilot.report.title')}
          </h1>
        </div>
        <div className="flex-1 overflow-y-auto">
          <ComplianceReport />
        </div>
      </div>
    );
  }

  if (isWizardStep) {
    return (
      <div className="flex flex-col h-full" data-testid="autopilot-page">
        {/* The wizard comes back only on an Execute whose request failed —
            the guard refused the run, its confirmation was declined — and
            the running view's heading, which held the keyboard, went with the
            view: the review takes the keyboard. Drawn afresh, the page has
            no failed request, and the wizard leaves the focus alone. */}
        <AutopilotWizard
          onExecute={handleExecute}
          isExecuting={executeMutation.loading}
          returnedFromRun={startedOver || executeMutation.error !== null}
        />
      </div>
    );
  }

  if (isExecutionStep) {
    return (
      <div className="flex flex-col h-full" data-testid="autopilot-page">
        {/* Header with title and optional report button. The page's heading:
            the panel's focus on a page change lands on it as Execute's does. */}
        <div className="flex items-center justify-between px-4 py-2 border-b border-(--sf-border)">
          <h1
            ref={executionHeading}
            tabIndex={-1}
            className="text-sm font-semibold text-text-primary"
          >
            {t('nav.autopilot')}
          </h1>
          {step === 'completed' && (
            <div className="flex items-center gap-2">
              <button
                className="px-3 py-1.5 text-xs font-medium rounded-sm bg-(--sf-button-bg) text-(--sf-button-fg) hover:bg-(--sf-button-hover) transition-colors"
                onClick={() => setShowReport(true)}
                data-testid="view-compliance-report"
              >
                {t('autopilot.report.title')}
              </button>
              {/* The run's end was the page's last view: another run took
                  closing the panel and opening it again. */}
              <button
                className="px-3 py-1.5 text-xs font-medium rounded-sm bg-(--sf-bg-input) text-text-primary hover:bg-(--sf-bg-hover) transition-colors"
                onClick={handleNewRun}
                data-testid="autopilot-new-run"
              >
                {t('autopilot.newRun')}
              </button>
            </div>
          )}
        </div>
        <OrgRibbon
          className="px-4 py-2 border-b border-(--sf-border)"
          source={ribbonOrg(orgs, sourceOrgId)}
          target={ribbonOrg(orgs, targetOrgId)}
        />
        {outlivedWait && step === 'executing' && executeMutation.error && (
          <p
            role="status"
            className="px-4 py-2 text-xs text-text-secondary border-b border-(--sf-border)"
            data-testid="autopilot-outlived-wait"
          >
            {executeMutation.error}
          </p>
        )}
        {/* Grappe progress panel — shown when grappe mode is active */}
        <AutopilotGrappePanel />
        {/* Split view: graph placeholder (left 60%) + control panel (right 40%) */}
        <div className="flex flex-1 overflow-hidden">
          <div
            className="w-[60%] overflow-hidden border-r border-(--sf-border)"
            data-testid="autopilot-graph-area"
          >
            <PartBoundary className="h-full w-full" data-testid="autopilot-graph-failed">
              <PartSuspense
                fallback={
                  <div
                    className="h-full w-full"
                    aria-busy="true"
                    data-testid="autopilot-graph-loading"
                  />
                }
              >
                <AutopilotGraph />
              </PartSuspense>
            </PartBoundary>
          </div>
          <div className="w-[40%] overflow-hidden">
            <ControlPanel
              runOperationId={run?.requestId ?? executeMutation.requestId}
              notWritten={cutBeforeItsEnd ? (outcome?.notWritten ?? []) : undefined}
              diedWith={outcome?.diedWith}
              cutShort={outcome?.cutShort}
              takeBack={outcome?.takeBack}
              deleteInOrg={outcome?.deleteInOrg}
              leftByStop={cutBeforeItsEnd ? outcome?.leftByStop : undefined}
              emailsHeldForTheirTask={cutBeforeItsEnd ? outcome?.emailsHeldForTheirTask : undefined}
              mutedAutomation={outcome?.mutedAutomation}
              cutSinceFit={outcome?.cutSinceFit}
              failureCount={outcome?.totalFailureCount}
              shortTexts={outcome?.shortTexts}
              namesInTexts={outcome?.namesInTexts}
              heldInKeys={outcome?.heldInKeys}
              textsCut={outcome?.textsCut}
              encryptedFieldsLeftOut={outcome?.encryptedFieldsLeftOut}
              runStatus={outcome?.status}
              lookupsNotFilled={outcome?.lookupsNotFilled}
              statusesNotApplied={outcome?.statusesNotApplied}
              statusesGivenShort={outcome?.statusesGivenShort}
              smallerCalls={outcome?.smallerCalls}
              duplicateRules={outcome?.duplicateRules}
              contactPoints={outcome?.contactPoints}
              directRelations={outcome?.directRelations}
              linkedWithout={outcome?.linkedWithout}
              valuesSetSince={outcome?.valuesSetSince}
            />
          </div>
        </div>
      </div>
    );
  }

  return null;
};
