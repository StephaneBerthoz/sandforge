import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  OperationObjectUnderWay,
  QuickSyncPreview,
  RunCheckpointInfo,
  SyncErrorResponse,
  SyncExecutionResult,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../../hooks/useBridgeMutation';
import { WRITE_RUN_TIMEOUT_MS } from '../../../hooks/writeRunTimeout';
import { useWebviewPersistedState } from '../../../hooks/useWebviewPersistedState';
import { useLatestRef } from '../../../hooks/useLatestRef';
import { useOperationProgress } from '../../../hooks/useOperationProgress';
import { useMessageListener } from '../../../hooks/useMessageBus';
import { useStoppedRunCheckpoint } from '../../../hooks/useStoppedRunCheckpoint';
import { useStoppedSyncRun } from '../useStoppedSyncRun';

/** Step in the Quick Sync 3-screen flow. */
export type QuickSyncStep = 'orgs' | 'objects' | 'preview' | 'executing' | 'results';

/** Central state for the Quick Sync flow. */
export interface QuickSyncFlowState {
  /** Current step in the flow. */
  step: QuickSyncStep;
  /** Source org identifier. */
  sourceOrgId: string;
  /** Target org identifier. */
  targetOrgId: string;
  /** Objects explicitly selected by the user. */
  selectedObjects: string[];
  /** Auto-detected parent objects via relationship detection. */
  parentObjects: string[];
  /** Preview data from the backend; null until this pick's own is read. */
  preview: QuickSyncPreview | null;
  /** Whether the estimate of what is picked is being read. */
  previewLoading: boolean;
  /** Execution result after sync completes. */
  result: SyncExecutionResult | null;
  /** Whether sync is currently executing. */
  isExecuting: boolean;
  /**
   * Whether a run was under way when the page that sent it closed: it goes on
   * in the extension, and this page hears no end of it.
   */
  leftRunning: boolean;
  /**
   * The id the extension runs the sync under once it has been sent, for its
   * Pause and Cancel; null while the run is prepared, and once it is over.
   */
  runOperationId: string | null;
  /**
   * The object the run is at and how many of its records went, as the run
   * says them; undefined until its first object begins, and once it is over.
   */
  underWay: OperationObjectUnderWay | undefined;
  /** Error message if any step failed. */
  error: string | null;
  /**
   * The code the error came with, which the flow words a refusal by: the
   * gate's refusals offered Simulate and filters Quick Sync does not have.
   * Null for an error with none.
   */
  errorCode: string | null;
  /**
   * Whether the run mutes the target's automation through its own bypass, as
   * the box beside Go is left: off unless ticked, and not kept across a
   * reload, as nothing of a run under way is.
   */
  muteAutomation: boolean;
  /**
   * Whether the run takes a checkpoint of what it writes before its first
   * write, as its box beside Go is left: off unless ticked, and not kept
   * across a reload either.
   */
  checkpointFirst: boolean;
  /** What became of the checkpoint the last run took first, when its error says. */
  stoppedCheckpoint: RunCheckpointInfo | undefined;
  /** What the last run had done when an error ended it, once it had written into the target picked. */
  stoppedRun: SyncExecutionResult | undefined;
  /**
   * The operation id of the last run when the network cut it once it had
   * written into the target picked: Go would insert its first records again.
   * Null for any other end.
   */
  cutRunId: string | null;
}

/** Draft state persisted across webview reloads. */
interface QuickSyncDraft {
  sourceOrgId: string;
  targetOrgId: string;
  selectedObjects: string[];
  parentObjects: string[];
}

/** Return type for the useQuickSyncFlow hook. */
export interface QuickSyncFlowActions {
  /** Current flow state. */
  state: QuickSyncFlowState;
  /** Set the source org; another source than the one set empties the objects picked. */
  setSourceOrg: (orgId: string) => void;
  /** Set the target org. */
  setTargetOrg: (orgId: string) => void;
  /** Add an object to the selection. */
  addObject: (apiName: string) => void;
  /** Remove an object from the selection. */
  removeObject: (apiName: string) => void;
  /** Add a parent object dependency. */
  addParentObject: (apiName: string) => void;
  /** Back to the orgs step, the orgs and the objects picked kept. */
  goToOrgs: () => void;
  /** Navigate to the objects step. */
  goToObjects: () => void;
  /** Navigate to the preview step and fetch preview data. */
  goToPreview: () => void;
  /** Tick or untick the box that mutes the target's automation for the run. */
  setMuteAutomation: (mute: boolean) => void;
  /** Tick or untick the box that takes a checkpoint before the run's first write. */
  setCheckpointFirst: (first: boolean) => void;
  /** Execute the Quick Sync. */
  execute: () => void;
  /** Reset all state to initial. */
  reset: () => void;
  /** Whether navigation to objects step is allowed. */
  canGoToObjects: boolean;
  /** Whether navigation to preview step is allowed. */
  canGoToPreview: boolean;
}

const INITIAL_DRAFT: QuickSyncDraft = {
  sourceOrgId: '',
  targetOrgId: '',
  selectedObjects: [],
  parentObjects: [],
};

/**
 * Central state management hook for the Quick Sync 3-screen flow.
 *
 * Manages org selection, object picking, preview fetching, execution,
 * and persists draft state across webview reloads.
 */
export function useQuickSyncFlow(): QuickSyncFlowActions {
  const [draft, setDraft] = useWebviewPersistedState<QuickSyncDraft>(
    'quickSyncDraft',
    INITIAL_DRAFT,
  );
  const [step, setStep] = useWebviewPersistedState<QuickSyncStep>('quickSyncStep', 'orgs');
  const [preview, setPreview] = useWebviewPersistedState<QuickSyncPreview | null>(
    'quickSyncPreview',
    null,
  );
  const [result, setResult] = useWebviewPersistedState<SyncExecutionResult | null>(
    'quickSyncResult',
    null,
  );
  /**
   * Transient execution state is deliberately NOT persisted: restoring
   * `isExecuting=true` (or a stale error) after a webview reload revived a
   * permanent spinner on the preview screen while no operation was running.
   */
  const [isExecuting, setIsExecuting] = useState(false);
  const [error, setErrorValue] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  /** The error, and the code it came with: none for one of the flow's own, or a clear. */
  const setError = useCallback((message: string | null, code: string | null = null) => {
    setErrorValue(message);
    setErrorCode(message === null ? null : code);
  }, []);
  const [muteAutomation, setMuteAutomation] = useState(false);
  const [checkpointFirst, setCheckpointFirst] = useState(false);
  /** The boxes as Go found them: the run is sent once its configuration is prepared. */
  const muteAsked = useRef(false);
  const checkpointAsked = useRef(false);

  const [leftRunning, setLeftRunning] = useState(false);

  /**
   * A persisted `executing` step is of a page closed while its run was under
   * way: its progress is gone from here (`isExecuting` is intentionally not
   * persisted), so the flow starts at its initial step instead of a dead
   * execution screen, and says that the run may still be writing. It said
   * nothing, and the same run started again inserted its records twice. An
   * estimate that was still being read goes back to the objects, whose Next
   * asks for it again.
   */
  // Mount-only: reacting to later `step` changes would cancel live runs, so
  // the restored step is read through a ref instead of a dependency.
  const buryDeadStep = useLatestRef(() => {
    if (step === 'executing') {
      setStep('orgs');
      setLeftRunning(true);
    } else if (step === 'preview' && preview === null) {
      setStep('objects');
    }
  });
  useEffect(() => {
    buryDeadStep.current();
  }, [buryDeadStep]);

  const previewMutation = useBridgeMutation<{ preview: QuickSyncPreview }>('quicksync:preview');
  // `quicksync:execute` prepares the run: the extension auto-maps fields and
  // answers with a full SyncConfig. The actual execution is delegated to the
  // existing SyncOpsHandler flow by relaying that config to `sync:execute`.
  const prepareMutation = useBridgeMutation<{
    syncConfig: Record<string, unknown>;
    objectCount: number;
  }>('quicksync:execute');
  const syncMutation = useBridgeMutation<SyncExecutionResult>('sync:execute', {
    // A bulk write runs past the 30 s default on real volumes, and a paused
    // run waits on a person; operation:progress keeps flowing meanwhile.
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
  });
  const stoppedCheckpoint = useStoppedRunCheckpoint('sync:error', syncMutation.requestId);
  const stoppedRun = useStoppedSyncRun(syncMutation.requestId);
  /** The target the last run was sent for: another one picked since has no checkpoint of it. */
  const [ranInto, setRanInto] = useState<string | null>(null);
  const stillInto = ranInto === null || ranInto === draft.targetOrgId;
  /** The run its error says was cut after it wrote. */
  const [cutRun, setCutRun] = useState<string | null>(null);
  useMessageListener<SyncErrorResponse>('sync:error', (message) => {
    const runId = syncMutation.requestId;
    if (runId === null || message.correlationId !== runId) return;
    if (message.payload?.wroteBeforeCut === true) setCutRun(runId);
  });

  // Sync preview mutation response into state (handler wraps it in { preview })
  useEffect(() => {
    if (previewMutation.data) {
      setPreview(previewMutation.data.preview);
    }
    if (previewMutation.error) {
      setError(previewMutation.error, previewMutation.errorCode ?? null);
    }
  }, [
    previewMutation.data,
    previewMutation.error,
    previewMutation.errorCode,
    setPreview,
    setError,
  ]);

  // Keep the latest sync mutate in a ref: `useBridgeMutation`'s mutate is not
  // guaranteed stable, and the relay effect must fire only when the prepared
  // config arrives — not on every render.
  const syncMutateRef = useRef(syncMutation.mutate);
  syncMutateRef.current = syncMutation.mutate;

  // Relay the prepared SyncConfig to the real execution flow
  useEffect(() => {
    if (prepareMutation.data) {
      syncMutateRef.current({
        config: prepareMutation.data.syncConfig,
        ...(muteAsked.current ? { muteAutomation: true } : {}),
        ...(checkpointAsked.current ? { checkpointFirst: {} } : {}),
      });
    }
  }, [prepareMutation.data]);

  // Prepare-step failures surface on quicksync:error. Back on the preview,
  // which holds Go: `executing` is kept for a run under way.
  useEffect(() => {
    if (prepareMutation.error) {
      setError(prepareMutation.error, prepareMutation.errorCode ?? null);
      setIsExecuting(false);
      setStep('preview');
    }
  }, [prepareMutation.error, prepareMutation.errorCode, setError, setIsExecuting, setStep]);

  // Sync execution mutation response into state
  useEffect(() => {
    if (syncMutation.data) {
      setResult(syncMutation.data);
      setIsExecuting(false);
      setStep('results');
    }
    if (syncMutation.error) {
      setError(syncMutation.error, syncMutation.errorCode ?? null);
      setIsExecuting(false);
      setStep('preview');
    }
  }, [
    syncMutation.data,
    syncMutation.error,
    syncMutation.errorCode,
    setResult,
    setIsExecuting,
    setStep,
    setError,
  ]);

  /*
   * The objects picked are the source's: another source empties them, and
   * the same one picked again keeps them. Back on the objects step used to
   * reset the whole flow, so going back to change the target lost the orgs
   * and every object picked.
   */
  const setSourceOrg = useCallback(
    (orgId: string) => {
      setDraft(
        orgId === draft.sourceOrgId
          ? { ...draft, sourceOrgId: orgId }
          : { ...draft, sourceOrgId: orgId, selectedObjects: [], parentObjects: [] },
      );
      setError(null);
    },
    [draft, setDraft, setError],
  );

  const setTargetOrg = useCallback(
    (orgId: string) => {
      setDraft({ ...draft, targetOrgId: orgId });
      setError(null);
    },
    [draft, setDraft, setError],
  );

  const addObject = useCallback(
    (apiName: string) => {
      if (!draft.selectedObjects.includes(apiName)) {
        setDraft({ ...draft, selectedObjects: [...draft.selectedObjects, apiName] });
      }
    },
    [draft, setDraft],
  );

  const removeObject = useCallback(
    (apiName: string) => {
      setDraft({
        ...draft,
        selectedObjects: draft.selectedObjects.filter((o) => o !== apiName),
        parentObjects: draft.parentObjects.filter((o) => o !== apiName),
      });
    },
    [draft, setDraft],
  );

  const addParentObject = useCallback(
    (apiName: string) => {
      if (!draft.parentObjects.includes(apiName) && !draft.selectedObjects.includes(apiName)) {
        setDraft({
          ...draft,
          parentObjects: [...draft.parentObjects, apiName],
          selectedObjects: [...draft.selectedObjects, apiName],
        });
      }
    },
    [draft, setDraft],
  );

  const canGoToObjects =
    draft.sourceOrgId !== '' && draft.targetOrgId !== '' && draft.sourceOrgId !== draft.targetOrgId;
  const canGoToPreview = draft.selectedObjects.length > 0;

  const goToOrgs = useCallback(() => {
    setStep('orgs');
    setError(null);
  }, [setStep, setError]);

  const goToObjects = useCallback(() => {
    if (canGoToObjects) {
      setStep('objects');
      setError(null);
    }
  }, [canGoToObjects, setStep, setError]);

  const goToPreview = useCallback(() => {
    if (canGoToPreview) {
      // The estimate held is of the last pick: its figures stood over the new
      // one until its own came, and for good when they could not be read.
      setPreview(null);
      previewMutation.mutate({
        sourceOrgId: draft.sourceOrgId,
        targetOrgId: draft.targetOrgId,
        selectedObjects: draft.selectedObjects,
        parentObjects: draft.parentObjects,
      });
      setStep('preview');
      setError(null);
    }
  }, [canGoToPreview, draft, previewMutation, setPreview, setStep, setError]);

  const execute = useCallback(() => {
    muteAsked.current = muteAutomation;
    checkpointAsked.current = checkpointFirst;
    setIsExecuting(true);
    setLeftRunning(false);
    setRanInto(draft.targetOrgId);
    setError(null);
    setStep('executing');
    prepareMutation.mutate({
      config: {
        sourceOrgId: draft.sourceOrgId,
        targetOrgId: draft.targetOrgId,
        selectedObjects: draft.selectedObjects,
        parentObjects: draft.parentObjects,
      },
    });
  }, [draft, muteAutomation, checkpointFirst, prepareMutation, setIsExecuting, setError, setStep]);

  const reset = useCallback(() => {
    setDraft(INITIAL_DRAFT);
    setStep('orgs');
    setPreview(null);
    setResult(null);
    setIsExecuting(false);
    setLeftRunning(false);
    setError(null);
    setMuteAutomation(false);
    setCheckpointFirst(false);
    previewMutation.reset();
    prepareMutation.reset();
    syncMutation.reset();
  }, [
    setDraft,
    setStep,
    setPreview,
    setResult,
    setIsExecuting,
    setError,
    previewMutation,
    prepareMutation,
    syncMutation,
  ]);

  const { getProgress } = useOperationProgress();
  const runOperationId = syncMutation.loading ? syncMutation.requestId : null;

  const state: QuickSyncFlowState = {
    step,
    sourceOrgId: draft.sourceOrgId,
    targetOrgId: draft.targetOrgId,
    selectedObjects: draft.selectedObjects,
    parentObjects: draft.parentObjects,
    preview,
    previewLoading: previewMutation.loading,
    result,
    isExecuting,
    leftRunning,
    runOperationId,
    underWay: runOperationId ? getProgress(runOperationId)?.object : undefined,
    error,
    errorCode,
    muteAutomation,
    checkpointFirst,
    stoppedCheckpoint: stillInto ? stoppedCheckpoint : undefined,
    stoppedRun: !isExecuting && stillInto ? stoppedRun : undefined,
    cutRunId: !isExecuting && stillInto && cutRun === syncMutation.requestId ? cutRun : null,
  };

  return {
    state,
    setSourceOrg,
    setTargetOrg,
    addObject,
    removeObject,
    addParentObject,
    goToOrgs,
    goToObjects,
    goToPreview,
    setMuteAutomation,
    setCheckpointFirst,
    execute,
    reset,
    canGoToObjects,
    canGoToPreview,
  };
}
