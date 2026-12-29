import i18n from 'i18next';
import type {
  AutopilotCompleted,
  AutopilotNodeProgress,
  AutopilotNodeRunStatus,
  AutopilotNodeStatus,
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
 *
 * An object a stop cut short is drawn as skipped, and the run is not done with
 * it: taken for one, a run stopped in its first wave of five ended on "5 / 5".
 */
function waveUnderWay(): number {
  const { plan, graph, run } = useAutopilotStore.getState();
  const waves = plan?.waves ?? [];
  const left = new Set<string>(run?.cutShort);
  for (const node of graph?.nodes ?? []) {
    if (!SETTLED.has(node.status)) left.add(node.objectApiName);
  }
  const at = waves.findIndex((wave) => wave.objects.some((name) => left.has(name)));
  return at === -1 ? waves.length : at + 1;
}

/**
 * Keep that the stop cut an object short, or came before it. One the run was
 * done with already is not: the emails that wait for their task are said
 * stopped once their own wave is written.
 */
function noteCutShort(objectName: string): void {
  const { graph, run, setRun } = useAutopilotStore.getState();
  const node = graph?.nodes.find(({ objectApiName }) => objectApiName === objectName);
  if (!run || !node || SETTLED.has(node.status)) return;
  setRun({ ...run, cutShort: [...(run.cutShort ?? []), objectName] });
}

/** Where a node of the run got to, on the graph and in the run's figures. */
export function applyNodeProgress(msg: AutopilotNodeProgress): void {
  const store = useAutopilotStore.getState();
  const mappedStatus = NODE_STATUS[msg.payload.status] ?? 'pending';
  // Every object is announced as the run starts: the first dates it.
  if (store.run && store.run.startedAt === undefined) {
    store.setRun({ ...store.run, startedAt: Date.now() });
  }
  if (msg.payload.status === 'stopped') noteCutShort(msg.payload.objectName);
  store.updateNodeStatus(msg.payload.objectName, mappedStatus);
  // When the node settled, as the host stamped the message: what the
  // compliance report's timeline says, and nothing else.
  if (mappedStatus === 'completed' || mappedStatus === 'failed' || mappedStatus === 'skipped') {
    store.recordNodeFinish(msg.payload.objectName, mappedStatus, msg.timestamp);
  }
  if (msg.payload.recordCount !== undefined) {
    // A node a skip or a stop cut short did not go through: a recordCount
    // alone drew a skipped node's bar full. Its bar says what it wrote of
    // what it had to.
    const written = msg.payload.recordCount;
    const toWrite = written + (msg.payload.notSent ?? 0);
    const went =
      mappedStatus !== 'skipped' ? 100 : toWrite > 0 ? Math.round((100 * written) / toWrite) : 0;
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
    currenciesReplaced: msg.payload.currenciesReplaced,
    pricesSettled: msg.payload.pricesSettled,
    listPricesLeftOut: msg.payload.listPricesLeftOut,
    cutSinceFit: msg.payload.cutSinceFit,
    recordTypeGiven: msg.payload.recordTypeGiven,
    sentAgainForALock: msg.payload.sentAgainForALock,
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
    currentWave: waveUnderWay(),
    recordsProcessed,
    ...(msg.payload.apiCallsUsed !== undefined
      ? { apiCallsUsed: store.liveStats.apiCallsUsed + msg.payload.apiCallsUsed }
      : {}),
  });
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
