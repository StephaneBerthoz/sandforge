/**
 * What a resume of a set sends for the records its slices hold on their lists
 * (`refusedRows.ts`), those the org refused: it reads them again and writes
 * them again, slice by slice, before anything else.
 *
 * Left out of what a resume was said to take, they stopped it short: over 382
 * contacts of which the org refused 5, in three slices, the last check was
 * said to take 22 requests, and the resume given 23 sent them on its retries
 * and stopped before the check, as the next one did.
 */

import { TOOLING_REQUEST_WEIGHT } from '../../../core/precheck/orgKindLive.js';
import type { HistoryPurge } from '../maskingHistory.js';
import type { MaskingTally } from '../maskingTally.js';
import type { BackupSet, BackupSetObject } from './backupSet.js';
import { lateReadsIn } from './lateRows.js';
import {
  END_OF_OBJECT_REQUESTS,
  firstSliceRequests,
  LAST_CHECK_REQUESTS,
  SLICE_WRITE_BATCH,
  type SliceAhead,
} from './slicePlan.js';

/** What the updates of an object send beside themselves. */
type ReadsBeside = Pick<SliceAhead, 'duplicateRule' | 'peopleReads'>;

/** The records on the lists of an object's slices. */
function refusedIn(entry: Pick<BackupSetObject, 'slices'>): number {
  return entry.slices.reduce((sum, { refused }) => sum + refused, 0);
}

/** The updates that try them again: each slice's on their own, two hundred records each. */
function batchesIn(entry: Pick<BackupSetObject, 'slices'>): number {
  return entry.slices.reduce((sum, { refused }) => sum + Math.ceil(refused / SLICE_WRITE_BATCH), 0);
}

/**
 * What trying those records again sends: of each two hundred of a slice, their
 * read and those of whom their texts are about, their update, and as many more
 * as a phone or an email written another way took so far; the rules that
 * refused them, read once; and, of an object with a duplicate rule, the org's
 * clock and the two reads of what it wrote.
 */
function retriesOf(
  entry: Pick<BackupSetObject, 'slices' | 'sentAgain' | 'rulesRead'>,
  { duplicateRule, peopleReads = 0 }: ReadsBeside,
): NonNullable<SliceAhead['retries']> {
  const batches = batchesIn(entry);
  return {
    updates: batches * (1 + (entry.sentAgain ?? 0)),
    reads:
      batches * (1 + peopleReads) +
      TOOLING_REQUEST_WEIGHT * (entry.rulesRead ?? 0) +
      (duplicateRule ? 3 : 0),
  };
}

/** Keep in `entry` what a run found that trying its refused records again takes: the most any did. */
export function keepRetries(
  entry: Pick<BackupSetObject, 'sentAgain' | 'rulesRead'>,
  tally: Pick<MaskingTally, 'sentAgain' | 'rulesRead'>,
): void {
  for (const what of ['sentAgain', 'rulesRead'] as const) {
    const most = Math.max(entry[what] ?? 0, tally[what] ?? 0);
    if (most > 0) entry[what] = most;
  }
}

/**
 * An object as a run takes it up: what its slices hold on their lists, which
 * goes first, apart from the rows it has still to mask.
 *
 * @param entry - The object as the set resumed keeps it; undefined of a run that begins.
 * @param rows - Every row left of it, those on the lists among them.
 */
export function aheadOf(
  entry: BackupSetObject | undefined,
  rows: number,
  beside: ReadsBeside,
): SliceAhead {
  const refused = entry ? refusedIn(entry) : 0;
  const lateReads = entry ? lateReadsIn(entry) : 0;
  return {
    rows: Math.max(0, rows - refused),
    ended: entry ? entry.done : rows === 0,
    duplicateRule: beside.duplicateRule,
    peopleReads: beside.peopleReads,
    ...(entry && refused > 0 ? { retries: retriesOf(entry, beside) } : {}),
    ...(lateReads > 0 ? { lateReads } : {}),
    ...(entry?.done && entry.lateCounted !== true ? { checkedFirst: true as const } : {}),
  };
}

/** What is left of a set whose slices were all gone through, and what its resume sends for it. */
export interface ToLastCheck {
  /** The most the check alone takes, the end of an object not read to it yet found first. */
  requests: number;
  /** The records on the lists of its slices, which the resume sends again before the check. */
  refused: number;
  /** The records whose lines of field history are still to delete, which it does before it too. */
  historyOf: number;
  /** What the resume sends in all, to the end of the check. */
  inAll: number;
}

/**
 * What the resume of a set whose slices were all gone through sends until it
 * made the last check: the reads of a run before it writes, the records the
 * org refused tried again, the field history not deleted yet, and the check.
 *
 * @param run.before - What the run that ends sent before its first write.
 * @param run.lease - What the mute it holds as it writes sends; a resume with nothing to write mutes nothing.
 * @param run.purge - Of a run that deletes field history, what it has still to delete.
 * @param run.besideOf - What the updates of an object send beside themselves; asked of those with
 *   a record on a list, which the run has just tried.
 */
export async function toLastCheck(
  set: Pick<BackupSet, 'objects' | 'size'>,
  run: {
    before: number;
    lease: number;
    pageSize: number;
    purge?: Pick<HistoryPurge, 'pending' | 'requestsFor'>;
    besideOf: (objectApiName: string) => Promise<ReadsBeside>;
  },
): Promise<ToLastCheck> {
  const { objects, size } = set;
  const { before, lease, pageSize, purge, besideOf } = run;
  const toEnd = objects.filter((entry) => !entry.done).length;
  const pending = purge?.pending() ?? [];
  const ahead: SliceAhead[] = [];
  let refused = 0;
  let deletes = 0;
  let late = 0;
  let first = 0;
  for (const entry of objects) {
    const { objectApiName } = entry;
    const listed = refusedIn(entry);
    refused += listed;
    const taken = aheadOf(entry, listed, listed > 0 ? await besideOf(objectApiName) : {});
    ahead.push(taken);
    late += taken.lateReads ?? 0;
    if (taken.checkedFirst) first += taken.lateReads ?? 0;
    const ids = pending.find((of) => of.objectApiName === objectApiName)?.ids.length ?? 0;
    deletes +=
      purge?.requestsFor(objectApiName, batchesIn(entry) + Math.ceil(ids / SLICE_WRITE_BATCH)) ?? 0;
  }
  return {
    requests: toEnd * END_OF_OBJECT_REQUESTS + LAST_CHECK_REQUESTS * objects.length + late,
    refused,
    historyOf: pending.reduce((sum, { ids }) => sum + ids.length, 0),
    inAll:
      before +
      // A resume counts in two reads, not one, each object read to its end.
      (objects.length - toEnd) +
      first +
      (refused > 0 ? lease : 0) +
      deletes +
      firstSliceRequests(ahead, { size, pageSize, resumes: true }),
  };
}
