/**
 * What someone did to the records of a job before another job takes them: one
 * the org could not lock, one whose answer was lost, or that never left.
 *
 * A delete over REST that goes again is looked at by the connection, which
 * reads its records in its address (`connection/deletedAgain.ts`). Those of a
 * job are in a file it reads nothing of, and a delete for good goes by job
 * alone, with no recycle bin to bring a record back from: their dates are read
 * here, and said as the connection says them.
 */

import { NOTHING_TO_READ } from '../connection/seenInTheOrg.js';
import { OrgClock, ORG_SECOND_MS, secondOf, type TellsTime } from '../common/orgClock.js';
import { takesChanged } from '../engine/sameSentTwice.js';
import { readRecordsById, type OrgSession } from '../../modules/dataops/RecordRemoval.js';

/** What is asked of the org between two jobs. */
export interface AskedBetweenJobs extends Pick<OrgSession, 'query'>, TellsTime {
  /** The user the deletes are made as; an org that does not say has no change taken for its own. */
  userId?(): Promise<string>;
}

/** A change someone made of a record: when, by the org's clock, and who, where the org names them. */
export interface ChangeOfARecord {
  at: number;
  by?: string;
}

const keyOf = (id: unknown): string => String(id).slice(0, 15);

/** `fields` of the records `ids`; nothing of an object that has no such column. */
async function datesOf(
  org: AskedBetweenJobs,
  objectApiName: string,
  fields: readonly string[],
  ids: readonly string[],
): Promise<Array<Record<string, unknown>> | undefined> {
  try {
    return await readRecordsById(org, objectApiName, fields, ids);
  } catch (err: unknown) {
    const { errorCode, name } = (err ?? {}) as { errorCode?: unknown; name?: unknown };
    if (NOTHING_TO_READ.has(errorCode ?? name)) return undefined;
    throw err;
  }
}

/**
 * Of the records `ids`, those another user than the run's changed since each
 * was first sent, by the first fifteen characters of their ids. None of an
 * object that dates no change, whose records go as they are, nor when the
 * deletes under way take what changed.
 *
 * @param firstSentAt - When a record was first sent, by this machine's clock.
 * @throws When the org does not answer: nothing is known of the records.
 */
export async function changedBetweenJobs(
  org: AskedBetweenJobs,
  objectApiName: string,
  ids: readonly string[],
  firstSentAt: (id: string) => number,
): Promise<ReadonlyMap<string, ChangeOfARecord>> {
  const changed = new Map<string, ChangeOfARecord>();
  if (takesChanged()) return changed;
  // Some objects date their changes and name nobody.
  const rows =
    (await datesOf(org, objectApiName, ['LastModifiedDate', 'LastModifiedById'], ids)) ??
    (await datesOf(org, objectApiName, ['LastModifiedDate'], ids)) ??
    [];
  if (rows.length === 0) return changed;
  const ahead = await new OrgClock(org).aheadMs();
  let user: string | undefined;
  for (const { Id, LastModifiedDate, LastModifiedById } of rows) {
    const at = Date.parse(String(LastModifiedDate));
    // How far apart the two clocks are is known to within a call: a second
    // more is looked back at, rather than miss a change.
    if (!(at >= secondOf(firstSentAt(String(Id)) + ahead - ORG_SECOND_MS))) continue;
    const by = typeof LastModifiedById === 'string' ? LastModifiedById : undefined;
    // The run's user: what the deletes of the records around it set off.
    if (by !== undefined && org.userId) user ??= keyOf(await org.userId());
    if (by !== undefined && keyOf(by) === user) continue;
    changed.set(keyOf(Id), { at, ...(by === undefined ? {} : { by }) });
  }
  return changed;
}
