/**
 * The lookups a run sent and left owed (`ForgeRunStore.leftOwed`), looked at
 * in the target before they are sent again.
 *
 * Nobody knows whether the call that carried them set them, and time went by
 * since: a part that takes the run up may come days later. Sent again unseen,
 * one would write over what someone set by hand meanwhile.
 */
import type { ExecutionObjectError, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import type { CycleFkPatchInput } from './CycleFkPatcher.js';
import { LookupsOwed, recordsOwing } from './lookupsOwed.js';
import { heldInTheTarget } from './RetriedRows.js';

/** What a second pass tells `store` of the updates it leaves owed; nothing of a run that keeps no journal. */
export function leftOwedIn(store: ForgeRunStore | undefined): CycleFkPatchInput['onLeftOwed'] {
  if (!store) return undefined;
  return (_objectApiName, update) => {
    for (const field of Object.keys(update)) {
      if (field !== 'Id') store.leftOwed(String(update['Id']), field);
    }
  };
}

/** The run the lookups are owed by. */
export interface RunOwingLookups {
  readonly store: ForgeRunStore | undefined;
  /** The record of the target each source id was given. */
  readonly remapper: { get(sourceId: string): string | undefined };
  readonly errors: ExecutionObjectError[];
}

/** Two ids of one record are the same whichever length they are written in. */
const sameRecord = (a: string, b: string | undefined): boolean =>
  b !== undefined && a.slice(0, 15) === b.slice(0, 15);

/**
 * `owed`, but for the lookups left owed that hold a record by now: the call
 * that carried one set it, or someone did, and it is owed no more. One the
 * target will not say it of stays owed, reported and not sent. One whose
 * record is no longer there is sent: its refusal says so.
 */
export async function lookupsNotSetSince(
  org: { queryRecords: ForgeExecutorDeps['queryRecords']; targetOrgId: string },
  owed: PendingFkUpdate[],
  { store, remapper, errors }: RunOwingLookups,
): Promise<PendingFkUpdate[]> {
  if (!store) return owed;
  const byObject = new Map<string, PendingFkUpdate[]>();
  for (const update of owed) {
    if (!store.wasLeftOwed(update.newId, update.fieldName)) continue;
    const of = byObject.get(update.objectApiName) ?? [];
    of.push(update);
    byObject.set(update.objectApiName, of);
  }
  const settled = new Set<PendingFkUpdate>();
  const setByOthers = new LookupsOwed();
  for (const [objectApiName, updates] of byObject) {
    const { held, unread, why } = await heldInTheTarget(
      org,
      objectApiName,
      updates.map(({ newId }) => newId),
      [...new Set(updates.map(({ fieldName }) => fieldName))],
    );
    const notSaid = new LookupsOwed();
    for (const update of updates) {
      const { newId, fieldName, sourceRefId } = update;
      const key = newId.slice(0, 15);
      if (unread.has(key)) {
        notSaid.add(objectApiName, { Id: newId, [fieldName]: null });
        settled.add(update);
        continue;
      }
      const value = held.get(key)?.[fieldName];
      if (typeof value !== 'string' || value === '') continue;
      settled.add(update);
      if (!sameRecord(value, remapper.get(sourceRefId))) {
        setByOthers.add(objectApiName, { Id: newId, [fieldName]: value });
      }
    }
    if (notSaid.count > 0) errors.push(notSaidReport(objectApiName, notSaid, why));
  }
  if (setByOthers.count > 0) errors.push(...setByOthers.list().map(setByOthersNote));
  return settled.size === 0 ? owed : owed.filter((update) => !settled.has(update));
}

/** The report of the lookups of `objectApiName` the target would not say were still empty: they stay owed. */
function notSaidReport(
  objectApiName: string,
  notSaid: LookupsOwed,
  why = 'no reason given',
): ExecutionObjectError {
  return {
    objectApiName: '__pass2__',
    stage: 'query',
    failedCount: notSaid.count,
    attemptedCount: notSaid.count,
    samples: notSaid
      .list()
      .slice(0, 3)
      .map((lookup) => ({
        recordSummary: `${objectApiName} ${recordsOwing(lookup)}: ${lookup.field} not set`,
        messages: [
          `The target did not say whether it is still empty (${why}): it was not set, which could ` +
            'have written over what someone set since.',
        ],
      })),
    lookupsOwed: notSaid.list(),
  };
}

/** The note on a lookup someone set since the run left it owed. */
function setByOthersNote(lookup: ReturnType<LookupsOwed['list']>[number]): ExecutionObjectError {
  return {
    objectApiName: lookup.objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [
      {
        recordSummary: `${recordsOwing(lookup)}: ${lookup.field}`,
        messages: ['Set to another record since the run left it empty: left as it is.'],
      },
    ],
  };
}
