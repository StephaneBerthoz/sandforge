import { useEffect } from 'react';
import { create } from 'zustand';

/** What a removal did of what a run wrote, as the pages that show the run's results read it. */
export interface RunDeletion {
  /** When the last removal of the run ended, an ISO date. */
  at: string;
  /** Whether it left nothing of what the run wrote. */
  whole: boolean;
  /** Set for a run that also wrote over or deleted records, which its removal gives back. */
  gaveBack?: true;
  /** Set once no call of the run is left without its answer: a removal settled the one it named. */
  callSettled?: true;
}

interface RunDeletionState {
  byRun: Readonly<Record<string, RunDeletion>>;
  note: (runId: string, deletion: RunDeletion | undefined) => void;
}

/**
 * The runs whose records were deleted since, by the run's id: the card that
 * removes a run's records says it, and the results of that run beside it read
 * it. They went on saying, under "100 deleted, none left", that the records
 * stayed and could be opened, verified and kept in a checkpoint.
 */
export const useRunDeletionStore = create<RunDeletionState>((set) => ({
  byRun: {},
  note: (runId, deletion) =>
    set((state) => {
      const before = state.byRun[runId];
      if (
        before?.at === deletion?.at &&
        before?.whole === deletion?.whole &&
        before?.gaveBack === deletion?.gaveBack &&
        before?.callSettled === deletion?.callSettled
      ) {
        return state;
      }
      const byRun = { ...state.byRun };
      if (deletion) byRun[runId] = deletion;
      else delete byRun[runId];
      return { byRun };
    }),
}));

/** What a removal did of what the run wrote; nothing while none has. */
export function useRunDeletion(runId: string | undefined): RunDeletion | undefined {
  return useRunDeletionStore((state) => (runId === undefined ? undefined : state.byRun[runId]));
}

/**
 * Say, from the card that removes a run's records, what became of them:
 * `undefined` while that card has not read it.
 */
export function useNoteRunDeletion(
  runId: string,
  deletion: RunDeletion | 'none' | undefined,
): void {
  const note = useRunDeletionStore((state) => state.note);
  const at = typeof deletion === 'object' ? deletion.at : deletion;
  const whole = typeof deletion === 'object' && deletion.whole;
  const gaveBack = typeof deletion === 'object' && deletion.gaveBack === true;
  const callSettled = typeof deletion === 'object' && deletion.callSettled === true;
  useEffect(() => {
    if (at === undefined) return;
    note(
      runId,
      at === 'none'
        ? undefined
        : {
            at,
            whole,
            ...(gaveBack ? { gaveBack: true } : {}),
            ...(callSettled ? { callSettled: true } : {}),
          },
    );
  }, [runId, at, whole, gaveBack, callSettled, note]);
}
