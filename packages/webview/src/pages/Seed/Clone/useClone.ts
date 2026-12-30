import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  BaseMessage,
  CloneObjectConfig,
  ClonePreviewResult,
  CloneExecutionResult,
  RunCheckpointInfo,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../../hooks/useBridgeMutation';
import { actStarted } from '../../../hooks/useOutcomeFocus';
import { WRITE_RUN_TIMEOUT_MS } from '../../../hooks/writeRunTimeout';
import { useMessageListener } from '../../../hooks/useMessageBus';
import { formatNumber, roundedUpMegabytes } from '../../../utils/formatters';
import { listWords } from '../../../utils/listWords';
import { objectAdminText } from '../../../utils/objectAdminText';
import { endedSessionWords } from '../../../utils/connectionWords';
import { panelRefusalWords, runCheckpointOf } from '../../../utils/runCheckpoint';
import { storageCountedWords } from '../../../utils/storageCounted';
import { runIdOf } from '../useStoppedSeedRun';

/** Clone wizard step identifiers. */
export type CloneStep = 'source' | 'objects' | 'preview' | 'execute';

/** Source object descriptor returned by describe-source. */
export interface SourceObjectInfo {
  /** Salesforce object API name. */
  name: string;
  /** Human-readable label. */
  label: string;
}

/** What `seed:clone:describe-source` answers. */
interface SourceListing {
  objects: Array<{ apiName: string; label: string; recordCount: number }>;
}

/** Execution status for the clone pipeline. */
export type CloneExecutionStatus = 'idle' | 'previewing' | 'executing' | 'complete' | 'error';

/** `operation:failed` as the extension posts it; read defensively. */
type OperationFailedMessage = BaseMessage & {
  payload?: { operationId?: unknown; error?: unknown; code?: unknown } & Record<string, unknown>;
};

/** `seed:clone:error` as the extension posts it; read defensively. */
type CloneErrorMessage = BaseMessage & {
  payload?: { code?: unknown; objectApiName?: unknown; objectApiNames?: unknown; org?: unknown };
};

/**
 * The failure codes SeedCloneHandler attaches to `operation:failed`.
 *
 * The message next to them stays English on purpose — the output channel and
 * the fix-suggestion table read it — so the code is what the wizard shows,
 * translated.
 */
const CLONE_ERROR_CODES = [
  'PRODUCTION_CONFIRMATION_DECLINED',
  'PRODUCTION_GUARD_BLOCKED',
  'CLONE_FAILED',
  'CLONE_EMAILS_EXCEEDED',
  'API_BUDGET_EXCEEDED',
  'SEED_WRITE_DECLINED',
];

/**
 * A clone refused for the emails its records would make the target send, in
 * the interface language, from the figures the host measured; `undefined`
 * when they are not all there.
 */
function emailsRefusal(
  payload: Record<string, unknown>,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined {
  const { org, limit, emails, remaining, max, objects, senders } = payload;
  const names = (value: unknown): string[] | undefined =>
    Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : undefined;
  const objectNames = names(objects);
  const senderNames = names(senders);
  if (
    typeof org !== 'string' ||
    (limit !== 'SingleEmail' && limit !== 'DailyWorkflowEmails') ||
    typeof emails !== 'number' ||
    typeof remaining !== 'number' ||
    typeof max !== 'number' ||
    !objectNames ||
    !senderNames
  ) {
    return undefined;
  }
  const list = (items: readonly string[]): string => listWords(items, (key) => t(key));
  return t('seed.clone.error.CLONE_EMAILS_EXCEEDED', {
    org,
    limit: t(limit === 'SingleEmail' ? 'common.emailLimit.single' : 'common.emailLimit.workflow'),
    emails,
    remaining,
    max,
    objects: list(objectNames),
    senders: list(senderNames.map((name) => t('common.quoted', { name }))),
  });
}

/**
 * A clone refused for the data storage its records take, in the interface
 * language, from the figures the host measured: what they take, what the
 * target has left, and the heaviest objects with the ways out of each.
 * `undefined` when they are not all there.
 *
 * @param key - The sentence that says it: the refusal's own, or the one that
 *   follows another refusal (`storageToo`).
 */
function storageRefusal(
  payload: Record<string, unknown>,
  t: (key: string, options?: Record<string, unknown>) => string,
  key = 'seed.clone.error.CLONE_STORAGE_EXCEEDED',
): string | undefined {
  const { org, estimateMB, remainingMB, maxMB, heaviest } = payload;
  const objects = Array.isArray(heaviest)
    ? heaviest.filter(
        (o): o is { objectApiName: string; rows: number; mb: number } =>
          typeof o === 'object' &&
          o !== null &&
          typeof (o as Record<string, unknown>).objectApiName === 'string' &&
          typeof (o as Record<string, unknown>).rows === 'number' &&
          typeof (o as Record<string, unknown>).mb === 'number',
      )
    : [];
  if (
    typeof org !== 'string' ||
    typeof estimateMB !== 'number' ||
    typeof remainingMB !== 'number' ||
    typeof maxMB !== 'number' ||
    objects.length === 0
  ) {
    return undefined;
  }
  const said = t(key, {
    org,
    estimate: roundedUpMegabytes(estimateMB),
    remaining: formatNumber(remainingMB),
    max: formatNumber(maxMB),
    heaviest: listWords(
      objects.map((o) =>
        t('seed.clone.error.heavyObject', {
          object: o.objectApiName,
          count: o.rows,
          formatted: formatNumber(o.rows),
          mb: roundedUpMegabytes(o.mb),
        }),
      ),
      (key) => t(key),
    ),
  });
  // What the gate took off what the target says it has left, said after.
  return said + storageCountedWords(payload, t, roundedUpMegabytes);
}

/**
 * What a clone refused for its emails says of its storage, when its records
 * take more than the target has left too (`alsoRefused`): said for the emails
 * alone, the refusal for the storage came only once the emails were dealt
 * with. `undefined` when the storage does not refuse it, or its figures are
 * not all there.
 */
function storageToo(
  payload: Record<string, unknown>,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined {
  const { alsoRefused } = payload;
  if (!Array.isArray(alsoRefused)) return undefined;
  const storage = alsoRefused.find(
    (refused): refused is Record<string, unknown> =>
      typeof refused === 'object' &&
      refused !== null &&
      (refused as Record<string, unknown>).code === 'CLONE_STORAGE_EXCEEDED',
  );
  return storage ? storageRefusal(storage, t, 'seed.clone.error.storageToo') : undefined;
}

/**
 * The codes `seed:clone:error` carries for a request refused before either org
 * is read: by the bridge's check of the payload, or, for a run, because it
 * names no preview, one the extension no longer holds, or one made for other
 * orgs.
 */
const REFUSAL_CODES = [
  'INVALID_PAYLOAD',
  'NOT_PREVIEWED',
  'PREVIEW_NOT_HELD',
  'PREVIEWED_FOR_OTHER_ORGS',
];

/** The orgs and the objects a preview was asked for: what the run that follows it goes to. */
interface PreviewedFor {
  sourceOrgId: string;
  targetOrgId: string;
  objects: CloneObjectConfig[];
}

/** Return type for the useClone hook. */
export interface UseCloneReturn {
  /** Currently selected source org ID. */
  sourceOrgId: string;
  /** Target org ID (from context). */
  targetOrgId: string;
  /** Objects of the source org the clone can copy, and any picked that it no longer lists. */
  sourceObjects: SourceObjectInfo[];
  /** Objects selected for cloning with optional WHERE clauses. */
  selectedObjects: CloneObjectConfig[];
  /** Preview result from seed:clone:preview. */
  previewResult: ClonePreviewResult | null;
  /** Current execution status. */
  executionStatus: CloneExecutionStatus;
  /** Final execution result after clone completes. */
  executionResult: CloneExecutionResult | null;
  /**
   * The org that result was written to: the target of the preview the run
   * followed, which stays the run's when another org is selected after it.
   * Undefined without a result or a run stopped on a checkpoint, or once that
   * preview is set aside.
   */
  resultTargetOrgId: string | undefined;
  /** What became of the checkpoint the last run took first, when its failure says. */
  stoppedCheckpoint: RunCheckpointInfo | undefined;
  /** The last clone, when an error ended it once it had created records: they are deleted by it. */
  stoppedRunId: string | undefined;
  /** Current wizard step. */
  step: CloneStep;
  /** Whether source objects are loading. */
  loadingSource: boolean;
  /** Why the source's objects could not be read, and the code that came with it. */
  sourceError: string | null;
  sourceErrorCode: string | null;
  /** Read the source's objects again. */
  readSourceAgain: () => void;
  /** Whether preview is loading. */
  loadingPreview: boolean;
  /** Error message, if any. */
  error: string | null;
  /**
   * What the target's admin has to do for the object the shown refusal
   * names as one the target does not show — deploy it, give Read and Create
   * on it — as it is copied for them. Empty beside any other error, and once
   * that one is gone.
   */
  adminCopy: string;
  /**
   * Whether the run writes the email addresses and phone numbers as the
   * source holds them; off, every address goes in under `.invalid` and every
   * phone number as a fictional one.
   */
  keepContactPoints: boolean;
  /** Change {@link UseCloneReturn.keepContactPoints}. */
  setKeepContactPoints: (keep: boolean) => void;
  /** Whether the run takes a checkpoint of what it writes first, as its box is left: off unless ticked. */
  checkpointFirst: boolean;
  /** Change {@link UseCloneReturn.checkpointFirst}. */
  setCheckpointFirst: (first: boolean) => void;
  /** Handle source org selection -- fetches available objects. */
  handleSourceOrgSelected: (orgId: string) => void;
  /** Toggle an object in the selection. */
  handleObjectToggle: (objectApiName: string) => void;
  /** Update the WHERE clause for a specific object. */
  handleWhereClauseChange: (objectApiName: string, whereClause: string) => void;
  /** Request a preview of the clone operation. */
  handlePreview: () => void;
  /**
   * Run the clone the preview shown was made for, into the orgs it was made
   * for; while it runs, show it instead of sending another.
   */
  handleExecute: () => void;
  /** Go to a step; one left while its preview is prepared sets that preview aside. */
  setStep: (step: CloneStep) => void;
  /** Dismiss the error, and nothing else: the orgs, the objects and the preview stay. */
  dismissError: () => void;
  /**
   * The id of the request that started the clone, which the extension runs
   * it under: what a Cancel sends to stop it. Null before the first one.
   */
  runRequestId: string | null;
  /** Reset all clone state. */
  reset: () => void;
}

/**
 * Hook managing all clone wizard state: source/target org selection,
 * object selection with optional WHERE filters, preview, execution,
 * and step navigation.
 *
 * @param targetOrgId - The current target org ID from the org store.
 * @param initialSourceOrgId - Source org to select on open (Home's clone
 *   recommendation). It is described, never previewed or run.
 */
export function useClone(targetOrgId: string, initialSourceOrgId?: string): UseCloneReturn {
  const { t } = useTranslation();
  const [sourceOrgId, setSourceOrgId] = useState('');
  const [sourceObjects, setSourceObjects] = useState<SourceObjectInfo[]>([]);
  /** The answer `sourceObjects` was made of: the next one takes its place, an empty one included. */
  const [listedFrom, setListedFrom] = useState<SourceListing | null>(null);
  const [selectedObjects, setSelectedObjects] = useState<CloneObjectConfig[]>([]);
  const [previewResult, setPreviewResult] = useState<ClonePreviewResult | null>(null);
  const [executionStatus, setExecutionStatus] = useState<CloneExecutionStatus>('idle');
  const [executionResult, setExecutionResult] = useState<CloneExecutionResult | null>(null);
  const [step, setStep] = useState<CloneStep>('source');
  const [error, setError] = useState<string | null>(null);
  const [previewedFor, setPreviewedFor] = useState<PreviewedFor | null>(null);
  const [keepContactPoints, setKeepContactPoints] = useState(false);
  const [checkpointFirst, setCheckpointFirst] = useState(false);
  const [stoppedCheckpoint, setStoppedCheckpoint] = useState<RunCheckpointInfo | undefined>();
  const [stoppedRunId, setStoppedRunId] = useState<string | undefined>();
  /*
   * The objects a preview's refusal named as ones the target does not show,
   * with the org and the words the banner says them in: what is copied for
   * the target's admin goes with that banner, and no other.
   */
  const [notInTarget, setNotInTarget] = useState<{
    objects: readonly string[];
    org: string;
    said: string;
  } | null>(null);

  const describeMutation = useBridgeMutation<SourceListing>('seed:clone:describe-source', {
    errorType: 'seed:clone:error',
  });

  const previewMutation = useBridgeMutation<ClonePreviewResult>('seed:clone:preview', {
    errorType: 'seed:clone:error',
  });

  const executeMutation = useBridgeMutation<CloneExecutionResult>('seed:clone:execute', {
    // Only a refused payload comes back here. Every later failure, the
    // production guard blocking or its confirmation being declined included,
    // is reported on operation:failed alone: see the listener below.
    errorType: 'seed:clone:error',
    // The clone goes on in the extension until it ends, and answers then:
    // held to two minutes, a long clone lost its page while it went on writing.
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
    runOutlivesWait: true,
  });

  /* ------------------------------------------------------------------ */
  /* Sync mutation results into local state                              */
  /* ------------------------------------------------------------------ */
  if (describeMutation.data && describeMutation.data !== listedFrom) {
    setListedFrom(describeMutation.data);
    setSourceObjects(
      describeMutation.data.objects.map((o) => ({ name: o.apiName, label: o.label })),
    );
  }

  if (previewMutation.data && previewResult === null) {
    setPreviewResult(previewMutation.data);
    setExecutionStatus('idle');
    setStep('preview');
  }

  if (executeMutation.data && executionResult === null) {
    setExecutionResult(executeMutation.data);
    setExecutionStatus('complete');
    setStep('execute');
  }

  if (describeMutation.error && error === null) {
    setError(describeMutation.error);
  }
  if (previewMutation.error && executionStatus === 'previewing') {
    setExecutionStatus('error');
    if (error === null) setError(previewMutation.error);
  }
  if (executeMutation.error && executionStatus === 'executing') {
    setExecutionStatus('error');
    if (error === null) setError(executeMutation.error);
  }

  // The execute step shows a run: the one in flight, or its result. Reached
  // any other way it stood empty. A run that ended without a result —
  // refused, failed, out of time — goes back to the preview it was made
  // from, where the banner says why and Execute can be tried again.
  if (step === 'execute' && executionStatus !== 'executing' && executionResult === null) {
    setStep(previewResult ? 'preview' : 'objects');
  }
  // The preview step shows a preview: the one being prepared, or its answer.
  // One that ended without an answer — refused, failed, out of time — goes
  // back to the objects, where the banner says why and Next asks again.
  if (step === 'preview' && executionStatus !== 'previewing' && previewResult === null) {
    setStep('objects');
  }

  // SeedCloneHandler uses the execute request id as the operationId and reports
  // an execution failure on operation:failed only. Nothing listened here, so a
  // failed clone, or a declined production confirmation, left the wizard on
  // "executing" for 120 s and then showed the raw timeout.
  const executeRequestId = executeMutation.requestId;
  useMessageListener<OperationFailedMessage>('operation:failed', (message) => {
    if (executionStatus !== 'executing' || executeRequestId === null) return;
    const failed = message.payload;
    if (failed?.operationId !== executeRequestId) return;
    executeMutation.reset();
    setExecutionStatus('error');
    setStoppedCheckpoint(runCheckpointOf(failed.checkpoint));
    setStoppedRunId(runIdOf(failed));
    const code = typeof failed.code === 'string' ? failed.code : '';
    // What the error catalogue words, a checkpoint refused by what refused it.
    const worded = panelRefusalWords(code, failed, (key, options) => t(key, options));
    if (worded !== undefined) {
      setError(worded);
      return;
    }
    // Refused for its emails, the clone says how many against how many left,
    // and the ways out: from the figures, as a seed refused for them says it.
    if (code === 'CLONE_EMAILS_EXCEEDED') {
      const emails = emailsRefusal(failed, t);
      const storage = storageToo(failed, t);
      setError(
        emails === undefined
          ? t('seed.clone.error.generic')
          : storage === undefined
            ? emails
            : `${emails} ${storage}`,
      );
      return;
    }
    // Refused for its storage, the clone says what its records take against
    // what the target has left, its heaviest objects, and the ways out.
    if (code === 'CLONE_STORAGE_EXCEEDED') {
      setError(
        storageRefusal(failed, t) ??
          (typeof failed.error === 'string' ? failed.error : t('seed.clone.error.generic')),
      );
      return;
    }
    const known = CLONE_ERROR_CODES.includes(code);
    const headline = known ? t(`seed.clone.error.${code}`) : t('seed.clone.error.generic');
    // The host text is written in English for the logs. It is worth reading
    // only when it carries what the org said: the two guard refusals are
    // SandForge's own sentences and their translation already says all of it.
    const hostMessage =
      endedSessionWords(failed, (key, options) => t(key, options)) ??
      (typeof failed.error === 'string' ? failed.error : '');
    setError(
      hostMessage && (!known || code === 'CLONE_FAILED' || code === 'API_BUDGET_EXCEEDED')
        ? `${headline} ${t('seed.clone.error.detail', { detail: hostMessage })}`
        : headline,
    );
  });

  /**
   * Set the preview aside, keeping what was picked for Next to preview again:
   * the orgs it was made for are no longer the ones the run would go to.
   */
  const dropPreview = useCallback(() => {
    previewMutation.reset();
    setPreviewedFor(null);
    setPreviewResult(null);
    setExecutionStatus('idle');
    setStep((current) => (current === 'preview' || current === 'execute' ? 'objects' : current));
  }, [previewMutation]);

  /**
   * Go to a step. Another step gone to while the preview is prepared sets that
   * preview aside: answered after the wizard went back, it would bring the
   * wizard forward again, to a preview of what was picked before.
   */
  const goToStep = useCallback(
    (next: CloneStep) => {
      if (executionStatus === 'previewing' && next !== 'preview') dropPreview();
      setStep(next);
    },
    [executionStatus, dropPreview],
  );

  // A preview or a run the bridge refuses comes back on seed:clone:error with
  // the check's own English — "Invalid payload — targetOrgId: String must
  // contain at least 1 character(s)" — which the mutation hands on as it is.
  // Its code is what the wizard shows, in words; any other failure there
  // carries what the org said, and stays as it came. A run the extension
  // refuses because it names no preview, or is not for the orgs of the one it
  // names, takes the preview shown with it: Next previews again.
  const previewRequestId = previewMutation.requestId;
  useMessageListener<CloneErrorMessage>('seed:clone:error', (message) => {
    const code = message.payload?.code;
    // An object the target does not show, named with the org: the objects
    // step it goes back to is where it is unticked. Said with the platform's
    // NOT_FOUND, the preview failed with no way on.
    if (
      code === 'OBJECT_NOT_IN_TARGET' &&
      executionStatus === 'previewing' &&
      message.correlationId === previewRequestId
    ) {
      // Every object the target does not show, named together: one a
      // refusal, the next was refused once the first was unticked.
      const { objectApiName, objectApiNames, org } = message.payload ?? {};
      const objects =
        Array.isArray(objectApiNames) &&
        objectApiNames.length > 0 &&
        objectApiNames.every((name) => typeof name === 'string')
          ? objectApiNames
          : typeof objectApiName === 'string'
            ? [objectApiName]
            : [];
      if (objects.length > 0 && typeof org === 'string') {
        const said =
          objects.length === 1
            ? t('seed.clone.error.OBJECT_NOT_IN_TARGET', { object: objects[0], org })
            : t('seed.clone.error.OBJECTS_NOT_IN_TARGET', {
                objects: listWords(objects, (key) => t(key)),
                org,
              });
        setError(said);
        setNotInTarget({ objects, org, said });
      }
      return;
    }
    if (typeof code !== 'string' || !REFUSAL_CODES.includes(code)) return;
    const refused =
      (executionStatus === 'previewing' && message.correlationId === previewRequestId) ||
      (executionStatus === 'executing' && message.correlationId === executeRequestId);
    if (!refused) return;
    setError(t(`seed.clone.error.${code}`));
    if (code === 'INVALID_PAYLOAD') setExecutionStatus('error');
    else dropPreview();
  });

  // The target is the org selected in SandForge, which can change at any
  // time, and the run goes to the one its preview was made for: read on every
  // render, an org selected after the preview took the run. Set aside, the
  // preview says why. A run sent or ended keeps it: it went where the preview
  // said.
  useEffect(() => {
    if (!previewedFor || previewedFor.targetOrgId === targetOrgId) return;
    if (executionStatus === 'executing' || executionResult !== null) return;
    dropPreview();
    setError(t('seed.clone.wizard.targetChanged'));
  }, [targetOrgId, previewedFor, executionStatus, executionResult, dropPreview, t]);

  /* ------------------------------------------------------------------ */
  /* Handlers                                                            */
  /* ------------------------------------------------------------------ */

  /** The target the source's objects were listed for: see the effect below. */
  const listedFor = useRef<string | null>(null);
  /**
   * Ask what the clone can copy from an org into the target selected. The
   * target goes with it: of a source its user only reads, what can be copied
   * is what the target lets its own user create.
   */
  const listSourceObjects = useCallback(
    (orgId: string) => {
      listedFor.current = targetOrgId;
      describeMutation.reset();
      describeMutation.mutate({ sourceOrgId: orgId, ...(targetOrgId ? { targetOrgId } : {}) });
    },
    [describeMutation, targetOrgId],
  );

  /** Select a source org and fetch its describable objects. */
  const handleSourceOrgSelected = useCallback(
    (orgId: string) => {
      setSourceOrgId(orgId);
      setSourceObjects([]);
      setListedFrom(null);
      setSelectedObjects([]);
      setPreviewResult(null);
      setPreviewedFor(null);
      setExecutionResult(null);
      setStoppedCheckpoint(undefined);
      setStoppedRunId(undefined);
      setExecutionStatus('idle');
      setError(null);
      previewMutation.reset();
      executeMutation.reset();
      listSourceObjects(orgId);
    },
    [listSourceObjects, previewMutation, executeMutation],
  );

  // Another target is another list: the objects are asked for again, and
  // those picked stay picked. The list on show stays there until the answer
  // comes, or when none does. A target gone, its org removed, asks nothing.
  const listingError = describeMutation.error;
  useEffect(() => {
    if (!sourceOrgId || !targetOrgId || listedFor.current === targetOrgId) return;
    // Why the list before this one failed is not why this one would.
    setError((shown) => (shown !== null && shown === listingError ? null : shown));
    listSourceObjects(sourceOrgId);
  }, [sourceOrgId, targetOrgId, listingError, listSourceObjects]);

  /** Ask for the source's objects again, once they could not be read: why goes with the asking. */
  const readSourceAgain = useCallback(() => {
    setError((shown) => (shown !== null && shown === listingError ? null : shown));
    listSourceObjects(sourceOrgId);
  }, [listSourceObjects, listingError, sourceOrgId]);

  // A pick the new list leaves out is shown above it: out of sight, it went
  // with the clone and could not be unticked.
  const offeredObjects = useMemo(() => {
    const listed = new Set(sourceObjects.map((object) => object.name));
    const unlisted = selectedObjects.filter((object) => !listed.has(object.objectApiName));
    return unlisted.length === 0
      ? sourceObjects
      : [
          ...unlisted.map(({ objectApiName }) => ({ name: objectApiName, label: objectApiName })),
          ...sourceObjects,
        ];
  }, [sourceObjects, selectedObjects]);

  // Opened on a recommended source: select it once, which describes its
  // objects. The user still picks objects, previews, and passes the production
  // guard before anything is written.
  const preselected = useRef(false);
  useEffect(() => {
    if (preselected.current || !initialSourceOrgId) return;
    preselected.current = true;
    handleSourceOrgSelected(initialSourceOrgId);
  }, [initialSourceOrgId, handleSourceOrgSelected]);

  /** Toggle an object in/out of the selection. */
  const handleObjectToggle = useCallback((objectApiName: string) => {
    setSelectedObjects((prev) => {
      const exists = prev.find((o) => o.objectApiName === objectApiName);
      if (exists) {
        return prev.filter((o) => o.objectApiName !== objectApiName);
      }
      return [...prev, { objectApiName }];
    });
  }, []);

  /** Update the WHERE clause for a specific selected object. */
  const handleWhereClauseChange = useCallback((objectApiName: string, whereClause: string) => {
    setSelectedObjects((prev) =>
      prev.map((o) =>
        o.objectApiName === objectApiName ? { ...o, whereClause: whereClause || undefined } : o,
      ),
    );
  }, []);

  /** Request a preview of the clone operation. */
  const handlePreview = useCallback(() => {
    if (selectedObjects.length === 0) return;
    // The wizard keeps Next off without both orgs; asked anyway, nothing is
    // sent that the bridge would refuse.
    if (!sourceOrgId || !targetOrgId) {
      setError(t('seed.clone.wizard.needsBothOrgs'));
      return;
    }
    // A new preview is a new clone: the last run's result is not its own.
    setExecutionResult(null);
    setStoppedCheckpoint(undefined);
    setStoppedRunId(undefined);
    executeMutation.reset();
    setPreviewResult(null);
    setExecutionStatus('previewing');
    // Shown being prepared on its own step: left on the objects until the
    // answer came, the wizard said nothing of it, and Next sent it again.
    setStep('preview');
    setError(null);
    // What the run that follows goes to, whatever is selected by then.
    setPreviewedFor({ sourceOrgId, targetOrgId, objects: selectedObjects });
    previewMutation.reset();
    previewMutation.mutate({
      sourceOrgId,
      targetOrgId,
      objects: selectedObjects,
    });
  }, [sourceOrgId, targetOrgId, selectedObjects, previewMutation, executeMutation, t]);

  /** Run the clone of the preview shown, into the orgs it was made for. */
  const handleExecute = useCallback(() => {
    // One run at a time: asked for again while it runs, the wizard shows it.
    if (executionStatus === 'executing') {
      setStep('execute');
      return;
    }
    // Every run names the preview it follows: the extension refuses one that
    // names none.
    const previewId = previewMutation.requestId;
    if (!previewedFor || !previewResult || !previewId) return;
    // Its results stay on screen when another org is selected; back on its
    // preview, Execute would have written to the org selected now.
    if (previewedFor.targetOrgId !== targetOrgId) {
      dropPreview();
      setError(t('seed.clone.wizard.targetChanged'));
      return;
    }
    actStarted();
    setExecutionResult(null);
    setStoppedCheckpoint(undefined);
    setStoppedRunId(undefined);
    setExecutionStatus('executing');
    setError(null);
    setStep('execute');
    executeMutation.reset();
    // The extension refuses a run that is not for the orgs of the preview it names.
    executeMutation.mutate({
      sourceOrgId: previewedFor.sourceOrgId,
      targetOrgId: previewedFor.targetOrgId,
      objects: previewedFor.objects,
      previewId,
      ...(keepContactPoints ? { keepContactPoints: true } : {}),
      ...(checkpointFirst ? { checkpointFirst: {} } : {}),
    });
  }, [
    executionStatus,
    previewedFor,
    previewResult,
    targetOrgId,
    dropPreview,
    executeMutation,
    previewMutation.requestId,
    keepContactPoints,
    checkpointFirst,
    t,
  ]);

  /** Dismiss the error, and nothing else. */
  const dismissError = useCallback(() => {
    setError(null);
    // A describe's failure is copied in whenever no error is shown: left on
    // the mutation, it came straight back.
    if (describeMutation.error) describeMutation.reset();
  }, [describeMutation]);

  /** Reset all state back to initial. */
  const reset = useCallback(() => {
    setSourceOrgId('');
    setSourceObjects([]);
    setListedFrom(null);
    setSelectedObjects([]);
    setPreviewResult(null);
    setPreviewedFor(null);
    setExecutionStatus('idle');
    setExecutionResult(null);
    setStep('source');
    setError(null);
    setKeepContactPoints(false);
    setCheckpointFirst(false);
    setStoppedCheckpoint(undefined);
    setStoppedRunId(undefined);
    describeMutation.reset();
    previewMutation.reset();
    executeMutation.reset();
  }, [describeMutation, previewMutation, executeMutation]);

  return {
    sourceOrgId,
    targetOrgId,
    sourceObjects: offeredObjects,
    selectedObjects,
    previewResult,
    executionStatus,
    executionResult,
    resultTargetOrgId: executionResult || stoppedCheckpoint ? previewedFor?.targetOrgId : undefined,
    stoppedCheckpoint,
    stoppedRunId,
    step,
    loadingSource: describeMutation.loading,
    sourceError: describeMutation.error,
    sourceErrorCode: describeMutation.errorCode ?? null,
    readSourceAgain,
    loadingPreview: previewMutation.loading,
    error,
    adminCopy:
      notInTarget !== null && error === notInTarget.said
        ? objectAdminText(
            t,
            notInTarget.org,
            notInTarget.objects.map((object) => ({ object, need: 'notInTarget' as const })),
          )
        : '',
    keepContactPoints,
    setKeepContactPoints,
    checkpointFirst,
    setCheckpointFirst,
    handleSourceOrgSelected,
    handleObjectToggle,
    handleWhereClauseChange,
    handlePreview,
    handleExecute,
    setStep: goToStep,
    dismissError,
    runRequestId: executeMutation.requestId,
    reset,
  };
}
