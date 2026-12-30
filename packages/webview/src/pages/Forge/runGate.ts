import { forgeRunGateStopOf } from '@sandforge/shared';
import { useForgeRunGateStore } from '../../stores/useForgeRunGateStore';
import { sampleBudgetOf, useForgeStore } from '../../stores/useForgeStore';
import { runCheckpointOf } from '../../utils/runCheckpoint';

export { useForgeRunGateStore } from '../../stores/useForgeRunGateStore';
export type { ForgeGoingOnRefused } from '../../stores/useForgeRunGateStore';

/**
 * Take the error of a retry or a resume that says nothing it created: refused
 * before it began — too soon after a call its target may still be running, its
 * org replaced since —, or stopped before its first record. It stayed on the
 * execution screen, whose one way on was Review: run from there, the clone
 * wrote a second time what the run it was to go on from had written, and that
 * run's results, with their retry and their removal, were gone.
 */
function takeGoingOnRefused(forge: ReturnType<typeof useForgeStore.getState>): void {
  const { retrying, result, runError, phase } = forge;
  if (phase !== 'execution' || !retrying || !result || !runError || runError.stoppedRun) return;
  const { message, code, cancelled } = runError;
  useForgeRunGateStore.getState().setRefused({
    how: retrying.how,
    forgeId: result.forgeId,
    message,
    ...(code ? { code } : {}),
    ...(cancelled ? { cancelled } : {}),
  });
  forge.backToResults();
}

/**
 * Take the error of a run stopped at its gate: keep why, and go back to
 * Review, or, for a retry, to the results it was started from. Only the run
 * on screen counts, as the store's own listener counts it; every panel
 * receives every panel's messages.
 *
 * The store's listener has taken the error first — it is registered when the
 * store's module loads, before this one, which imports it — and holds the
 * run as stopped on it: Review is where a stopped run goes back to. A retry
 * went there too, and Review's Execute then started a new clone over the
 * records the run it retried had written.
 */
export function takeGateStop(event: MessageEvent): void {
  // SECURITY: Validate origin — only accept messages from the VSCode webview host.
  if (event.origin && !event.origin.startsWith('vscode-webview://')) return;
  const data = event.data as
    | { type?: unknown; correlationId?: unknown; payload?: unknown }
    | null
    | undefined;
  if (!data || typeof data !== 'object' || data.type !== 'forge:execute:error') return;
  const payload = data.payload as
    | { gate?: unknown; checkpoint?: unknown; sampleOffer?: unknown; message?: unknown }
    | undefined;
  const forge = useForgeStore.getState();
  if (forge.executionRequestId === null || forge.executionRequestId !== data.correlationId) return;
  const stop = forgeRunGateStopOf(payload?.gate);
  if (!stop) {
    takeGoingOnRefused(forge);
    return;
  }
  useForgeRunGateStore.getState().setStop(stop, {
    // As the run was sent: Review's option has not moved since, it is not on screen.
    checkpointAsked: forge.checkpointFirst,
    checkpoint: runCheckpointOf(payload?.checkpoint),
    sampleOffer: sampleBudgetOf(payload?.sampleOffer),
    said: typeof payload?.message === 'string' ? payload.message : undefined,
  });
  if (forge.retrying && forge.result) forge.backToResults();
  else forge.reviewAgain();
}

// HMR-safe listener registration, as the store registers the run's: re-imported
// by a hot replace, the module would otherwise stack a listener per reload.
let gateListenerRegistered = false;
function registerGateListener(): void {
  if (gateListenerRegistered || typeof window === 'undefined') return;
  gateListenerRegistered = true;
  window.addEventListener('message', takeGateStop);
  if (typeof import.meta !== 'undefined' && import.meta.hot) {
    import.meta.hot.dispose(() => {
      window.removeEventListener('message', takeGateStop);
      gateListenerRegistered = false;
    });
  }
}
registerGateListener();
