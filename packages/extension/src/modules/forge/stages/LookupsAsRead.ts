/**
 * Of the lookups a run still owes once it has written everything, those at a
 * record it never read that the target holds under the id the source gives it.
 *
 * A run of whole tables sends a lookup that can name several objects as read
 * when the target holds the record it names, which two sandboxes of one
 * production share (`TargetHolds.ts`). At an object the run reads after the
 * row, it could not ask yet: the lookup waited for the record to be written.
 * One the run's filter left out never is, and the lookup was left empty where
 * the same row, written after that object, went with it.
 */
import { EMAIL_MESSAGE } from '../../../core/common/platformRecords.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import type { TargetHeldLookup } from './TargetHolds.js';

/** What {@link owedAsRead} asks the run. */
export interface AskedOfTheRun {
  /** Whether the run sends as read the ids the target holds (`referenceFallback: 'keep'`). */
  readonly keepsIds: boolean;
  /** The lookup of the source an owed one was read in; none when the run cannot tell. */
  readonly lookupOf: (update: PendingFkUpdate) => TargetHeldLookup | undefined;
  /** Of the ids `rows` carry in `lookups`, those the target said it holds. */
  readonly heldOf: (
    lookups: readonly TargetHeldLookup[],
    rows: readonly Record<string, unknown>[],
  ) => Promise<ReadonlySet<string>>;
}

/**
 * Those of `outside`, lookups owed at records the run never read, to fill in
 * with the id they were read with. None that only an insert sets, nor any of
 * an email, which takes no update once sent: they stay empty, and are said to.
 */
export async function owedAsRead(
  outside: readonly PendingFkUpdate[],
  { keepsIds, lookupOf, heldOf }: AskedOfTheRun,
): Promise<ReadonlySet<PendingFkUpdate>> {
  const asked = new Map<PendingFkUpdate, TargetHeldLookup>();
  for (const update of keepsIds ? outside : []) {
    if (update.insertOnly || update.objectApiName === EMAIL_MESSAGE) continue;
    const lookup = lookupOf(update);
    if (lookup?.referenceTo && lookup.referenceTo.length > 1) asked.set(update, lookup);
  }
  if (asked.size === 0) return new Set();
  const held = await heldOf(
    [...new Set(asked.values())],
    [...asked].map(([{ sourceRefId }, { name }]) => ({ [name]: sourceRefId })),
  );
  return new Set([...asked.keys()].filter(({ sourceRefId }) => held.has(sourceRefId)));
}
