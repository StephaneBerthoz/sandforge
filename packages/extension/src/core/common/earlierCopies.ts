/**
 * What earlier runs left in a target of the records a run is about to write:
 * the last run that created some the target still holds, and how many of each
 * object, for Quick Sync's preview, a clone and an Autopilot run alike.
 *
 * A run inserts what it reads: started again on the same records, it makes a
 * second copy of each. Sync said so before it wrote, and a clone and an
 * Autopilot run did not: their dry run answered that a real run would go.
 */

import { sanitizeSoqlObjectName, type EarlierCopies } from '@sandforge/shared';
import { withArchivedActivities } from '../../modules/dataops/archivedActivities.js';
import { idLists, isRecordId } from '../../modules/dataops/RecordRemoval.js';
import type { UnansweredRows } from '../../modules/forge/handWorkOfCalls.js';
import { extractErrorMessage } from './extractErrorMessage.js';
import type { PagedReads } from './soqlQueryHelper.js';

/**
 * The most records of one run asked of the target, 200 a request: its objects
 * share them, a clone of a whole org leaving a million. Past its share, the
 * records of an object are taken as there when some of those asked are.
 */
export const EARLIER_COPIES_CHECKED = 10_000;

/** Records of one object a run created, by their id in the target. */
export interface CreatedLeft {
  objectApiName: string;
  ids: readonly string[];
}

/** Of these records of an object, how many the target still holds. */
export type CountInTarget = (objectApiName: string, ids: readonly string[]) => Promise<number>;

/** What a run left, once the target was asked: `unread` is why it could not be. */
export interface StillThere<Run> {
  run: Run;
  objects: Array<{ objectApiName: string; count: number }>;
  /** Per object, the records it sent no answer came for: `EarlierCopies.mayHold`. */
  mayHold?: Array<{ objectApiName: string; count: number }>;
  unread?: string;
}

/** Rows no answer came for, each object once, in the order it first comes. */
function mayHoldOf(rows: readonly UnansweredRows[]): NonNullable<EarlierCopies['mayHold']> {
  const counts = new Map<string, number>();
  for (const { objectApiName, rows: sent } of rows) {
    if (sent > 0) counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + sent);
  }
  return [...counts].map(([objectApiName, count]) => ({ objectApiName, count }));
}

/**
 * The first of `runs` the target still holds records of, and how many. A run
 * whose every record was deleted there by hand is passed over: the one before
 * it may have left its own. One that sent records no answer came for is not:
 * the target may hold them, and cannot be asked for want of their ids.
 *
 * @param runs - The runs kept between the two orgs, newest first.
 * @param leftOf - What a run created of what is about to be written, less
 *   what its removals took, in the order to say it.
 * @param unansweredOf - What a run sent of it no answer came for.
 * @returns The last run that left some, its objects empty when the target
 *   holds none of any run; nothing when no run left any.
 */
export async function lastStillThere<Run>(
  runs: Iterable<Run> | AsyncIterable<Run>,
  leftOf: (run: Run) => readonly CreatedLeft[] | Promise<readonly CreatedLeft[]>,
  countInTarget: CountInTarget,
  unansweredOf: (run: Run) => readonly UnansweredRows[] = () => [],
): Promise<StillThere<Run> | undefined> {
  let last: StillThere<Run> | undefined;
  for await (const run of runs) {
    const left = (await leftOf(run)).filter(({ ids }) => ids.length > 0);
    const mayHold = mayHoldOf(unansweredOf(run));
    if (left.length === 0 && mayHold.length === 0) continue;
    const found: StillThere<Run> = {
      run,
      objects: [],
      ...(mayHold.length > 0 ? { mayHold } : {}),
    };
    const share = Math.max(200, Math.floor(EARLIER_COPIES_CHECKED / left.length));
    for (const { objectApiName, ids } of left) {
      const asked = ids.slice(0, share);
      let count: number;
      try {
        count = await countInTarget(objectApiName, asked);
        if (count > 0) count += ids.length - asked.length;
      } catch (err: unknown) {
        // Not read is not gone: what the run kept is counted, and why is said.
        found.unread ??= extractErrorMessage(err);
        count = ids.length;
      }
      if (count > 0) found.objects.push({ objectApiName, count });
    }
    if (found.objects.length > 0 || mayHold.length > 0) return found;
    last ??= found;
  }
  return last;
}

/** {@link CountInTarget} over a connection: the tasks and events the org archived counted too. */
export function countInTargetOver(conn: PagedReads | (() => Promise<PagedReads>)): CountInTarget {
  return async (objectApiName, ids) => {
    const { query } = withArchivedActivities(typeof conn === 'function' ? await conn() : conn);
    const object = sanitizeSoqlObjectName(objectApiName);
    let held = 0;
    for (const list of idLists(ids.filter(isRecordId))) {
      held += (await query(`SELECT COUNT() FROM ${object} WHERE Id IN (${list})`)).totalSize;
    }
    return held;
  };
}

/** A run kept, as a second one between its orgs is told of it. */
export interface EarlierRun {
  startedAt: string;
  /** The command that deletes its records, when one does. */
  takeBack?: string;
}

/**
 * What a run about to write is told of the last run that wrote the same
 * records: nothing when none of them is in the target, nor may be.
 *
 * @param asked - Whether an object is one the run was asked to copy, and not
 *   one that comes with those.
 */
export async function earlierCopiesFound<Run extends EarlierRun>(
  runs: Iterable<Run> | AsyncIterable<Run>,
  leftOf: (run: Run) => readonly CreatedLeft[] | Promise<readonly CreatedLeft[]>,
  asked: (objectApiName: string) => boolean,
  countInTarget: CountInTarget,
  unansweredOf?: (run: Run) => readonly UnansweredRows[],
): Promise<EarlierCopies | undefined> {
  const found = await lastStillThere(runs, leftOf, countInTarget, unansweredOf);
  if (!found || (found.objects.length === 0 && !found.mayHold)) return undefined;
  const { run, objects, mayHold, unread } = found;
  return {
    startedAt: run.startedAt,
    objects,
    ...(mayHold ? { mayHold } : {}),
    asked: [...objects, ...(mayHold ?? [])].some(({ objectApiName }) => asked(objectApiName)),
    ...(run.takeBack !== undefined ? { takeBack: run.takeBack } : {}),
    ...(unread !== undefined ? { unread } : {}),
  };
}

/** How many records an earlier run left, of every object. */
export function earlierCopiesCount(copies: Pick<EarlierCopies, 'objects'>): number {
  return copies.objects.reduce((sum, { count }) => sum + count, 0);
}
