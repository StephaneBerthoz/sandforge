import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AutopilotFitMode,
  AutopilotFitReport,
  AutopilotGraph,
  AutopilotObjectListing,
  AutopilotPlanWriteGate,
  ComplianceFrameworkType,
  ExecutionPlan,
} from '@sandforge/shared';
import { AUTOPILOT_COUNTS_PER_REQUEST, orgDisplayName } from '@sandforge/shared';
import { SeedWizard } from '../../Seed/SeedWizard';
import type { WizardStep } from '../../Seed/SeedWizard';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { startInMode } from '../../../stores/useAnonymizationModeStore';
import type { AutopilotStep } from '../../../stores/useAutopilotStore';
import { useBridgeMutation } from '../../../hooks/useBridgeMutation';
import { ErrorBanner } from '../../../components/ui/ErrorBanner';
import { OrgRibbon } from '../../../components/ui/OrgRibbon';
import { ribbonOrg } from '../../../components/ui/ribbonOrg';
import { PageHeader } from '../../../components/ui/PageHeader';
import { Step1Connect } from './Step1_Connect';
import { Step2Objects, pickableInTarget } from './Step2_Objects';
import { Step4Review } from './Step4_Review';
import { ModuleHowTo } from '../../../components/ui/ModuleHowTo';
import { useRefusalText } from '../../../hooks/useRefusalText';

/**
 * Steps definition for the Autopilot wizard: three. The compliance framework
 * had a step of its own between the objects and the review, whose default
 * copied every email and phone number as read; the review now neutralizes
 * those unless unticked, and keeps the framework behind a disclosure.
 *
 * Titles alone: each step's body opens on its description, which the
 * sidebar repeated under the title, both cut short in its narrow column.
 */
const AUTOPILOT_STEPS: WizardStep[] = [
  { id: 'connect', labelKey: 'autopilot.step1.title' },
  { id: 'objects', labelKey: 'autopilot.step2.title' },
  { id: 'review', labelKey: 'autopilot.step4.title' },
];

/** Wizard step ids in navigation order (subset of {@link AutopilotStep}). */
const WIZARD_STEP_IDS = [
  'connect',
  'objects',
  'review',
] as const satisfies readonly AutopilotStep[];

/** Payload of the `autopilot:objects-listed` bridge response. */
interface ObjectsListedPayload {
  readonly objects: AutopilotObjectListing[];
}

/** Payload of the `autopilot:objects-counted` bridge response. */
interface ObjectsCountedPayload {
  readonly counts: Record<string, number>;
}

/** Payload of the `autopilot:schema-result` bridge response. */
interface SchemaResultPayload {
  readonly graph: AutopilotGraph;
}

/** Payload of the `autopilot:plan-ready` bridge response. */
interface PlanReadyPayload {
  readonly plan: ExecutionPlan;
  readonly graph: AutopilotGraph;
  readonly writeGate?: AutopilotPlanWriteGate;
  /** What a fit came to when it fitted nothing. */
  readonly fitNotApplied?: AutopilotFitReport;
}

/**
 * How long a fit may take: it reads every selected object's lookups, two
 * thousand records a request, then the parents of those kept. A client
 * sandbox's 33 000 accounts and contacts took some twenty requests.
 */
const FIT_TIMEOUT_MS = 600_000;

/** Available object info for selection. */
export interface AutopilotObjectInfo {
  /** Object API name */
  readonly apiName: string;
  /** Object label */
  readonly label: string;
  /** Records the source holds, once the object is picked and counted. */
  readonly recordCount?: number;
  /** Set once its records were asked for: counted, being counted, or not countable. */
  readonly countAsked?: true;
  /** Set when the target does not have the object: shown, and not to be picked. */
  readonly missingInTarget?: true;
  /** Set when the target's user may not create its records: shown, and not to be picked. */
  readonly notCreateableInTarget?: true;
}

/** AutopilotWizard component props. */
export interface AutopilotWizardProps {
  /** Start autopilot execution (owned by the page so it survives wizard unmount). */
  readonly onExecute: () => void;
  /** Whether the execute request is in flight. */
  readonly isExecuting: boolean;
  /**
   * Whether the page brings the wizard back from the running view, the run
   * not started: the review takes the keyboard the view held.
   */
  readonly returnedFromRun?: boolean;
}

/**
 * AutopilotWizard — 3-step wizard wired to the real autopilot bridge flow:
 * list-objects (step 1→2), with count-objects for the objects picked →
 * scan-schema on the selection, then generate-plan (step 2→3), again when
 * the review picks another framework → execute (delegated to the page via
 * {@link AutopilotWizardProps.onExecute}).
 *
 * The object step used to be filled by a scan with nothing selected, which
 * described every object of the org and counted every table before the user
 * had picked one: hundreds of calls on a client sandbox of some six hundred
 * and seventy custom objects. It lists the objects from the two orgs' global
 * describes now, marks those the target does not have and lets none of them
 * be picked, counts each object once it is picked by itself — and a page of
 * the objects shown when asked, never all that "select all" picks — and
 * scans only what was picked.
 */
export const AutopilotWizard: React.FC<AutopilotWizardProps> = ({
  onExecute,
  isExecuting,
  returnedFromRun = false,
}) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);

  const step = useAutopilotStore((s) => s.step);
  const sourceOrgId = useAutopilotStore((s) => s.sourceOrgId);
  const targetOrgId = useAutopilotStore((s) => s.targetOrgId);
  const selectedObjects = useAutopilotStore((s) => s.selectedObjects);
  const objectListing = useAutopilotStore((s) => s.objectListing);
  const objectCounts = useAutopilotStore((s) => s.objectCounts);
  const complianceFramework = useAutopilotStore((s) => s.complianceFramework);
  const neutralizeContactPoints = useAutopilotStore((s) => s.neutralizeContactPoints);
  const muteAutomation = useAutopilotStore((s) => s.muteAutomation);
  const checkpointFirst = useAutopilotStore((s) => s.checkpointFirst);
  const writeGate = useAutopilotStore((s) => s.writeGate);
  const targetOrg = orgs.find((o) => o.id === targetOrgId);
  const graph = useAutopilotStore((s) => s.graph);
  const plan = useAutopilotStore((s) => s.plan);
  const errors = useAutopilotStore((s) => s.errors);

  const listMutation = useBridgeMutation<ObjectsListedPayload>('autopilot:list-objects', {
    responseType: 'autopilot:objects-listed',
    errorType: 'autopilot:error',
    timeoutMs: 60_000,
  });
  const countMutation = useBridgeMutation<ObjectsCountedPayload>('autopilot:count-objects', {
    responseType: 'autopilot:objects-counted',
    errorType: 'autopilot:error',
    timeoutMs: 60_000,
  });
  const scanMutation = useBridgeMutation<SchemaResultPayload>('autopilot:scan-schema', {
    responseType: 'autopilot:schema-result',
    errorType: 'autopilot:error',
    // Schema describes on large orgs can take well over the 30 s default.
    timeoutMs: 120_000,
  });
  const planMutation = useBridgeMutation<PlanReadyPayload>('autopilot:generate-plan', {
    responseType: 'autopilot:plan-ready',
    errorType: 'autopilot:error',
    timeoutMs: 60_000,
  });
  // Fit to storage, and Undo fit: each answered by the plan the review then
  // holds, which the page's listener keeps.
  const fitMutation = useBridgeMutation<PlanReadyPayload>('autopilot:fit-plan', {
    responseType: 'autopilot:plan-ready',
    errorType: 'autopilot:error',
    timeoutMs: FIT_TIMEOUT_MS,
  });
  const undoMutation = useBridgeMutation<PlanReadyPayload>('autopilot:fit-undo', {
    responseType: 'autopilot:plan-ready',
    errorType: 'autopilot:error',
    timeoutMs: 60_000,
  });

  const currentStep = Math.max(
    0,
    WIZARD_STEP_IDS.indexOf(step as (typeof WIZARD_STEP_IDS)[number]),
  );

  /*
   * The objects whose records the step counts: each one picked by itself, and
   * those the user asks for with the count of the objects shown, at most a
   * page of them a click. Never what "select all" picks: on a sandbox of some
   * six hundred and seventy objects, the box set every one of them counting,
   * fifty at a time, until the whole org had been counted. The scan counts
   * what the plan copies all the same.
   */
  const [countWanted, setCountWanted] = useState<ReadonlySet<string>>(() => new Set());

  // Listing → the object step. Nothing is picked for the user: picked whole,
  // an org's every object made a plan of all of it. What was picked before
  // going back stays picked where the new listing still offers it, and the
  // target has it.
  useEffect(() => {
    const data = listMutation.data;
    if (!data) return;
    const store = useAutopilotStore.getState();
    const listed = new Set(data.objects.filter(pickableInTarget).map((o) => o.apiName));
    store.setObjectListing(data.objects);
    store.setSelectedObjects(store.selectedObjects.filter((name) => listed.has(name)));
    setCountWanted((wanted) => new Set([...wanted].filter((name) => listed.has(name))));
    store.setStep('objects');
  }, [listMutation.data]);

  // The objects wanted are counted a page at a time, each once per listing:
  // an object the org would not count is not asked about again.
  const askedCounts = useRef(new Set<string>());
  useEffect(() => {
    askedCounts.current = new Set();
  }, [objectListing]);
  const countLoading = countMutation.loading;
  const countObjects = countMutation.mutate;
  useEffect(() => {
    if (step !== 'objects' || !sourceOrgId || countLoading) return;
    const unknown = [...countWanted]
      .filter((name) => objectCounts[name] === undefined && !askedCounts.current.has(name))
      .slice(0, AUTOPILOT_COUNTS_PER_REQUEST);
    if (unknown.length === 0) return;
    for (const name of unknown) askedCounts.current.add(name);
    countObjects({ sourceOrgId, objectApiNames: unknown });
  }, [step, sourceOrgId, countWanted, objectCounts, countLoading, countObjects]);
  useEffect(() => {
    const data = countMutation.data;
    if (data) useAutopilotStore.getState().addObjectCounts(data.counts);
  }, [countMutation.data]);
  // A count that failed leaves its objects uncounted and free to be asked
  // again: held as asked, the next click on them counted nothing.
  const countError = countMutation.error;
  useEffect(() => {
    if (!countError) return;
    const counted = useAutopilotStore.getState().objectCounts;
    askedCounts.current = new Set(
      [...askedCounts.current].filter((name) => counted[name] !== undefined),
    );
    setCountWanted((wanted) => new Set([...wanted].filter((name) => counted[name] !== undefined)));
  }, [countError]);

  /**
   * The plan of the scanned selection, for a framework. Its records per
   * object are the extension's to bound, by the setting it read as it
   * scanned: a `maxRecordsPerObject: 0` sent here was read by nothing.
   */
  const askPlan = planMutation.mutate;
  const requestPlan = useCallback(
    (framework: ComplianceFrameworkType) =>
      askPlan({
        complianceFramework: framework,
        objectFilters: {},
        overrides: [],
      }),
    [askPlan],
  );

  // Scan of the selection → its plan, for the framework chosen so far (none
  // unless the review picked one): the review step shows the plan's numbers.
  // Asked once per scan answer, whatever else re-renders the wizard. Until it
  // is asked, the scan's answer counts as pending: drawn once with nothing
  // under way between the two, Next turned available under the keyboard, and
  // the wizard took the focus off it.
  const [plannedScan, setPlannedScan] = useState<SchemaResultPayload | null>(null);
  /** Whether the user picked a framework on the review: the mode's default does not replace it. */
  const frameworkPicked = useRef(false);
  const planOwed = scanMutation.data !== null && scanMutation.data !== plannedScan;
  useEffect(() => {
    const data = scanMutation.data;
    if (!data || plannedScan === data) return;
    setPlannedScan(data);
    const store = useAutopilotStore.getState();
    store.setGraph(data.graph);
    // In the mode `everything` — the setting, or the answer to the question
    // it asks while unset — a plan no framework was picked for anonymizes
    // every personal field.
    startInMode((mode) => {
      const now = useAutopilotStore.getState();
      if (mode === 'everything' && !frameworkPicked.current && now.complianceFramework === 'none') {
        now.setComplianceFramework('every_personal_field');
      }
      requestPlan(useAutopilotStore.getState().complianceFramework);
    });
  }, [scanMutation.data, plannedScan, requestPlan]);

  /**
   * Fit the plan to what the target has left, as asked: the run's mute and
   * its checkpoint as the review sets them count in what fits.
   */
  const askFit = fitMutation.mutate;
  const handleFit = useCallback(
    (mode: AutopilotFitMode) =>
      askFit({
        mode,
        ...(muteAutomation ? { muteAutomation: true } : {}),
        ...(checkpointFirst ? { checkpointFirst: {} } : {}),
      }),
    [askFit, muteAutomation, checkpointFirst],
  );
  const askUndo = undoMutation.mutate;
  const forgetFit = fitMutation.reset;
  const forgetUndo = undoMutation.reset;
  /** What the last fit or undo answered is no longer said. */
  const resetFit = useCallback(() => {
    forgetFit();
    forgetUndo();
  }, [forgetFit, forgetUndo]);
  const handleUndo = useCallback(() => {
    resetFit();
    askUndo();
  }, [askUndo, resetFit]);

  /** Another framework on the review: the plan is built again for it. */
  const handleFrameworkChange = useCallback(
    (framework: ComplianceFrameworkType) => {
      frameworkPicked.current = true;
      useAutopilotStore.getState().setComplianceFramework(framework);
      requestPlan(framework);
    },
    [requestPlan],
  );

  // Plan response → sync the store and land on the review step.
  useEffect(() => {
    const data = planMutation.data;
    if (!data) return;
    const store = useAutopilotStore.getState();
    store.setPlan(data.plan);
    store.setGraph(data.graph);
    store.setStep('review');
  }, [planMutation.data]);

  const availableObjects: AutopilotObjectInfo[] =
    objectListing?.map((o) => ({
      apiName: o.apiName,
      label: o.label,
      ...(objectCounts[o.apiName] !== undefined ? { recordCount: objectCounts[o.apiName] } : {}),
      ...(countWanted.has(o.apiName) ? { countAsked: true as const } : {}),
      ...(o.missingInTarget ? { missingInTarget: true as const } : {}),
      ...(o.notCreateableInTarget ? { notCreateableInTarget: true as const } : {}),
    })) ?? [];

  const selectable = availableObjects.filter(pickableInTarget).length;
  const selectAll = selectable > 0 && selectedObjects.length === selectable;

  const handleToggleObject = useCallback((apiName: string) => {
    const store = useAutopilotStore.getState();
    const listed = store.objectListing?.find((o) => o.apiName === apiName);
    if (listed && !pickableInTarget(listed)) return;
    const picking = !store.selectedObjects.includes(apiName);
    store.toggleObject(apiName);
    if (picking) setCountWanted((wanted) => new Set(wanted).add(apiName));
  }, []);

  const handleToggleAll = useCallback(() => {
    const store = useAutopilotStore.getState();
    const allNames = (store.objectListing ?? []).filter(pickableInTarget).map((o) => o.apiName);
    const allSelected = allNames.length > 0 && store.selectedObjects.length === allNames.length;
    store.setSelectedObjects(allSelected ? [] : allNames);
  }, []);

  // A page of the objects shown, counted on demand.
  const handleCountShown = useCallback((apiNames: string[]) => {
    setCountWanted((wanted) => {
      const next = new Set(wanted);
      for (const name of apiNames.slice(0, AUTOPILOT_COUNTS_PER_REQUEST)) next.add(name);
      return next;
    });
  }, []);

  const fitPending = fitMutation.loading || undoMutation.loading;
  const isPending =
    listMutation.loading || scanMutation.loading || planMutation.loading || planOwed || fitPending;

  const handleStepChange = useCallback(
    (next: number) => {
      // The step under way is of the orgs and the objects as they were sent.
      if (isPending) return;
      const store = useAutopilotStore.getState();
      if (next < currentStep) {
        // Free backward navigation — state lives in the store and survives it.
        store.setStep(WIZARD_STEP_IDS[next]);
        return;
      }
      if (next !== currentStep + 1) return;
      if (!sourceOrgId || !targetOrgId) return;
      if (currentStep === 0) {
        listMutation.mutate({ sourceOrgId, targetOrgId, includeStandardObjects: true });
      } else if (currentStep === 1) {
        // The plan is built from the objects picked and the parents their
        // records name: the scan starts from the selection, never the org.
        scanMutation.mutate({
          sourceOrgId,
          targetOrgId,
          selectedObjects: store.selectedObjects,
          includeStandardObjects: true,
        });
      }
    },
    [currentStep, isPending, sourceOrgId, targetOrgId, listMutation, scanMutation],
  );

  const canGoNext = (): boolean => {
    switch (currentStep) {
      case 0:
        return !!sourceOrgId && !!targetOrgId && sourceOrgId !== targetOrgId && !isPending;
      case 1:
        return selectedObjects.length > 0 && !isPending;
      case 2:
        return !isExecuting && !isPending;
      default:
        return true;
    }
  };

  /** Review-step stats: real plan numbers when available, scan fallback otherwise. */
  const totalRecords =
    plan?.totalRecords ??
    (graph?.nodes ?? [])
      .filter((n) => selectedObjects.includes(n.objectApiName))
      .reduce((sum, n) => sum + n.recordCount, 0);
  const estimatedApiCalls = plan?.estimatedApiCalls ?? 0;
  const estimatedDurationMin = Math.ceil((plan?.estimatedDurationSec ?? 0) / 60);
  const lastError = errors.length > 0 ? errors[errors.length - 1] : null;
  const reviewError = useRefusalText(planMutation.error ?? lastError);

  return (
    <div
      className="flex flex-col gap-(--sf-space-4) p-(--sf-space-4)"
      data-testid="autopilot-wizard"
    >
      {/* The page's heading, as every module has one: the panel hands it the
          focus when it moves to Autopilot. */}
      <PageHeader
        title={t('autopilot.title')}
        subtitle={t('moduleSummary.autopilot')}
        icon="rocket"
      />
      {/* Past the first step, whose pickers name them, the two orgs stay said. */}
      {currentStep > 0 && (
        <OrgRibbon source={ribbonOrg(orgs, sourceOrgId)} target={ribbonOrg(orgs, targetOrgId)} />
      )}
      <ModuleHowTo module="autopilot" pastFirstStep={currentStep > 0} />

      <SeedWizard
        steps={AUTOPILOT_STEPS}
        currentStep={currentStep}
        onStepChange={handleStepChange}
        canGoNext={canGoNext()}
        canGoBack={!isPending}
        // The steps' own buttons go back as Back does: left open during a scan,
        // they gave the pickers back, and the review then named an org the
        // plan was not made for.
        canRevisitSteps={!isPending}
        isFinished={isExecuting}
        onFinish={onExecute}
        // The review draws its own Back and Copy into the target: the
        // wizard's Confirm under it started the same run.
        stepOwnsFooter={currentStep === 2}
        focusStepOnMount={returnedFromRun}
      >
        {currentStep === 0 && (
          <>
            <Step1Connect
              orgs={orgs}
              sourceOrgId={sourceOrgId ?? ''}
              targetOrgId={targetOrgId ?? ''}
              onSourceSelect={(id) => useAutopilotStore.getState().setSourceOrg(id)}
              onTargetSelect={(id) => useAutopilotStore.getState().setTargetOrg(id)}
            />
            {/* A status, here and below: Next waits on the listing, the scan
                or the plan, and nothing else tells a screen reader why. */}
            {listMutation.loading && (
              <p
                role="status"
                className="text-xs text-text-secondary"
                data-testid="autopilot-scan-loading"
              >
                {t('autopilot.status.listing')}
              </p>
            )}
            {listMutation.error && (
              <ErrorBanner
                message={listMutation.error}
                code={listMutation.errorCode}
                data-testid="autopilot-scan-error"
              />
            )}
          </>
        )}
        {currentStep === 1 && (
          <>
            <Step2Objects
              availableObjects={availableObjects}
              selectedObjects={selectedObjects}
              selectAll={selectAll}
              onToggleObject={handleToggleObject}
              onToggleAll={handleToggleAll}
              onCountShown={handleCountShown}
              counting={countLoading}
              targetOrg={orgDisplayName(targetOrg, targetOrgId ?? '')}
            />
            {countError && (
              <ErrorBanner
                message={countError}
                code={countMutation.errorCode}
                data-testid="autopilot-count-error"
              />
            )}
            {scanMutation.loading && (
              <p
                role="status"
                className="text-xs text-text-secondary"
                data-testid="autopilot-scan-loading"
              >
                {t('autopilot.status.scanning')}
              </p>
            )}
            {scanMutation.error && (
              <ErrorBanner
                message={scanMutation.error}
                code={scanMutation.errorCode}
                data-testid="autopilot-scan-error"
              />
            )}
            {planMutation.loading && (
              <p
                role="status"
                className="text-xs text-text-secondary"
                data-testid="autopilot-plan-loading"
              >
                {t('autopilot.status.planning')}
              </p>
            )}
            {planMutation.error && (
              <ErrorBanner
                message={planMutation.error}
                code={planMutation.errorCode}
                data-testid="autopilot-plan-error"
              />
            )}
          </>
        )}
        {currentStep === 2 && (
          <Step4Review
            targetOrgId={targetOrgId ?? ''}
            selectedObjects={selectedObjects}
            totalRecords={totalRecords}
            estimatedApiCalls={estimatedApiCalls}
            estimatedDurationMin={estimatedDurationMin}
            waves={plan?.waves.length ?? 0}
            piiFields={plan?.anonymizationSummary.totalPiiFields ?? 0}
            anonymizedFields={plan?.anonymizationSummary.totalFieldsToAnonymize ?? 0}
            complianceFramework={complianceFramework}
            onFrameworkChange={handleFrameworkChange}
            neutralizeContactPoints={neutralizeContactPoints}
            onNeutralizeChange={(on) => useAutopilotStore.getState().setNeutralizeContactPoints(on)}
            mute={{
              checked: muteAutomation,
              onChange: (mute) => useAutopilotStore.getState().setMuteAutomation(mute),
              org: orgDisplayName(targetOrg, targetOrgId ?? ''),
            }}
            planning={planMutation.loading}
            isExecuting={isExecuting}
            error={reviewError}
            scope={plan?.scope}
            notCovered={plan?.anonymizationSummary.notCovered}
            copiedCheckboxes={plan?.anonymizationSummary.copiedCheckboxes}
            personObjects={plan?.anonymizationSummary.personObjects}
            orgClassification={plan?.anonymizationSummary.orgClassification}
            fit={{
              writeGate,
              ...(plan?.scope?.fitted ? { fitted: plan.scope.fitted } : {}),
              notApplied: fitMutation.data?.fitNotApplied ?? null,
              muted: muteAutomation,
              fitting: fitMutation.loading,
              undoing: undoMutation.loading,
              error: fitMutation.error ?? undoMutation.error,
              onFit: handleFit,
              onUndo: handleUndo,
              onOpen: resetFit,
            }}
            onExecute={onExecute}
            onBack={() => handleStepChange(1)}
            canGoBack={!isPending}
          />
        )}
      </SeedWizard>
    </div>
  );
};
