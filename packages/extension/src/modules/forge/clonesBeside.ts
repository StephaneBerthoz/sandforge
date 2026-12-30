/**
 * What a run is told of the clones of this machine beside it that no list of
 * their records says: the calls a clone's journal names no answer of, and the
 * clones no history holds yet, still writing in another window or killed there.
 */

import type { ForgeExecutionResult, ForgeRemovalPlan } from '@sandforge/shared';
import type { LocalRun } from '../../bridge/handlers/removalSweep.js';
import type { ForgeRunJournal } from './ForgeRunJournal.js';
import { unansweredWrite, withLastCall, type Span } from './runsBesideCalls.js';
import { isOfTheOtherSide, runsNotedIn, type StorageWrittenOptions } from './storageWritten.js';

/** What a clone does, by its action in the audit trail. */
const CLONE = 'forge_execute';

/** A clone of the history, or the plan kept of one it dropped, as far as its journal is told. */
type KeptClone = Pick<ForgeExecutionResult, 'forgeId' | 'status' | 'journalId'> &
  Pick<ForgeRemovalPlan, 'inJournal'>;

/**
 * The calls and the Bulk API jobs the journal of a clone names no answer of,
 * as a run beside it is told of them; nothing for a journal that has none. One
 * that cannot be read may have some: what they wrote is named nowhere.
 */
export function openWritesOfClone(
  journals: Pick<ForgeRunJournal, 'openCallsAt'>,
  file: string,
): Pick<LocalRun, 'action' | 'unanswered' | 'idsUntold' | 'lastCallUntold'> {
  try {
    const unanswered = journals.openCallsAt(file).map(unansweredWrite);
    return unanswered.length > 0 ? { action: CLONE, unanswered } : {};
  } catch {
    return { action: CLONE, idsUntold: true, lastCallUntold: true };
  }
}

/** The clones of this side beside a run: see the module's comment. */
export interface ClonesBeside {
  /** When a clone wrote, with the calls it left open: none of the run told, whose parts share one journal. */
  spanOf(clone: KeptClone, span: Span): Omit<LocalRun, 'ids'>;
  /**
   * The clones noted as begun in an org that never said they ended and that
   * no history holds, each by its journal: a window lists what a closed one
   * left only when its runs are listed. One the history holds may be taken up
   * again in another window: it counts for as long as that one writes.
   */
  notListed(orgId: string | undefined, options?: StorageWrittenOptions): LocalRun[];
}

/**
 * @param clones - Those the history and the plans hold.
 * @param told - The clone they are told to, by its `forgeId`, when it is one.
 * @param within - Whether one that wrote in a span counts: its journal is read then alone.
 */
export function clonesBeside(
  clones: readonly KeptClone[],
  told: string | undefined,
  journals: Pick<ForgeRunJournal, 'openCallsAt' | 'pathOf'> | undefined,
  within: (span: Span) => boolean,
): ClonesBeside {
  const journalOf = ({ journalId, inJournal }: KeptClone) => journalId ?? inJournal?.journalId;
  const listed = new Set(clones.map(journalOf));
  const itself = clones.filter(({ forgeId }) => forgeId === told).map(journalOf)[0];
  return {
    spanOf: (clone, span) => {
      const id = journalOf(clone);
      if (!journals || id === undefined || id === itself) return span;
      // Its last call may have run on past its last write.
      const until = withLastCall({ ...span, lastCallUntold: true });
      if (clone.status === 'success' || !within(until)) return span;
      return { ...span, ...openWritesOfClone(journals, journals.pathOf(id)) };
    },
    notListed: (orgId, options) =>
      (orgId === undefined ? [] : runsNotedIn(orgId, options)).flatMap(
        ({ id, action, side, from, to, unended }): LocalRun[] =>
          action !== CLONE ||
          isOfTheOtherSide({ ...(side ? { side } : {}) }) ||
          !unended ||
          id === itself ||
          (listed.has(id) && unended.stopped)
            ? []
            : [{ ids: [], idsUntold: true, action, from, to, unended }],
      ),
  };
}
