/**
 * What earlier runs left in a target of the records a run is about to write:
 * the last runs that created some the target still holds, and how many of each
 * object, for Quick Sync's preview, a clone and an Autopilot run alike.
 *
 * A run inserts what it reads: started again on the same records, it makes a
 * second copy of each. Sync said so before it wrote, and a clone and an
 * Autopilot run did not: their dry run answered that a real run would go.
 */

import {
  sanitizeSoqlObjectName,
  type EarlierCopies,
  type EarlierRunCopies,
} from '@sandforge/shared';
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
  /** Per object, the records it sent no answer came for: `EarlierRunCopies.mayHold`. */
  mayHold?: Array<{ objectApiName: string; count: number }>;
  unread?: string;
}

/** Rows no answer came for, each object once, in the order it first comes. */
function mayHoldOf(rows: readonly UnansweredRows[]): NonNullable<EarlierRunCopies['mayHold']> {
  const counts = new Map<string, number>();
  for (const { objectApiName, rows: sent } of rows) {
    if (sent > 0) counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + sent);
  }
  return [...counts].map(([objectApiName, count]) => ({ objectApiName, count }));
}

/** Of what a run created, what the target still holds, and why it could not be asked. */
async function stillIn(
  left: readonly CreatedLeft[],
  countInTarget: CountInTarget,
): Promise<Pick<StillThere<unknown>, 'objects' | 'unread'>> {
  const objects: StillThere<unknown>['objects'] = [];
  let unread: string | undefined;
  const share = Math.max(200, Math.floor(EARLIER_COPIES_CHECKED / left.length));
  for (const { objectApiName, ids } of left) {
    const asked = ids.slice(0, share);
    let count: number;
    try {
      count = await countInTarget(objectApiName, asked);
      if (count > 0) count += ids.length - asked.length;
    } catch (err: unknown) {
      // Not read is not gone: what the run kept is counted, and why is said.
      unread ??= extractErrorMessage(err);
      count = ids.length;
    }
    if (count > 0) objects.push({ objectApiName, count });
  }
  return { objects, ...(unread !== undefined ? { unread } : {}) };
}

/**
 * The runs of `runs` the target still holds records of, or may hold, with how
 * many: the last that left any, and those before it that say more. One that
 * only sent records no answer came for hides no older one whose copies are
 * there; one that left none of what is asked for hides none that did. Looked
 * for until a run is found that left some of what is asked for.
 *
 * A run whose every record was deleted there by hand is passed over. One that
 * sent records no answer came for is not: the target may hold them, and cannot
 * be asked for want of their ids.
 *
 * @param runs - The runs kept between the two orgs, newest first.
 * @param leftOf - What a run created of what is about to be written, less
 *   what its removals took, in the order to say it.
 * @param asked - Whether an object is one the run was asked to copy, and not
 *   one that comes with those.
 * @param unansweredOf - What a run sent of it no answer came for.
 * @returns Those runs, the newest first; none when no run left any.
 */
export async function runsStillThere<Run>(
  runs: Iterable<Run> | AsyncIterable<Run>,
  leftOf: (run: Run) => readonly CreatedLeft[] | Promise<readonly CreatedLeft[]>,
  asked: (objectApiName: string) => boolean,
  countInTarget: CountInTarget,
  unansweredOf: (run: Run) => readonly UnansweredRows[] = () => [],
): Promise<StillThere<Run>[]> {
  const told: StillThere<Run>[] = [];
  /** Whether one of `of` says more than the runs told: any while `none` of that kind is, else one asked for. */
  const saysMore = (of: ReadonlyArray<{ objectApiName: string }>, none: boolean): boolean =>
    of.some(({ objectApiName }) => none || asked(objectApiName));
  for await (const run of runs) {
    const left = (await leftOf(run)).filter(({ ids }) => ids.length > 0);
    const mayHold = mayHoldOf(unansweredOf(run));
    const noCopies = told.every(({ objects }) => objects.length === 0);
    const lost = saysMore(mayHold, told.length === 0);
    if (!lost && !saysMore(left, noCopies)) continue;
    const { objects, unread } = await stillIn(left, countInTarget);
    if (!lost && !saysMore(objects, noCopies)) continue;
    told.push({
      run,
      objects,
      ...(mayHold.length > 0 ? { mayHold } : {}),
      ...(unread !== undefined ? { unread } : {}),
    });
    if (saysMore(objects, false)) break;
  }
  return told;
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
 * What a run about to write is told of the last runs that wrote the same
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
  const found = await runsStillThere(runs, leftOf, asked, countInTarget, unansweredOf);
  const [last, ...olderRuns] = found.map(({ run, objects, mayHold, unread }): EarlierRunCopies => ({
    startedAt: run.startedAt,
    objects,
    ...(mayHold ? { mayHold } : {}),
    ...(run.takeBack !== undefined ? { takeBack: run.takeBack } : {}),
    ...(unread !== undefined ? { unread } : {}),
  }));
  if (!last) return undefined;
  return {
    ...last,
    asked: found.some(({ objects, mayHold = [] }) =>
      [...objects, ...mayHold].some(({ objectApiName }) => asked(objectApiName)),
    ),
    ...(olderRuns.length > 0 ? { olderRuns } : {}),
  };
}

/** How many records an earlier run left, of every object. */
export function earlierCopiesCount(copies: Pick<EarlierCopies, 'objects'>): number {
  return copies.objects.reduce((sum, { count }) => sum + count, 0);
}
