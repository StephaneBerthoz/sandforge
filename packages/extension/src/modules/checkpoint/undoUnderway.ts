/**
 * The calls of a rewind the org may still be running as the rewind is undone,
 * and what an insert among them left that no undo can name.
 *
 * A rewind killed during a call, or whose connection broke, leaves the org to
 * go on with it. The undo asked meanwhile read what a delete had yet to take
 * as back in the org already, gave values back that an update of the rewind
 * then wrote over again, and found in the recycle bin what an undelete was
 * about to bring back: it ended as a success, and nothing looked at those
 * records again. So nothing is undone while such a call may still run: ten
 * minutes at most for a REST call, a Bulk API job until the org says it ended.
 */

import type { CheckpointRefusal } from '@sandforge/shared';
import { LONGEST_CALL_MS } from '../../core/common/callStillRunning.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { everyRowOf } from '../../core/removal/everyRowOf.js';
import { DEPENDENTS_READ_LIMIT } from '../forge/everyDependent.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import {
  readUnansweredCalls,
  unreadJobsOf,
  type CallStillRunning,
  type RunningCallsOrg,
  type UnansweredCall,
} from '../sync/unansweredCalls.js';
import { orgAheadOf, runEndOnOrgClock, stampsWritten } from '../sync/SyncRunRestore.js';
import { CheckpointStoreError, type CheckpointFolder } from './OrgCheckpointStore.js';
import { FILE_LINK_OBJECT } from './checkpointScope.js';
import type { UnansweredRewindCall } from './rewindCalls.js';
import { unansweredCallsOf, type RewindJournalFacts } from './rewindJournal.js';

/** The rewind to undo, and the org, read through. */
export interface UndoneRewind {
  folder: CheckpointFolder;
  rewindId: string;
  orgName: string;
  org: RunningCallsOrg & {
    serverTime(): Promise<string>;
    query(soql: string): Promise<{ records: unknown[] }>;
  };
  now: () => Date;
}

/** The calls the journal of a rewind answers nowhere; none of one it cannot read, which the undo says. */
async function callsLeft({
  folder,
  rewindId,
}: Pick<UndoneRewind, 'folder' | 'rewindId'>): ReturnType<typeof unansweredCallsOf> {
  try {
    return await unansweredCallsOf(folder, rewindId);
  } catch (err: unknown) {
    if (err instanceof CheckpointStoreError) return { calls: [], users: [] };
    throw err;
  }
}

/**
 * The refusal of the undo while the org may still be running a call of its
 * rewind, with when to ask again when that can be told; none once each has
 * ended. The caller holds the org's lock: a job the rewind left open is ended
 * here. The org is asked nothing for a rewind whose every call was answered.
 *
 * @param nothingDone - What the refusal ends on: `No record was written.`
 */
export async function rewindUnderway(
  rewind: UndoneRewind,
  nothingDone: string,
): Promise<CheckpointRefusal | undefined> {
  const { calls, orgAheadMs } = await callsLeft(rewind);
  const running: Array<CallStillRunning & { rows: number }> = [];
  for (const { doing, rows, objectApiName, at, job } of calls) {
    const call: UnansweredCall = {
      objectApiName,
      ids: [],
      rows,
      at,
      ...(job !== undefined ? { job } : {}),
    };
    const read = await readUnansweredCalls([call], doing, rewind.org, {
      ...(orgAheadMs !== undefined ? { clock: [{ at, ahead: orgAheadMs }] } : {}),
      now: () => rewind.now().getTime(),
    });
    running.push(...read.running.map((one) => ({ ...one, rows })));
  }
  if (running.length === 0) return undefined;
  const said = running
    .map(
      ({ call, why, rows }) =>
        `${rows.toLocaleString('en-US')} ${call.objectApiName} record(s): ${why}`,
    )
    .join('; ');
  const last = running
    .map((one) => one.retryAt)
    .reduce((a, b) => (a === undefined || b === undefined ? undefined : b > a ? b : a));
  return {
    code: 'RUN_WRITING',
    message: `The org may not be through with the rewind of ${rewind.orgName}: ${said}. Undone now, the rewind would write over what its undo put back. ${nothingDone}`,
    ...(last !== undefined ? { retryAt: last } : {}),
    ...unreadJobsOf(running),
  };
}

/**
 * What the calls of a rewind that got no answer left on the records they name,
 * where the org ran them later than the rewind's last line: the date it gave
 * each, by Id, of those the rewind's user last modified within the ten minutes
 * of the call. Read as the rewind's own writes: an update of 200 accounts
 * under slow triggers lands a minute after the process that sent it was
 * killed, and the undo kept all 200 as changed since. What someone else
 * changed stays theirs.
 *
 * @param read - What the journal says beside its ids. The org is asked
 *   nothing of a rewind whose every call was answered.
 */
export async function landedLate(
  org: Pick<RemovalOrg, 'query' | 'serverTime'>,
  read: Pick<RewindJournalFacts, 'unanswered' | 'passes' | 'lastWriteAt' | 'orgAheadMs'>,
): Promise<{ stamps: Record<string, string>; notes: string[] }> {
  const stamps: Record<string, string> = {};
  if (!read.unanswered?.some(({ wrote }) => wrote !== undefined)) return { stamps, notes: [] };
  const counts = new Map<string, number>();
  const orgAheadMs = read.orgAheadMs ?? (await orgAheadOf(org));
  // A record dated before it reads as the rewind's already.
  const rewindEnd = await runEndOnOrgClock(org, read.lastWriteAt, orgAheadMs);
  const users = [...new Set(read.passes.map(({ userId }) => userId.slice(0, 15)))];
  for (const { at, wrote = [] } of read.unanswered) {
    const until = Date.parse(at) + orgAheadMs + LONGEST_CALL_MS;
    for (const { objectApiName, ids } of wrote) {
      const object = assertSoqlIdentifier(objectApiName);
      for (const user of users) {
        const found = await stampsWritten(org, object, ids, rewindEnd, async () => user);
        for (const [id, dated] of Object.entries(found)) {
          if (Date.parse(dated) > until || id in stamps) continue;
          stamps[id] = dated;
          counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + 1);
        }
      }
    }
  }
  return {
    stamps,
    notes: [...counts].map(
      ([objectApiName, count]) =>
        `${count} ${objectApiName} record(s) the rewind's user last changed in the ten minutes ` +
        'after a call of the rewind that got no answer were taken for what that call wrote, and ' +
        'undone with it.',
    ),
  };
}

/** Of what it may have made, the records a note names. */
const NAMED = 5;

/**
 * What an insert of the rewind that got no answer may have left in the org,
 * said as the rewind is undone: the org alone gave those records their Ids,
 * the journal names none, and the undo leaves them where they are. Told by
 * who made them and when, they are not deleted: that user may have made them
 * at the same minute by hand.
 *
 * @param named - Whether the journal names the record, by its Id, as one the
 *   rewind made again: the undo deletes that one.
 */
export async function madeUnnamed(
  rewind: UndoneRewind,
  named: (id: string) => boolean,
): Promise<string[]> {
  const { calls, orgAheadMs, users } = await callsLeft(rewind);
  const notes: string[] = [];
  for (const call of calls) {
    if (call.doing !== 'insert') continue;
    notes.push(...(await leftBy(call, orgAheadMs ?? 0, users, rewind, named)));
  }
  return notes;
}

/** What {@link madeUnnamed} says of one insert. */
async function leftBy(
  { objectApiName, rows, at }: UnansweredRewindCall,
  orgAheadMs: number,
  users: readonly string[],
  { org, orgName }: Pick<UndoneRewind, 'org' | 'orgName'>,
  named: (id: string) => boolean,
): Promise<string[]> {
  if (objectApiName === FILE_LINK_OBJECT) {
    return [
      `The rewind got no answer for ${rows} link(s) between files and records it was inserting ` +
        'again: those the org inserted stay, no undo knowing their Ids.',
    ];
  }
  const said =
    `The rewind got no answer for ${rows} ${objectApiName} record(s) it was making again, and ` +
    'no undo knows the Ids the org gave them';
  // The org dates a record to the second it was made in, on its own clock.
  const second = (ms: number): string =>
    new Date(Math.floor(ms / 1_000) * 1_000).toISOString().replace('.000Z', 'Z');
  const sentAt = Date.parse(at) + orgAheadMs;
  const from = second(sentAt);
  const until = second(sentAt + LONGEST_CALL_MS);
  const between = `${from} and ${until}`;
  try {
    // To the last: the rewind may have made thousands in those minutes, which
    // its journal names, and the ones it does not name come after them.
    const rows = await everyRowOf(
      (soql) => org.query(soql),
      `SELECT Id FROM ${assertSoqlIdentifier(objectApiName)} ` +
        `WHERE CreatedById IN (${users.map((id) => `'${id}'`).join(', ')}) ` +
        `AND CreatedDate >= ${from} AND CreatedDate <= ${until} ` +
        `LIMIT ${DEPENDENTS_READ_LIMIT}`,
    );
    const ids = rows.flatMap(({ Id }) => (typeof Id === 'string' && !named(Id) ? [Id] : []));
    if (ids.length === 0) return [];
    const more = ids.length > NAMED ? `, and ${ids.length - NAMED} more` : '';
    return [
      `${said}: ${ids.length} its user made in ${orgName} between ${between} ` +
        `(${ids.slice(0, NAMED).join(', ')}${more}) stay there. Delete those no one made by hand.`,
    ];
  } catch (err: unknown) {
    return [
      `${said}: those its user made in ${orgName} between ${between} could not be read ` +
        `(${extractErrorMessage(err)}), and stay there.`,
    ];
  }
}
