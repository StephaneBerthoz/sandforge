import type { SyncUndeleteObject } from '../../src/modules/sync/SyncRunCreations.js';
import type { SyncGoneAlong } from '@sandforge/shared';
import { alongCounts } from '../../src/modules/sync/broughtAlong.js';
import { underwayOf, type CallStillRunning } from '../../src/modules/sync/unansweredCalls.js';
import { deletesUnderwayWords } from './undeletedLines.js';

/** How many records of an object a removal may bring back, and how many it cannot. */
export interface BringBackCounts {
  objectApiName: string;
  /** The most a removal brings back: some may have left the recycle bin since. */
  upTo: number;
  /**
   * Those Salesforce brings back no more, the run having deleted a record they
   * hang from or name after them. Absent when none.
   */
  notComingBack?: number;
  /**
   * Those Salesforce brings back no more either, which the removal makes
   * again under new Ids with what the run kept of them. Absent when none.
   */
  madeAgain?: number;
  /**
   * What the org had deleted along with them, whoever made it, and gives back
   * with them, per object. Absent when nothing.
   */
  along?: SyncGoneAlong[];
  /**
   * Those the org may still be deleting for the run, not in the recycle bin
   * yet: the removal leaves them for the next one. Absent when none.
   */
  underway?: number;
  /** When to ask again for `underway`, when that can be told. */
  retryAt?: string;
  /** The jobs of `underway` the org cannot be asked about, by their ids. Absent when none. */
  unreadJobs?: string[];
}

/**
 * What a removal would bring back of each object, counted apart from what it
 * cannot.
 *
 * @param running - The delete each record is of, of those the org may still
 *   be running (`callOfRecord`).
 */
export function bringBackCounts(
  plan: readonly SyncUndeleteObject[],
  running: ReadonlyMap<string, CallStillRunning> = new Map(),
): BringBackCounts[] {
  return plan.map(({ objectApiName, ids, notComingBack = 0, madeAgain = 0, along }) => ({
    objectApiName,
    upTo: ids.length - notComingBack - madeAgain,
    ...(notComingBack > 0 ? { notComingBack } : {}),
    ...(madeAgain > 0 ? { madeAgain } : {}),
    ...(along ? { along: alongCounts(along) } : {}),
    ...underwayOf(ids, running),
  }));
}

/** What is said of records the run deleted that no removal brings back. */
export const BROUGHT_BACK_NO_MORE =
  'the run deleted that Salesforce brings back no more, deleted before a record they hang from ' +
  'or name';

/** What is said of those a removal makes again, once the org has not brought them back. */
const TO_MAKE_AGAIN =
  'the run deleted that Salesforce brings back no more, to make again under new Ids with what ' +
  'the run kept of them';

/** The lines on what a removal brings back of each object, said by `words`, and what it cannot. */
export function bringBackLines(
  objects: readonly BringBackCounts[],
  words: (upTo: number) => string,
): string[] {
  return objects.flatMap((object) => {
    const { objectApiName, upTo, notComingBack = 0, madeAgain = 0, along, underway } = object;
    const waits = deletesUnderwayWords({ underway });
    return [
      ...(upTo > 0 ? [`  ${objectApiName}: ${words(upTo)}${waits && `; ${waits}`}`] : []),
      ...(along
        ? [
            '      with them comes back what the org had deleted along with them, whoever made it: ' +
              along.map((went) => `${went.objectApiName}: ${went.records}`).join(', '),
          ]
        : []),
      ...(madeAgain > 0 ? [`  ${objectApiName}: ${madeAgain} ${TO_MAKE_AGAIN}`] : []),
      ...(notComingBack > 0
        ? [`  ${objectApiName}: ${notComingBack} ${BROUGHT_BACK_NO_MORE}`]
        : []),
    ];
  });
}
