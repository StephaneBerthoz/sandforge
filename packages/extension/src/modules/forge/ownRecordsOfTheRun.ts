/**
 * What a clone updates the records it made with, once they are in: each read
 * right before its call, and left where someone set it since (`OwnRecords`).
 * One a run: it says at the end what the run left, and keeps in the journal who
 * had changed a record before the run wrote to it again (`ChangedBefore`).
 */
import { OrgClock } from '../../core/common/orgClock.js';
import { OwnRecords } from '../../core/common/ownRecords.js';
import { ChangedBefore, linesOf } from './changedBefore.js';
import { rowsHeldBy } from './stages/PagedRows.js';

/** What of a clone's run tells them: its target, when it began, its journal, and how many it may keep in memory. */
export interface RunOfTheRecords {
  readonly targetOrgId: string;
  readonly startedAt: Date;
  readonly store?: Parameters<typeof linesOf>[0];
  readonly config: { readonly stream?: { readonly summaryBound?: number } };
}

/**
 * @param user - The Id of the user the run writes as, asked where an upsert
 *   matched a record the target held.
 */
export function ownRecordsOfTheRun(
  deps: Parameters<typeof rowsHeldBy>[0] & { orgTime?: (orgId: string) => Promise<string> },
  { targetOrgId, startedAt, store, config }: RunOfTheRecords,
  user: () => Promise<string | undefined>,
): OwnRecords {
  const { orgTime } = deps;
  return new OwnRecords(
    // The tasks and events it archived among them. Named by its call: what
    // waits for a silent target hears it answer (`UnreachedCalls`).
    rowsHeldBy(deps, targetOrgId),
    new OrgClock(orgTime ? { serverTime: () => orgTime(targetOrgId) } : {}),
    user,
    new ChangedBefore(startedAt, linesOf(store), config.stream?.summaryBound),
  );
}
