/**
 * What a load tells its journal of each call of an insert (`LoadJournal`):
 * the call before it goes, then what it created once it answers.
 *
 * Written at the answer alone, a load killed while a call was under way left
 * a journal that named what the calls before it created, and nothing of the
 * call: run for real, the target held 150 contacts of it, which no removal
 * named. The placeholder a load creates for a required lookup goes through
 * the same two lines as every other record.
 */

import type { OperationOutcome } from '../sync/DataSync.js';
import type { WriterCalls } from '../sync/BulkDataWriter.js';
import type { UnmatchedWrites } from '../sync/unmatchedWrites.js';
import { updateCallsKept } from '../sync/updateCalls.js';
import type { LoadJournal } from './types.js';

/**
 * The hooks of an insert (`FrozenDmlWriter.insert`), in the order it takes
 * them. The second hands back the promise of the call's line in the journal
 * (`LoadJournal.sending`), which the writer waits on before the call goes;
 * so does the third of the line naming a Bulk API job, before the job is
 * closed. Nothing without a journal.
 */
export type InsertJournalCalls = [
  onAnswered: (
    offset: number,
    outcomes: readonly OperationOutcome[],
    at?: readonly number[],
    unmatched?: UnmatchedWrites,
  ) => void,
  onSending: (
    rows: number,
    sent?: ReadonlyArray<Record<string, unknown>>,
  ) => Promise<void> | undefined,
  onUnanswered: {
    opened: (rows: number, jobId: string) => Promise<void> | undefined;
    broken: (rows: number) => void;
  },
];

/**
 * The hooks that keep in the load's journal each call of an insert of
 * `rows`, in the order the insert sends them: the call before it goes, and
 * the records it created as it answers, each by the key of its row — the
 * call's first at `offset`, or each at its own place (`at`) for rows sent
 * out of their order — with its id in the target, in one line a call.
 * Nothing without a journal.
 *
 * A record a Bulk API job created that no row was matched to is kept with
 * them, keyed by the job and its own id, as no row names it: a job read back
 * once its load stopped names its records by the job too (`answerJob`). In the log alone, no
 * removal, no sweep and no reload's purge took it.
 *
 * @param onUnmatched - Told such records, each by that key with its id: what
 *   the load keeps of them in its mapping, journal or not.
 */
export function journalCallsOf(
  journal: LoadJournal | undefined,
  objectApiName: string,
  rows: ReadonlyArray<{ referenceId: string }>,
  onUnmatched?: (records: ReadonlyArray<readonly [key: string, id: string]>) => void,
): InsertJournalCalls {
  return [
    (offset, outcomes, at, unmatched) => {
      const ofNoRow = (unmatched?.created ?? []).map(
        (id) => [`job:${unmatched?.job ?? ''}:${id}`, id] as const,
      );
      journal?.created(objectApiName, [
        ...outcomes.flatMap((outcome, index): Array<readonly [string, string]> => {
          const place = at ? at[index] : offset + index;
          const row = place === undefined ? undefined : rows[place];
          return outcome.success && outcome.id && row ? [[row.referenceId, outcome.id]] : [];
        }),
        ...ofNoRow,
      ]);
      if (ofNoRow.length > 0) onUnmatched?.(ofNoRow);
    },
    (count, sent) => journal?.sending(objectApiName, count, undefined, sent),
    {
      opened: (count, jobId) => journal?.sending(objectApiName, count, jobId),
      broken: (count) => journal?.broken(objectApiName, count),
    },
  ];
}

/**
 * The hooks that keep in the load's journal each call of an update while it
 * is out (`LoadJournal.updating`), as the only argument they are: nothing
 * without a journal that keeps them.
 */
export function updateCallsOf(journal: LoadJournal | undefined): [calls?: WriterCalls] {
  if (!journal?.updating) return [];
  return [updateCallsKept((objectApiName, records) => journal.updating?.(objectApiName, records))];
}
