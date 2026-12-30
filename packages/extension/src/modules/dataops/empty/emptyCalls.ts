/**
 * The delete calls of an emptying, each named in its journal before it goes,
 * and those the org may still be running as the emptying is undone.
 *
 * A process killed during a call, or a connection that broke, leaves the org
 * to go on with it: a Bulk API job runs to its end once it is closed, a REST
 * call lasts ten minutes at most (`callStillRunning`). The undo that came
 * meanwhile read the records it had yet to delete as back in the org already,
 * and ended the emptying as undone: they went to the recycle bin after it,
 * and no undo of the emptying looked for them again. So an undo waits for
 * such a call.
 *
 * Its records are the run's too, whatever the org answers when they are sent
 * again: "deleted already", a record a call without an answer named was
 * deleted by that call, not by someone else, and an undo that left it with
 * what a parent took along brought it back nowhere.
 */

import type { DataOpsEmptyRefusal } from '@sandforge/shared';
import type { AskedBetweenJobs } from '../../../core/removal/changedBetweenJobs.js';
import { whatTheWriteLeft } from '../../../core/common/thrownWrite.js';
import type { BulkDeleteAnswer, DeletionOrg } from '../../../core/removal/deleteRecords.js';
import type { CallsOut } from '../../sync/callsOut.js';
import {
  readUnansweredCalls,
  type RunningCallsOrg,
  type UnansweredCall,
} from '../../sync/unansweredCalls.js';
import type { EmptyDeleteCall, EmptyJournal, EmptyJournalLine } from './emptyJournal.js';

/** A record by its first fifteen characters. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/** The delete calls of a run, as the lines of its journal are read one after the other. */
export class JournaledCalls {
  /** Those whose answer no line gives yet, in the order they went. */
  private open: UnansweredCall[] = [];
  /** Of these, those no later line answers: they broke, or their attempt ended with its process. */
  private readonly over = new Set<UnansweredCall>();
  /**
   * Of those, the ones the org never answered at all, each with the records,
   * by key, no call after it was told deleted, or gone.
   */
  private readonly unanswered = new Map<UnansweredCall, Set<string>>();
  /** The last to go, while it may still be answered. */
  private going: UnansweredCall | undefined;

  /** Read the journal's next line. */
  read(line: EmptyJournalLine): void {
    if (line.kind === 'attempt') {
      this.broke();
      for (const call of this.open) this.over.add(call);
      return;
    }
    if (line.kind !== 'settled') return;
    for (const [call, left] of this.unanswered) {
      if (call.objectApiName !== line.objectApiName) continue;
      for (const id of [...line.deleted, ...line.gone]) left.delete(keyOf(id));
    }
    if (line.call === undefined) return;
    const { at, ids = [], job, broke, settled } = line.call;
    if (at !== undefined) {
      // Calls go one at a time: the one before was answered, though no line
      // says yet what it deleted.
      this.going = { objectApiName: line.objectApiName, ids: [...ids], at };
      this.open.push(this.going);
    } else if (this.going) {
      for (const id of ids) this.going.ids.push(id);
    }
    if (job !== undefined && this.going) this.going.job = job;
    if (broke === true) this.broke();
    if (settled === true) {
      this.going = undefined;
      this.open = this.open.filter((call) => this.over.has(call));
    }
  }

  private broke(): void {
    if (!this.going) return;
    this.over.add(this.going);
    this.unanswered.set(this.going, new Set(this.going.ids.map(keyOf)));
    this.going = undefined;
  }

  /**
   * The calls whose records no line tells the end of: the run may have
   * deleted them. One the org answered as the process ended is among them.
   */
  left(): UnansweredCall[] {
    return [...this.open];
  }

  /**
   * Of {@link left}, those the org never answered, which it may still be
   * running, each with the records it may have yet to delete: one a later
   * call was told gone has nothing left to wait for.
   */
  withoutAnswer(): UnansweredCall[] {
    return this.open.flatMap((call) => {
      if (call === this.going) return [call];
      const left = this.unanswered.get(call);
      const ids = left ? call.ids.filter((id) => left.has(keyOf(id))) : [];
      return ids.length > 0 ? [{ ...call, ids }] : [];
    });
  }
}

/** What the deletes of an emptying go through. */
type EmptyDeletes = Pick<
  DeletionOrg,
  'query' | 'destroy' | 'update' | 'bulkDestroy' | 'bulkHardDestroy'
> &
  AskedBetweenJobs;

/** What names the calls in the journal. */
export interface CallNaming {
  /**
   * Writes one line of a call; rejects when the disk would not take it, and
   * the call is not sent.
   */
  write(objectApiName: string, call: EmptyDeleteCall): Promise<void>;
  now(): Date;
  /** Told that a call broke once it was out: the org may have deleted its records. */
  onBroken(): void;
  /** The run's calls while they are out, noted for what else reads the org. */
  callsOut?: CallsOut;
}

/** `org` with each delete named by `naming` before it goes, and a job by its id before the org has its data. */
export function namedDeletes(org: EmptyDeletes, naming: CallNaming): EmptyDeletes {
  const go = async (objectApiName: string, ids: readonly string[]): Promise<void> => {
    await naming.write(objectApiName, { at: naming.now().toISOString(), ids: [...ids] });
    naming.callsOut?.goes({ doing: 'delete', objectApiName, rows: ids.length });
  };
  const broke = async (objectApiName: string): Promise<void> => {
    naming.onBroken();
    naming.callsOut?.broke(objectApiName);
    // Not written, the call reads as the last to go, which the journal answers nowhere.
    await naming.write(objectApiName, { broke: true }).catch(() => undefined);
  };
  type Job = NonNullable<EmptyDeletes['bulkDestroy']>;
  const named =
    (send: Job): Job =>
    async (objectApiName, ids, signal, opened) => {
      await go(objectApiName, ids);
      let answer: BulkDeleteAnswer;
      try {
        answer = await send(objectApiName, ids, signal, async (job) => {
          await naming.write(objectApiName, { job });
          naming.callsOut?.opened(objectApiName, job);
          await opened?.(job);
        });
      } catch (err: unknown) {
        await broke(objectApiName);
        throw err;
      }
      naming.callsOut?.answered(objectApiName);
      // Aborted, or not handed over: it deleted nothing, and settles nothing.
      if (answer.kind !== 'answered') await naming.write(objectApiName, { settled: true });
      return answer;
    };
  return {
    query: (soql, options) => org.query(soql, options),
    ...(org.serverTime ? { serverTime: () => org.serverTime!() } : {}),
    ...(org.userId ? { userId: () => org.userId!() } : {}),
    // Those set back to Draft for the delete, and given their status back.
    update: (objectApiName, records, condition) => {
      const send = (): Promise<unknown> => org.update(objectApiName, records, condition);
      const call = { doing: 'update', objectApiName, rows: records.length } as const;
      return naming.callsOut ? naming.callsOut.through(call, send) : send();
    },
    destroy: async (objectApiName, ids) => {
      await go(objectApiName, ids);
      try {
        const answer = await org.destroy(objectApiName, ids);
        naming.callsOut?.answered(objectApiName);
        return answer;
      } catch (err: unknown) {
        if (whatTheWriteLeft(err) === 'may-have-written') await broke(objectApiName);
        else naming.callsOut?.answered(objectApiName);
        throw err;
      }
    },
    ...(org.bulkDestroy ? { bulkDestroy: named((...sent) => org.bulkDestroy!(...sent)) } : {}),
    ...(org.bulkHardDestroy
      ? { bulkHardDestroy: named((...sent) => org.bulkHardDestroy!(...sent)) }
      : {}),
  };
}

/**
 * The refusal of an undo of the emptying `journal` tells of while the org may
 * still be running a delete of it, with when to ask again when that can be
 * told; none once each has ended. The caller holds the org's lock: a job the
 * run left open is ended here.
 */
export async function deletesUnderway(
  journal: Pick<EmptyJournal, 'head' | 'lines'>,
  org: RunningCallsOrg,
  now: () => Date,
): Promise<DataOpsEmptyRefusal | undefined> {
  const calls = new JournaledCalls();
  for await (const line of journal.lines()) calls.read(line);
  const { running } = await readUnansweredCalls(calls.withoutAnswer(), 'delete', org, {
    now: () => now().getTime(),
  });
  if (running.length === 0) return undefined;
  const said = running
    .map(
      ({ call, why }) =>
        `${call.ids.length.toLocaleString('en-US')} ${call.objectApiName} record(s): ${why}`,
    )
    .join('; ');
  const last = running
    .map((one) => one.retryAt)
    .reduce((a, b) => (a === undefined || b === undefined ? undefined : b > a ? b : a));
  return {
    code: 'RUN_WRITING',
    message:
      `The emptying ${journal.head.runId} was cut off as it deleted, and the org may not be through: ${said}. ` +
      'Undone now, it would end as undone, and they would go to the recycle bin after it. ' +
      'Nothing was brought back.',
    ...(last !== undefined ? { retryAt: last } : {}),
  };
}
