import i18n from 'i18next';
import type {
  AutopilotCompleted,
  AutopilotNodeProgress,
  AutopilotNodeRunStatus,
  AutopilotNodeStatus,
  AutopilotPauseResponse,
  AutopilotResumeResponse,
  BaseMessage,
} from '@sandforge/shared';
import { subscribeToMessages } from '../../hooks/useMessageBus';
import { handlerErrorWords } from '../../hooks/useMessageResponse';
import { useAutopilotStore } from '../../stores/useAutopilotStore';
import { formatNumber } from '../../utils/formatters';
import { runCheckpointOf } from '../../utils/runCheckpoint';
import { isAutopilotPlanWriteGate } from './AutopilotWizard/AutopilotFitPanel';

/*
 * What a run's messages change in the store. The page applies them while it is
 * drawn, and `followRunWhileAway` while the panel shows another module: a run
 * that ended then left the page on "executing" for good, with no Stop and no
 * result.
 */

/** The error a run ends on, with what the host says beside its words. */
export type AutopilotRunError = BaseMessage & {
  payload: {
    message?: unknown;
    code?: unknown;
    checkpoint?: unknown;
    writeGate?: unknown;
    source?: unknown;
  };
};

/**
 * The sentence a run stopped before its first write is said in, by its code:
 * the extension words these in English, for its log and the command line.
 * Undefined for a code the page has no words of its own for.
 *
 * @param code - The code of the run's error.
 * @param checkpointAsked - Whether the run was to take a checkpoint first: a
 *   run past the day's API requests counts one among them only then.
 * @param atSource - Whether the requests it was refused for are its reads of
 *   the source: the same code as the target's.
 */
function refusalKeyOf(
  code: string | null,
  checkpointAsked: boolean,
  atSource: boolean,
): string | undefined {
  switch (code) {
    case 'NOT_INITIALIZED':
      return 'common.refusal.guardMissing';
    case 'CHECKPOINT_REFUSED':
      return 'autopilot.refusal.checkpointRefused';
    case 'API_BUDGET_EXCEEDED':
      if (atSource) return 'autopilot.refusal.sourceApiBudgetExceeded';
      return checkpointAsked
        ? 'autopilot.refusal.apiBudgetExceededWithCheckpoint'
        : 'autopilot.refusal.apiBudgetExceeded';
    case 'RUN_CANCELLED':
      return 'autopilot.refusal.runCancelled';
    case 'AUTOPILOT_ORGS_CHANGED':
      return 'autopilot.refusal.orgsChanged';
    default:
      return undefined;
  }
}

/** What a run refused for its reads of the source says of them: the host's `source`. */
export interface SourceRefusal {
  org: string;
  estimate: number;
  remaining: number;
  max: number;
}

/** The figures of a refusal at the source, when the error carries them whole. */
export function sourceRefusalOf(value: unknown): SourceRefusal | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { org, estimate, remaining, max } = value as Record<string, unknown>;
  return typeof org === 'string' &&
    typeof estimate === 'number' &&
    typeof remaining === 'number' &&
    typeof max === 'number'
    ? { org, estimate, remaining, max }
    : undefined;
}

/**
 * The page's own words for a run refused by its code, or undefined when it has
 * none and the host's stand.
 *
 * @param code - The code of the run's error.
 * @param source - The figures of a refusal for its reads of the source.
 */
export function runRefusalWords(
  code: string | null,
  source: SourceRefusal | undefined,
): string | undefined {
  const { checkpointFirst } = useAutopilotStore.getState();
  const key = refusalKeyOf(code, checkpointFirst, source !== undefined);
  if (key === undefined) return undefined;
  return i18n.t(
    key,
    source && {
      org: source.org,
      estimate: formatNumber(source.estimate),
      remaining: formatNumber(source.remaining),
      max: formatNumber(source.max),
    },
  );
}

/** The status the graph draws for each status a node of a run reports. */
const NODE_STATUS: Record<AutopilotNodeRunStatus, AutopilotNodeStatus> = {
  processing: 'extracting',
  completed: 'completed',
  failed: 'failed',
  // Skipped by Skip Node: none of it sent. Unmapped, it fell to pending.
  skipped: 'skipped',
  // Cut short or never reached by a stop: not written whole.
  stopped: 'skipped',
};

/** The statuses of a node the run is done with. */
const SETTLED: ReadonlySet<AutopilotNodeStatus> = new Set(['completed', 'failed', 'skipped']);

/**
 * The wave the run is at, counted from 1: the first that holds an object it is
 * not done with, and the last once it is done with them all. A message says
 * its own object's wave, counted from 0: shown as it came, the first wave read
 * "0 / 2", and a run of two waves ended on "1 / 2".
 */
function waveUnderWay(): number {
  const { plan, graph } = useAutopilotStore.getState();
  const waves = plan?.waves ?? [];
  const left = new Set<string>();
  for (const node of graph?.nodes ?? []) {
    if (!SETTLED.has(node.status)) left.add(node.objectApiName);
  }
  const at = waves.findIndex((wave) => wave.objects.some((name) => left.has(name)));
  return at === -1 ? waves.length : at + 1;
}

/**
 * Whether the run had been asked to stop when it said this: no wave begins
 * after it. The call on its way ends, and may settle the last object of its
 * wave: the next wave, taken for the one under way, was said until the end of
 * a run that never began it.
 */
const saidAfterTheStop = ({ payload }: AutopilotNodeProgress): boolean =>
  payload.stopAsked === true || payload.status === 'stopped';

/** Where a node of the run got to, on the graph and in the run's figures. */
export function applyNodeProgress(msg: AutopilotNodeProgress): void {
  const store = useAutopilotStore.getState();
  const mappedStatus = NODE_STATUS[msg.payload.status] ?? 'pending';
  // Every object is announced as the run starts: the first dates it.
  if (store.run && store.run.startedAt === undefined) {
    store.setRun({ ...store.run, startedAt: Date.now() });
  }
  store.updateNodeStatus(msg.payload.objectName, mappedStatus);
  // When the node settled, as the host stamped the message: what the
  // compliance report's timeline says, and nothing else.
  if (mappedStatus === 'completed' || mappedStatus === 'failed' || mappedStatus === 'skipped') {
    store.recordNodeFinish(msg.payload.objectName, mappedStatus, msg.timestamp);
  }
  if (msg.payload.recordCount !== undefined) {
    // A node a skip, a stop or an error of its own cut short did not go
    // through: a recordCount alone drew a skipped node's bar full. Its bar
    // says what it wrote of what it had to.
    const written = msg.payload.recordCount;
    const { notSent = 0 } = msg.payload;
    const toWrite = written + notSent;
    const cut = mappedStatus === 'skipped' || notSent > 0;
    const went = !cut ? 100 : toWrite > 0 ? Math.round((100 * written) / toWrite) : 0;
    store.updateNodeProgress(msg.payload.objectName, went, written);
  }
  // Why records were refused, by code and fields, what the target already
  // held, and what was left to the platform: what the node detail shows
  // once the node has settled.
  store.updateNodeOutcome(msg.payload.objectName, {
    failureCount: msg.payload.failureCount,
    linkedCount: msg.payload.linkedCount,
    mayHaveWritten: msg.payload.mayHaveWritten,
    refusals: msg.payload.refusals,
    statusesApplied: msg.payload.statusesApplied,
    statusRefusals: msg.payload.statusRefusals,
    lookupsFilled: msg.payload.lookupsFilled,
    lookupRefusals: msg.payload.lookupRefusals,
    leftToThePlatform: msg.payload.leftToThePlatform,
    emailRelationsUntied: msg.payload.emailRelationsUntied,
    emailRelationsWithoutAddress: msg.payload.emailRelationsWithoutAddress,
    namingUsers: msg.payload.namingUsers,
    currenciesReplaced: msg.payload.currenciesReplaced,
    pricesSettled: msg.payload.pricesSettled,
    listPricesLeftOut: msg.payload.listPricesLeftOut,
    pricesAtStandard: msg.payload.pricesAtStandard,
    picklistValuesChanged: msg.payload.picklistValuesChanged,
    cutSinceFit: msg.payload.cutSinceFit,
    recordTypeGiven: msg.payload.recordTypeGiven,
    sentAgainForALock: msg.payload.sentAgainForALock,
    writtenWithoutFields: msg.payload.writtenWithoutFields,
    elapsedMs: msg.payload.elapsedMs,
  });
  if (msg.payload.status === 'failed' && msg.payload.error) {
    store.addError(`${msg.payload.objectName}: ${msg.payload.error}`);
  }
  /*
   * Total what the run has done so far, rather than waiting for the end.
   *
   * These two numbers used to be written exactly twice: zeroed when the run
   * started and filled in by `autopilot:completed`. In between, a run of two
   * waves showed "0 / 243 records" and "0 / 131 API calls" for its whole
   * length, under a panel headed "live stats". Records are summed from the
   * nodes rather than accumulated, so a status a node reaches twice — the
   * handler reconciles every node once the run ends — cannot count twice.
   */
  const settled = useAutopilotStore.getState().graph?.nodes ?? [];
  const recordsProcessed = settled.reduce(
    // `successCount` is where the store records what a node wrote.
    (sum, node) => sum + (node.status === 'completed' ? (node.successCount ?? 0) : 0),
    0,
  );
  store.updateLiveStats({
    ...(saidAfterTheStop(msg) ? {} : { currentWave: waveUnderWay() }),
    recordsProcessed,
    ...(msg.payload.apiCallsUsed !== undefined
      ? { apiCallsUsed: store.liveStats.apiCallsUsed + msg.payload.apiCallsUsed }
      : {}),
  });
}

/**
 * Whether the run is held, as the extension says it: paused, or let go on,
 * from Live Operations as from the page, which said it paused while it wrote.
 * One the extension did not find under way is not held.
 */
export function applyRunHeld({ payload }: AutopilotPauseResponse | AutopilotResumeResponse): void {
  const store = useAutopilotStore.getState();
  // Another panel's run, or one that has ended.
  if (!store.run || payload.requestId !== store.run.requestId) return;
  store.setExecutionStatus(payload.success && payload.paused ? 'paused' : 'executing');
}

/** A run's end, and what its result says. */
export function applyRunCompleted(msg: AutopilotCompleted): void {
  const store = useAutopilotStore.getState();
  // Another panel's run: its answer reaches every open panel.
  if (msg.correlationId && msg.correlationId !== store.run?.requestId) return;
  if (store.targetOrgId) {
    const checkpoint = runCheckpointOf(msg.payload.checkpoint);
    store.setRunEnd({
      orgId: store.targetOrgId,
      startedAt: new Date(msg.timestamp - msg.payload.totalElapsedMs).toISOString(),
      endedAt: new Date(msg.timestamp).toISOString(),
      objects: store.plan?.waves.flatMap((wave) => wave.objects.map(String)) ?? [],
      ...(checkpoint ? { checkpoint } : {}),
    });
  }
  store.setRunOutcome(msg.payload);
  store.setRun(null);
  store.setExecutionStatus('completed');
  store.setStep('completed');
  store.updateLiveStats({
    recordsProcessed: msg.payload.totalSuccessCount,
    recordsTotal: msg.payload.totalRecords,
    apiCallsUsed: msg.payload.totalApiCalls,
    elapsedMs: msg.payload.totalElapsedMs,
  });
}

/** What an error that ended the run says beside its words. */
export function applyRunError(msg: AutopilotRunError): void {
  const store = useAutopilotStore.getState();
  // A run refused for what its target has left says it in figures, read
  // again as it was refused: the review shows them, and Fit to storage.
  if (isAutopilotPlanWriteGate(msg.payload.writeGate)) {
    store.setWriteGate(msg.payload.writeGate);
  }
  const checkpoint = runCheckpointOf(msg.payload.checkpoint);
  if (!checkpoint || !store.targetOrgId) return;
  store.setRunEnd({
    orgId: store.targetOrgId,
    // An error carries no time of its own for the run's start.
    startedAt: new Date(store.run?.sentAt ?? msg.timestamp).toISOString(),
    endedAt: new Date(msg.timestamp).toISOString(),
    objects: store.plan?.waves.flatMap((wave) => wave.objects.map(String)) ?? [],
    checkpoint,
  });
}

/** Give the review back, with why the run ended before its result. */
export function backToReview(words: string): void {
  const store = useAutopilotStore.getState();
  store.setRun(null);
  store.setExecutionStatus('failed');
  store.addError(words);
  store.setStep('review');
}

/**
 * The error of a run this page did not send its request for: the page that
 * did was left, and its wait went with it.
 */
export function applyLeftRunError(msg: AutopilotRunError): void {
  const { code, words } = handlerErrorWords('autopilot:execute', 'autopilot:error', msg.payload);
  applyRunError(msg);
  backToReview(runRefusalWords(code, sourceRefusalOf(msg.payload.source)) ?? words);
}

/**
 * Follow the run under way while the page is not drawn.
 *
 * @returns Stops following it: the page is drawn again.
 */
export function followRunWhileAway(): () => void {
  const subscriptions = [
    subscribeToMessages<AutopilotNodeProgress>('autopilot:node-progress', applyNodeProgress),
    subscribeToMessages<AutopilotPauseResponse>('autopilot:pause:response', applyRunHeld),
    subscribeToMessages<AutopilotResumeResponse>('autopilot:resume:response', applyRunHeld),
    subscribeToMessages<AutopilotCompleted>('autopilot:completed', applyRunCompleted),
    subscribeToMessages<AutopilotRunError>('autopilot:error', (msg) => {
      const { run } = useAutopilotStore.getState();
      if (run && msg.correlationId === run.requestId) applyLeftRunError(msg);
    }),
  ];
  return () => {
    for (const unsubscribe of subscriptions) unsubscribe();
  };
}
