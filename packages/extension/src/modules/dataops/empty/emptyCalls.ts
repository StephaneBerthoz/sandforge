/**
 * The delete calls of an emptying, and those that set records to Draft first,
 * each named in its journal before it goes, and those the org may still be
 * running as the emptying is undone.
 *
 * A process killed during a call, or a connection that broke, leaves the org
 * to go on with it: a Bulk API job runs to its end once it is closed, a REST
 * call lasts ten minutes at most (`callStillRunning`). The undo that came
 * meanwhile read the records it had yet to delete as back in the org already,
 * and ended the emptying as undone: they went to the recycle bin after it,
 * and no undo of the emptying looked for them again. So an undo waits for
 * such a call. It waits for one that sets records to Draft as well: it read
 * the status they still had, gave none back, and the org set them to Draft
 * after it.
 *
 * Its records are the run's too, whatever the org answers when they are sent
 * again: "deleted already", a record a call without an answer named was
 * deleted by that call, not by someone else, and an undo that left it with
 * what a parent took along brought it back nowhere.
 */

import type { DataOpsEmptyRefusal } from '@sandforge/shared';
import type { AskedBetweenJobs } from '../../../core/removal/changedBetweenJobs.js';
import { whatTheWriteLeft } from '../../../core/common/thrownWrite.js';
import { tellingSendsAgain } from '../../../core/engine/sameSentTwice.js';
import type { BulkDeleteAnswer, DeletionOrg } from '../../../core/removal/deleteRecords.js';
import { namesOf } from '../../sync/callsDone.js';
import { namedRows, sendNoted, type CallGoing, type CallsOut } from '../../sync/callsOut.js';
import {
  readUnansweredCalls,
  unreadJobsOf,
  type RunningCallsOrg,
  type UnansweredCall,
} from '../../sync/unansweredCalls.js';
import type {
  EmptyDeleteCall,
  EmptyDraftCall,
  EmptyJournal,
  EmptyJournalLine,
} from './emptyJournal.js';

/** A record by its first fifteen characters. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/** Whether `call` was sent `ids`, told by the first of them and by how many they are. */
function sentThe(call: UnansweredCall | undefined, ids: readonly string[]): boolean {
  return call !== undefined && call.ids.length === ids.length && call.ids[0] === ids[0];
}

/** The calls of a run, as the lines of its journal are read one after the other. */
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
  /** The calls that set records to Draft no line answers, in the order they went. */
  private drafts: UnansweredCall[] = [];
  /** The last of them to go, while it may still be answered. */
  private draft: UnansweredCall | undefined;

  /** Read the journal's next line. */
  read(line: EmptyJournalLine): void {
    if (line.kind === 'attempt') {
      this.broke();
      this.draft = undefined;
      for (const call of this.open) this.over.add(call);
      return;
    }
    if (line.kind !== 'settled') return;
    for (const [call, left] of this.unanswered) {
      if (call.objectApiName !== line.objectApiName) continue;
      for (const id of [...line.deleted, ...line.gone]) left.delete(keyOf(id));
    }
    if (line.draftCall !== undefined) this.readDraft(line.objectApiName, line.draftCall);
    if (line.call === undefined) return;
    const { at, ids = [], job, broke, settled } = line.call;
    if (at !== undefined && this.going?.job === undefined && sentThe(this.going, ids)) {
      // The same call, gone again: it may run ten minutes from then.
      this.going!.at = at;
    } else if (at !== undefined) {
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

  private readDraft(
    objectApiName: string,
    { at, ids = [], broke, answered }: EmptyDraftCall,
  ): void {
    if (at !== undefined && this.draft && sentThe(this.draft, ids)) this.draft.at = at;
    else if (at !== undefined) {
      this.draft = { objectApiName, ids: [...ids], at };
      this.drafts.push(this.draft);
    }
    if (answered === true) this.drafts = this.drafts.filter((call) => call !== this.draft);
    if (answered === true || broke === true) this.draft = undefined;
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

  /** The calls that set records to Draft the org never answered, which it may still be running. */
  drafting(): UnansweredCall[] {
    return [...this.drafts];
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
  /** Told that a delete broke once it was out: the org may have deleted its records. */
  onBroken(): void;
  /** Names the calls that set records to Draft; without it, they are noted alone. */
  drafting?: {
    /** The Draft status the run sets the object's records to, once it is about to. */
    statusOf(objectApiName: string): string | undefined;
    /** As {@link CallNaming.write}, of such a call. */
    write(objectApiName: string, call: EmptyDraftCall): Promise<void>;
  };
  /** The run's calls while they are out, noted for what else reads the org. */
  callsOut?: CallsOut;
}

/** `org` with each delete named by `naming` before it goes, and a job by its id before the org has its data. */
export function namedDeletes(org: EmptyDeletes, naming: CallNaming): EmptyDeletes {
  // Written anew each time the network breaks the call and it goes again, dated by that send.
  const go = async (
    objectApiName: string,
    ids: readonly string[],
    sent?: CallGoing['sent'],
  ): Promise<void> => {
    await naming.write(objectApiName, { at: naming.now().toISOString(), ids: [...ids] });
    naming.callsOut?.goes({
      doing: 'delete',
      objectApiName,
      rows: ids.length,
      ...(sent ? { sent } : {}),
    });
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
  /** Send a call that sets the records `ids` to Draft, named in the journal while it is out. */
  const settingToDraft = async (
    { write }: NonNullable<CallNaming['drafting']>,
    objectApiName: string,
    ids: readonly string[],
    send: () => Promise<unknown>,
  ): Promise<unknown> => {
    const go = (): Promise<void> =>
      write(objectApiName, { at: naming.now().toISOString(), ids: [...ids] });
    await go();
    /** Not written, the call stays without an answer: the undo waits for it. */
    const ended = (how: EmptyDraftCall): Promise<void> =>
      write(objectApiName, how).catch(() => undefined);
    try {
      const answer = await tellingSendsAgain(go, send);
      await ended({ answered: true });
      return answer;
    } catch (err: unknown) {
      const lost = whatTheWriteLeft(err) === 'may-have-written';
      await ended(lost ? { broke: true } : { answered: true });
      throw err;
    }
  };
  return {
    query: (soql, options) => org.query(soql, options),
    ...(org.serverTime ? { serverTime: () => org.serverTime!() } : {}),
    ...(org.userId ? { userId: () => org.userId!() } : {}),
    // Those set back to Draft for the delete, and given their status back.
    update: (objectApiName, records, condition) => {
      const call = {
        doing: 'update',
        objectApiName,
        rows: records.length,
        ...namesOf(records),
      } as const;
      const send = (): Promise<unknown> =>
        sendNoted(naming.callsOut, call, () => org.update(objectApiName, records, condition));
      const draft = naming.drafting?.statusOf(objectApiName);
      // A status given back late is the one the undo gives back: that call is noted alone.
      return naming.drafting &&
        draft !== undefined &&
        records.every(({ Status }) => Status === draft)
        ? settingToDraft(
            naming.drafting,
            objectApiName,
            records.map(({ Id }) => String(Id)),
            send,
          )
        : send();
    },
    destroy: async (objectApiName, ids) => {
      // Named one by one: a resume that finds them gone knows the call for over.
      // A Bulk API job, of more records than a note holds, is asked of the org.
      const sent = namedRows(ids);
      await go(objectApiName, ids, sent);
      try {
        const answer = await tellingSendsAgain(
          () => go(objectApiName, ids, sent),
          () => org.destroy(objectApiName, ids),
        );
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
 * still be running a delete of it, or a call that sets records to Draft, with
 * when to ask again when that can be told; none once each has ended. The
 * caller holds the org's lock: a job the run left open is ended here.
 */
export async function callsUnderway(
  journal: Pick<EmptyJournal, 'head' | 'lines'>,
  org: RunningCallsOrg,
  now: () => Date,
): Promise<DataOpsEmptyRefusal | undefined> {
  const calls = new JournaledCalls();
  for await (const line of journal.lines()) calls.read(line);
  const clock = { now: () => now().getTime() };
  const deletes = await readUnansweredCalls(calls.withoutAnswer(), 'delete', org, clock);
  const drafts = await readUnansweredCalls(calls.drafting(), 'update', org, clock);
  const running = [...deletes.running, ...drafts.running];
  if (running.length === 0) return undefined;
  const said = running.map(
    ({ call, why }) =>
      `${call.ids.length.toLocaleString('en-US')} ${call.objectApiName} record(s): ${why}`,
  );
  const last = running
    .map((one) => one.retryAt)
    .reduce((a, b) => (a === undefined || b === undefined ? undefined : b > a ? b : a));
  const comes = [
    ...(deletes.running.length > 0 ? ['go to the recycle bin'] : []),
    ...(drafts.running.length > 0 ? ['be set to Draft'] : []),
  ].join(' or ');
  return {
    code: 'RUN_WRITING',
    message:
      `The emptying ${journal.head.runId} was cut off as it ` +
      `${deletes.running.length > 0 ? 'deleted' : 'set records to Draft'}, and the org may not ` +
      `be through: ${said.join('; ')}. Undone now, it would end as undone, and they would ` +
      `${comes} after it. ` +
      'Nothing was brought back.',
    ...(last !== undefined ? { retryAt: last } : {}),
    ...unreadJobsOf(running),
  };
}
