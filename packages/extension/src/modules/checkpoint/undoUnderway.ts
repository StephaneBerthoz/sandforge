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
import { RECORDS_PER_CALL, recordsPerRead } from '../dataops/RecordRemoval.js';
import { DEPENDENTS_READ_LIMIT } from '../forge/everyDependent.js';
import { CLOCK_LEEWAY_MS, type RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { landedAsSent, savedByTheCall } from '../forge/updatesSent.js';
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
import type { SentRows, UnansweredRewindCall } from './rewindCalls.js';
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
  /** What {@link callsLeft} read of its journal, for the undo not to read it at each step. */
  left?: CallsLeft;
}

/** The calls of a rewind no line of its journal answers: see {@link unansweredCallsOf}. */
export type CallsLeft = Awaited<ReturnType<typeof unansweredCallsOf>>;

/** The calls the journal of a rewind answers nowhere; none of one it cannot read, which the undo says. */
export async function callsLeft({
  folder,
  rewindId,
  left,
}: Pick<UndoneRewind, 'folder' | 'rewindId' | 'left'>): Promise<CallsLeft> {
  if (left) return left;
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
 * The requests an undo sends to read what those calls left, which its budget
 * counts beside its own: by {@link landedLate}, the dates of the records of
 * each, then what those of an update hold, all of them at most; by
 * {@link madeUnnamed}, one per insert. A second page of what that user made in
 * those ten minutes is not counted.
 */
export function readsOfCallsLeft({ calls, orgAheadMs, users }: CallsLeft): number {
  let requests = 0;
  for (const { doing, wrote = [], sent = [] } of calls) {
    if (doing === 'insert') requests++;
    if (wrote.length === 0) continue;
    if (orgAheadMs === undefined) requests++;
    const dates = wrote.map(({ ids }) => Math.ceil(ids.length / RECORDS_PER_CALL));
    const values = sent.map(({ fields, records }) =>
      Math.ceil(records.length / recordsPerRead(fields.length + 3)),
    );
    requests += users.length * [...dates, ...values].reduce((sum, reads) => sum + reads, 0);
  }
  return requests;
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
 * So does what the rewind's own user, who opened the org to see what the
 * killed rewind left, changed in those minutes. The org saves the records of a
 * call together, moments after it went: one dated with them is the call's
 * (`savedByTheCall`). Of one dated later, an update the org was minutes to run
 * is told by what the record holds, what the call sent it: the undo gives back
 * those fields alone, and takes nothing of what was typed in another. A record
 * the undo deletes would lose it: there, as for an undelete, whose journal has
 * no value to compare, the date alone tells, and what it does not tell is kept
 * as changed since, and said.
 *
 * @param read - What the journal says beside its ids. The org is asked
 *   nothing of a rewind whose every call was answered.
 * @param deletes - Whether the undo sends the record, by its Id, to the bin.
 */
export async function landedLate(
  org: Pick<RemovalOrg, 'query' | 'serverTime'>,
  read: Pick<RewindJournalFacts, 'unanswered' | 'passes' | 'lastWriteAt' | 'orgAheadMs'>,
  deletes: (id: string) => boolean,
): Promise<{ stamps: Record<string, string>; notes: string[] }> {
  const stamps: Record<string, string> = {};
  if (!read.unanswered?.some(({ wrote }) => wrote !== undefined)) return { stamps, notes: [] };
  const counts = new Map<string, number>();
  const kept = new Map<string, Set<string>>();
  const orgAheadMs = read.orgAheadMs ?? (await orgAheadOf(org));
  // A record dated before it reads as the rewind's already.
  const rewindEnd = await runEndOnOrgClock(org, read.lastWriteAt, orgAheadMs);
  const users = [...new Set(read.passes.map(({ userId }) => userId.slice(0, 15)))];
  for (const { at, wrote = [], sent } of read.unanswered) {
    const went = Date.parse(at) + orgAheadMs;
    const until = went + LONGEST_CALL_MS;
    const from = Math.min(rewindEnd, went - CLOCK_LEEWAY_MS);
    for (const { objectApiName, ids } of wrote) {
      const object = assertSoqlIdentifier(objectApiName);
      for (const user of users) {
        const found = Object.entries(await stampsWritten(org, object, ids, from, async () => user));
        // One the call left as it was, refused, keeps the date the rewind gave
        // it before: the undelete that brought it back, seconds earlier. Read
        // as the call's first save, it put the others past the last.
        const saved = savedByTheCall(
          found.map(([, dated]) => Date.parse(dated)).filter((on) => on > went || on >= rewindEnd),
          [went],
        );
        const late = found.filter(([id, dated]) => {
          const on = Date.parse(dated);
          return on >= rewindEnd && on <= until && !(id in stamps);
        });
        const later = late.filter(([, dated]) => !saved(Date.parse(dated)));
        const held = await stillAsSent(
          org,
          object,
          sent,
          later.flatMap(([id]) => (deletes(id) ? [] : [id])),
          user,
          { from: rewindEnd, until },
        );
        for (const [id, dated] of late) {
          const on = Date.parse(dated);
          if (saved(on) || held.get(id.slice(0, 15)) === on) {
            stamps[id] = dated;
            counts.set(object, (counts.get(object) ?? 0) + 1);
          } else {
            kept.set(object, (kept.get(object) ?? new Set()).add(id));
          }
        }
      }
    }
  }
  const after =
    "record(s) the rewind's user last changed in the ten minutes after a call of the rewind that " +
    'got no answer';
  return {
    stamps,
    notes: [
      ...[...counts].map(
        ([object, count]) =>
          `${count} ${object} ${after} were taken for what that call wrote, and undone with it.`,
      ),
      ...[...kept].flatMap(([object, ids]) => {
        // One a call after it wrote is that call's.
        const count = [...ids].filter((id) => !(id in stamps)).length;
        return count > 0
          ? [
              `${count} ${object} ${after} are kept as changed since: the org dates them well ` +
                'after that call went, and nothing says the call wrote them.',
            ]
          : [];
      }),
    ],
  };
}

/** Of the records `ids`, those that hold what an update sent them (`landedAsSent`), by key. */
async function stillAsSent(
  org: Pick<RemovalOrg, 'query'>,
  objectApiName: string,
  sent: SentRows | undefined,
  ids: readonly string[],
  user: string,
  window: { from: number; until: number },
): Promise<Map<string, number>> {
  if (!sent || ids.length === 0) return new Map();
  const asked = new Set(ids.map((id) => id.slice(0, 15)));
  const rows = sent.flatMap(({ fields, records }) => {
    const of = records.filter(([id]) => asked.has(id.slice(0, 15)));
    return of.length > 0 ? [{ fields, records: of }] : [];
  });
  return landedAsSent(org, { objectApiName, rows }, user, window);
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
