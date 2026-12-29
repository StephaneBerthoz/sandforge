import type { SyncUndeleteObject } from '../../src/modules/sync/SyncRunCreations.js';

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
}

/** What a removal would bring back of each object, counted apart from what it cannot. */
export function bringBackCounts(plan: readonly SyncUndeleteObject[]): BringBackCounts[] {
  return plan.map(({ objectApiName, ids, notComingBack = 0 }) => ({
    objectApiName,
    upTo: ids.length - notComingBack,
    ...(notComingBack > 0 ? { notComingBack } : {}),
  }));
}

/** What is said of records the run deleted that no removal brings back. */
export const BROUGHT_BACK_NO_MORE =
  'the run deleted that Salesforce brings back no more, deleted before a record they hang from ' +
  'or name';

/** The lines on what a removal brings back of each object, said by `words`, and what it cannot. */
export function bringBackLines(
  objects: readonly BringBackCounts[],
  words: (upTo: number) => string,
): string[] {
  return objects.flatMap(({ objectApiName, upTo, notComingBack = 0 }) => [
    ...(upTo > 0 ? [`  ${objectApiName}: ${words(upTo)}`] : []),
    ...(notComingBack > 0 ? [`  ${objectApiName}: ${notComingBack} ${BROUGHT_BACK_NO_MORE}`] : []),
  ]);
}
