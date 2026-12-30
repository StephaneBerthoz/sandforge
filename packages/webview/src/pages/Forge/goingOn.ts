/**
 * What goes on from a run: the retry of what it could not write, and its
 * resume where it stopped. Started from its results, or from its line in the
 * history, which opens it first (`openRun`): refused, both come back to those
 * results, where the run is still the one to go on from or to take back.
 */
import type {
  ForgeConfig,
  ForgeExecuteRequest,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeResumeRunRequest,
} from '@sandforge/shared';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { actStarted } from '../../hooks/useOutcomeFocus';
import { useForgeStore, type ForgeRetryOrigin } from '../../stores/useForgeStore';
import { useForgeRunGateStore } from './runGate';
import { graphAsRan } from './runLeft';

/** The run the results show, and what it ran. */
interface Shown {
  graph: ForgeGraph;
  config: ForgeConfig;
  result: ForgeExecutionResult;
}

/**
 * Send what goes on from the results on screen, and show it run. The screen is
 * kept as it stands, for a refusal to come back to: its statuses are what says
 * what failed.
 *
 * @param send - Sends the request, given the graph with each object to start.
 */
function goOn(how: ForgeRetryOrigin['how'], send: (shown: Shown) => string): void {
  const { graph, config, result, ...shown } = useForgeStore.getState();
  if (!graph || !config || !result) return;
  const from: ForgeRetryOrigin = {
    how,
    config,
    graph,
    statusesBeyondGraph: shown.statusesBeyondGraph,
    runError: shown.runError,
    stoppedAt: shown.stoppedAt,
    logs: shown.logs,
    runClock: shown.runClock,
  };
  // A new run, from the statuses up, as Review starts one.
  shown.resetNodeStatuses();
  // Why the run before stopped at its gate is that run's: this one has its own.
  useForgeRunGateStore.getState().clear();
  const store = useForgeStore.getState();
  actStarted();
  store.setExecutionRequestId(send({ graph: store.graph ?? graph, config, result }));
  store.markRetry(from);
  store.setPhase('execution');
}

/**
 * Retry what failed: the clone run again against what the run on screen wrote.
 * The objects that failed need what their rows point at, which that run wrote
 * and a new run would write a second time, and in a clone of one record their
 * rows are only known by reading the clone from its root again. So the
 * extension reads it as that run did, links each row it wrote to the record it
 * made of it, and writes the others — the objects that failed, those skipped
 * for want of them, and a row refused among rows that went in — filling in the
 * lookups the run had to leave empty at them.
 *
 * @param fix - A setting the retry runs with. It is the retry's
 *   configuration from then on: its results, a template saved from them and a
 *   retry of it carry the fix.
 */
export function retryRun(fix?: Partial<ForgeConfig>): void {
  goOn('retry', ({ graph, config, result }) => {
    const retried = fix ? { ...config, ...fix } : config;
    if (fix) useForgeStore.setState({ config: retried });
    const { anonymizationRules, fileCopy, muteAutomation } = useForgeStore.getState();
    // What Review sends, and the run it retries.
    return sendBridgeMessage<ForgeExecuteRequest['payload']>('forge:execute', {
      graph,
      config: retried,
      anonymizationRules,
      ...(fileCopy.enabled
        ? {
            files: { maxFileSizeMB: fileCopy.maxFileSizeMB, acceptedAsIs: fileCopy.acceptedAsIs },
          }
        : {}),
      retryOf: result.forgeId,
      // Muted as the run it retries was asked to be, from Review's box.
      ...(muteAutomation ? { muteAutomation: true } : {}),
    });
  });
}

/**
 * Take the run on screen up where it stopped. The extension runs it as its
 * journal says it was set up, and refuses it when the clone shown was set up
 * otherwise since, or when the org it wrote to is no longer that org.
 */
export function resumeRun(): void {
  goOn('resume', ({ graph, config, result }) => {
    // Muted as the run it takes up was asked to be, from Review's box, which a
    // journal of an earlier version does not keep.
    const { muteAutomation } = useForgeStore.getState();
    return sendBridgeMessage<ForgeResumeRunRequest['payload']>('forge:resume-run', {
      forgeId: result.forgeId,
      graph,
      config,
      ...(muteAutomation ? { muteAutomation: true } : {}),
    });
  });
}

/** Open a run of the history on its results, as the store holds them. */
function open(run: ForgeExecutionResult): boolean {
  return useForgeStore.getState().openRun(run, graphAsRan(run));
}

/** {@link retryRun}, of a run of the history, as it was asked to run (`choices`). */
export function retryFromHistory(run: ForgeExecutionResult): void {
  if (open(run)) retryRun();
}

/**
 * {@link resumeRun}, of a run of the history: named alone, the page holding no
 * clone to compare with its journal's.
 */
export function resumeFromHistory(run: ForgeExecutionResult): void {
  if (!open(run)) return;
  goOn('resume', ({ result }) =>
    sendBridgeMessage<ForgeResumeRunRequest['payload']>('forge:resume-run', {
      forgeId: result.forgeId,
    }),
  );
}
