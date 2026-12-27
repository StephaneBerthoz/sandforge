/**
 * Whether a Sync run changed anything in its target.
 *
 * Its `totalSuccess` counts the records its objects wrote and nothing else: a
 * run that only deleted what the source had deleted, gave earlier runs'
 * records the lookups they were owed, or copied files of records an earlier
 * run wrote holds 0 there, and was listed as one that had written nothing.
 */

import type { SyncExecutionResult, SyncObjectResult } from '@sandforge/shared';

/** What an object's run did beside the records it wrote: deletions carried, lookups given, files copied. */
function besideItsRecords({ delta, lookupsFromEarlierRuns, files }: SyncObjectResult): number {
  return (
    (delta?.deleted ?? 0) +
    (lookupsFromEarlierRuns?.set ?? 0) +
    (files ? files.copied + files.versions + (files.replaced ?? 0) + files.links : 0)
  );
}

/** Whether the run wrote, deleted, linked or copied anything its target took. */
export function syncRunWrote(
  result: Pick<SyncExecutionResult, 'totalSuccess' | 'objectResults'>,
): boolean {
  return (
    result.totalSuccess > 0 || result.objectResults.some((object) => besideItsRecords(object) > 0)
  );
}
