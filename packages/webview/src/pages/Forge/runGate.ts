import { create } from 'zustand';
import { forgeRunGateStopOf } from '@sandforge/shared';
import type { ForgeRunGateStop, RunCheckpointInfo, WholeOrgSampleBudget } from '@sandforge/shared';
import {
  sampleBudgetOf,
  useForgeStore,
  type ForgeRetryOrigin,
  type ForgeRunError,
} from '../../stores/useForgeStore';
import { runCheckpointOf } from '../../utils/runCheckpoint';

/** A retry or a resume of the run `forgeId` that wrote nothing it says of. */
export interface ForgeGoingOnRefused extends Pick<ForgeRunError, 'message' | 'code' | 'cancelled'> {
  how: ForgeRetryOrigin['how'];
  /** The run it was to go on from, whose results are on screen again. */
  forgeId: string;
}

/**
 * Why the last run stopped at its gate — the checks the extension makes
 * between Execute and the first record a run writes — for Review to say.
 *
 * A run refused there, or cancelled at one of its questions, wrote nothing
 * and failed nothing: the page goes back to where it was sent from — Review,
 * or the results a retry was started from — rather than holding the execution
 * screen on an error. The stop is kept here until the next run starts or the
 * notice is dismissed.
 */
export interface ForgeRunGateState {
  stop: ForgeRunGateStop | null;
  /**
   * Why a retry or a resume ended on an error that names nothing it created,
   * over the results it goes back to. Undefined for any other end.
   */
  refused: ForgeGoingOnRefused | undefined;
  /**
   * Whether the run that stopped was asked to take a checkpoint first: a run
   * past the day's API requests counts one among them only then.
   */
  checkpointAsked: boolean;
  /** What became of a checkpoint the run had taken when it stopped, when its error says. */
  checkpoint: RunCheckpointInfo | undefined;
  /**
   * Of a clone of every record of the whole org refused for its data
   * storage, what a sample of it may take of the same storage: the notice
   * offers to copy a sample that fits instead. Undefined for any other stop.
   */
  sampleOffer: WholeOrgSampleBudget | undefined;
  /**
   * Of a draw refused (`SAMPLE_DRAW_INVALID`, `SAMPLE_DRAW_EMPTY`), what the
   * extension said of it: each problem — a field, a condition, a window —
   * in its words or the source's, and the way out where the page sets it.
   * The stop says the code alone, and the notice's sentence could only list
   * what may be wrong. Undefined for any other stop.
   */
  said: string | undefined;
  /**
   * Whether the notice has been brought into view and handed the keyboard
   * for this stop. Once per stop: the page drawn again with the same stop —
   * left and come back to — does not scroll to it again.
   */
  revealed: boolean;
  /** Keep why a run stopped at its gate, yet to be brought into view. */
  setStop: (
    stop: ForgeRunGateStop,
    run?: {
      checkpointAsked: boolean;
      checkpoint?: RunCheckpointInfo | undefined;
      sampleOffer?: WholeOrgSampleBudget | undefined;
      said?: string | undefined;
    },
  ) => void;
  /** Keep why a retry or a resume was refused, yet to be brought into view. */
  setRefused: (refused: ForgeGoingOnRefused) => void;
  /** Say the notice of this stop has been brought into view. */
  markRevealed: () => void;
  /** Forget it: a run starts, or the notice is dismissed. */
  clear: () => void;
}

/** The stops whose message the notice shows: a draw refused, by what refused it. */
const SAID_OF: ReadonlySet<ForgeRunGateStop['code']> = new Set([
  'SAMPLE_DRAW_INVALID',
  'SAMPLE_DRAW_EMPTY',
]);

/** The most of a message the notice shows: the problems of a draw, every one at once. */
const SAID_MOST = 4_000;

/** Nothing to say of the last run. */
const NOTHING_KEPT = {
  stop: null,
  refused: undefined,
  checkpointAsked: false,
  checkpoint: undefined,
  sampleOffer: undefined,
  said: undefined,
  revealed: false,
} satisfies Partial<ForgeRunGateState>;

/** Zustand store for why the last Forge run stopped at its gate. */
export const useForgeRunGateStore = create<ForgeRunGateState>((set) => ({
  ...NOTHING_KEPT,
  setStop(stop, run) {
    const said = run?.said?.trim();
    set({
      stop,
      refused: undefined,
      checkpointAsked: run?.checkpointAsked ?? false,
      checkpoint: run?.checkpoint,
      sampleOffer: stop.code === 'STORAGE_EXCEEDED' ? run?.sampleOffer : undefined,
      said: SAID_OF.has(stop.code) && said ? said.slice(0, SAID_MOST) : undefined,
      revealed: false,
    });
  },
  setRefused(refused) {
    set({ ...NOTHING_KEPT, refused });
  },
  markRevealed() {
    set({ revealed: true });
  },
  clear() {
    set({ ...NOTHING_KEPT });
  },
}));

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
