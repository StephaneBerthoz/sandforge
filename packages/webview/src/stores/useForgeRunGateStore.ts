import { create } from 'zustand';
import type { ForgeRunGateStop, RunCheckpointInfo, WholeOrgSampleBudget } from '@sandforge/shared';
import type { ForgeRetryOrigin, ForgeRunError } from './useForgeStore';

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
 * screen on an error. The stop is kept here until the notice is dismissed, or
 * another run is set up or starts: `useForgeStore` forgets it there, the one
 * way in of every start — Execute, a simulation, Clone directly, a retry, a
 * run taken up from its results or from the history — and of every set-up,
 * from the form, the last graph or another page. Left to each button, the one
 * that takes a run up from the history kept it, and its results said both that
 * a record was copied and that the clone was cancelled before it wrote any.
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
  /** Forget it: another run is set up or starts, or the notice is dismissed. */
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
