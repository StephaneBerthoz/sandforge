/**
 * The calls of a run that named, before they went, the records they delete or
 * write over and that no line of its file answers (`SyncRunCreations`,
 * `deleting`, `overwriting`), and which of them the org may still be running.
 *
 * A process killed during such a call, or a connection that broke, leaves the
 * org to go on with it: a Bulk API job runs to its end once it is closed,
 * whatever became of its sender, and a REST call lasts ten minutes at most
 * (`callStillRunning`). A record it names that is still in the org is then
 * one it has yet to delete. Counted as back in the org already, as the first
 * removal of a run killed during a job of 250 contacts counted them all, it
 * went to the recycle bin seconds later, and no removal of the run looked for
 * it again. So with a record given back its values from before while an update
 * of the run is still to write it: they are written over once more, and the
 * removal has them for given back.
 */

import {
  callLeftMs,
  endsAt,
  LONGEST_CALL_MS,
  mayStillRunWords,
} from '../../core/common/callStillRunning.js';
import { readJobResults, type IngestJobReading } from '../../core/engine/ingestJobRead.js';
import type { ForgeUpdateSent } from '@sandforge/shared';
import { aheadAt, type ClockReading } from './clockReadings.js';
import { jobPricedEnd } from './jobPricedEnd.js';
import { jobSettled } from './settledJobs.js';

/** How long the org keeps a Bulk API job it has ended: one it no longer holds past this has ended. */
export const JOB_KEPT_MS = 7 * 24 * 60 * 60_000;

/** A call that named the records it deletes or writes over, no line of the run's file answering it. */
export interface UnansweredCall {
  objectApiName: string;
  /** The records it was sent, in their order. */
  ids: string[];
  /** How many it was sent, where what names it says no more than that. */
  rows?: number;
  /** When it went, its last try, on the clock of the machine that sent it. */
  at: string;
  /** The Bulk API job it is, once the org opened one. */
  job?: string;
  /**
   * What it was sent for some of those records, or all, by a digest of the
   * values: one that holds another since is someone's change (`landedLate`).
   */
  sent?: ForgeUpdateSent['rows'];
}

/** Whether `call` was sent `ids`, told by the first of them and by how many they are. */
function sentThe(call: UnansweredCall, ids: readonly string[]): boolean {
  return call.ids.length === ids.length && call.ids[0] === ids[0];
}

/** The calls no line answers, as the lines of a run's file are read one after the other. */
export class UnansweredCalls {
  private readonly open = new Map<string, UnansweredCall[]>();
  /** Per object, the records a call about to go names, until a line says it goes. */
  private readonly toGo = new Map<string, Pick<UnansweredCall, 'ids' | 'at' | 'sent'>>();
  /** Those that broke once out: no line that follows is of theirs. */
  private readonly over = new Set<UnansweredCall>();
  /** The date of each object's last answer, none once a call of it was named since. */
  private readonly answers = new Map<string, string>();

  /**
   * A line names records a call that goes at once deletes. The lines of one
   * call carry one date; a call tried again names its records once more, and
   * is dated by its last try.
   */
  named(objectApiName: string, ids: readonly string[], at: string): void {
    this.answers.delete(objectApiName);
    const calls = this.open.get(objectApiName) ?? [];
    this.open.set(objectApiName, calls);
    const last = this.goingOf(objectApiName);
    if (last) {
      if (sentThe(last, ids)) {
        last.at = at;
        return;
      }
      if (last.at === at) {
        for (const id of ids) last.ids.push(id);
        return;
      }
    }
    calls.push({ objectApiName, ids: [...ids], at });
  }

  /**
   * A line names records a call would write over: it goes once a line after
   * these says so ({@link sent}). A run cancelled in between sent nothing.
   */
  toWrite(
    objectApiName: string,
    ids: readonly string[],
    at: string,
    sent?: ForgeUpdateSent['rows'][number],
  ): void {
    let named = this.toGo.get(objectApiName);
    if (named?.at === at) for (const id of ids) named.ids.push(id);
    else this.toGo.set(objectApiName, (named = { ids: [...ids], at }));
    if (sent) (named.sent ??= []).push(sent);
  }

  /** The object's call goes at `at`: the one {@link toWrite} named, or the last again. */
  sent(objectApiName: string, at: string): void {
    const named = this.toGo.get(objectApiName);
    if (named) {
      this.toGo.delete(objectApiName);
      this.named(objectApiName, named.ids, at);
      const going = this.open.get(objectApiName)?.at(-1);
      if (going && named.sent) going.sent = named.sent;
      return;
    }
    const last = this.goingOf(objectApiName);
    if (last) last.at = at;
  }

  /** The object's last call broke once it was out: it stays without an answer, whatever comes after. */
  broke(objectApiName: string): void {
    const last = this.open.get(objectApiName)?.at(-1);
    if (last) this.over.add(last);
  }

  /** The org opened the Bulk API job the object's last call is. */
  opened(objectApiName: string, job: string): void {
    const last = this.open.get(objectApiName)?.at(-1);
    if (last) last.job = job;
  }

  /**
   * The object's last call answered, at `at`: one before it that broke stays
   * without an answer. An answer longer than a line takes several, of one date.
   */
  answered(objectApiName: string, at: string): void {
    if (this.answers.get(objectApiName) === at) return;
    this.answers.set(objectApiName, at);
    if (!this.toGo.delete(objectApiName)) this.open.get(objectApiName)?.pop();
  }

  /** The object's last call, while a line may still be of it: no job yet, and not broken. */
  private goingOf(objectApiName: string): UnansweredCall | undefined {
    const last = this.open.get(objectApiName)?.at(-1);
    return last === undefined || last.job !== undefined || this.over.has(last) ? undefined : last;
  }

  /** Those left without an answer, per object, in the order they went. */
  read(): UnansweredCall[] {
    return [...this.open.values()].flat();
  }
}

/** A call the org may still be running. */
export interface CallStillRunning {
  call: UnansweredCall;
  /** Why it may be, and when to ask again, in words. */
  why: string;
  /** When it has ended at the latest, or is ended, when that can be told. */
  retryAt?: string;
  /**
   * When it may have written by now, in epoch milliseconds on the org's clock;
   * absent for a job open or queued, which has written nothing. Of a job that
   * could not be read back it is not known, and `unread` says why.
   */
  wrote?: { from: number; until: number; unread?: string };
  /** The job, when the org cannot be asked about it: a person's word settles it (`settleUnreadJobs`). */
  unreadJob?: string;
}

/** A call that has ended, and when the org may have run it, in epoch milliseconds on its clock. */
export interface CallEnded {
  call: UnansweredCall;
  from: number;
  until: number;
  /** Why its job could not be read back: nothing it names is taken for what it wrote. */
  unread?: string;
}

/** A call that may have written, by now or by its end: see {@link CallStillRunning.wrote}. */
export interface CallLanding extends CallEnded {
  /** It wrote again records the run created, which a removal deletes (`landedLate`). */
  created?: boolean;
}

/** The jobs among `running` a person's word settles, as a refusal names them; no key when there is none. */
export function unreadJobsOf(running: readonly CallStillRunning[]): { unreadJobs?: string[] } {
  const jobs = [...new Set(running.flatMap(({ unreadJob }) => unreadJob ?? []))];
  return jobs.length > 0 ? { unreadJobs: jobs } : {};
}

/** The jobs a person's word settles among what is counted of several objects; no key when there is none. */
export function unreadJobsAmong(counted: ReadonlyArray<Pick<UnderwayCount, 'unreadJobs'>>): {
  unreadJobs?: string[];
} {
  const jobs = [...new Set(counted.flatMap(({ unreadJobs }) => unreadJobs ?? []))];
  return jobs.length > 0 ? { unreadJobs: jobs } : {};
}

/** What a read of the calls no line answers found. */
export interface UnansweredRead {
  /** Those the org may still be running, in the order given. */
  running: CallStillRunning[];
  /** Those that have ended, but for a job that wrote nothing, or whose end the org does not date. */
  ended: CallEnded[];
  /**
   * When the org ended the last of the Bulk API jobs that have ended, by the
   * clock of the machine that sent them: they wrote until then. Absent when
   * none has, or the org does not date it.
   */
  jobsEndedAt?: string;
}

/** Of the calls of a run no line answers, those the org may still be running as it is taken back. */
export interface RunCallsNow<Run> {
  /** The run, dated by the last write of a job that ran on after it. */
  run: Run;
  /** Those that delete records. */
  deleting: CallStillRunning[];
  /** Those that write records over. */
  overwriting: CallStillRunning[];
  /** Those that wrote records over, ended by now: what they wrote may be dated after the run (`landedLate`). */
  overwrote: CallEnded[];
  /**
   * Those that write again records the run created, ended or not: what they
   * wrote may be dated after the run too. A removal waits for none of them, as
   * it deletes the records: one the org runs later finds them gone.
   */
  landing: CallLanding[];
}

/** What tells whether the org is still running a call: its clock, and its Bulk API jobs. */
export interface RunningCallsOrg {
  serverTime?: () => Promise<string>;
  ingestJobs?: IngestJobReading;
}

/**
 * Which of `calls` the org may still be running, read from it now: a Bulk API
 * job by its id, a REST call by when it went.
 *
 * Asked before the records are read: what a call found ended here has deleted
 * is in the recycle bin by then. A job that cannot be read back is taken for
 * running until the org would keep it no longer ({@link JOB_KEPT_MS}); only
 * until it is priced to have ended once the org says it holds no such job, or
 * a person that it has ended (`settledJobs.ts`).
 *
 * @param doing - What they do to the records they name.
 * @param options - `clock`, what the run's file says of the org's clock;
 *   `leaveOpen` for a read that writes nothing, which aborts no job left open.
 */
export async function readUnansweredCalls(
  calls: readonly UnansweredCall[],
  doing: 'delete' | 'update' | 'undelete' | 'insert',
  org: RunningCallsOrg,
  options: { clock?: readonly ClockReading[]; leaveOpen?: true; now?: () => number } = {},
): Promise<UnansweredRead> {
  if (calls.length === 0) return { running: [], ended: [] };
  const words =
    doing === 'delete'
      ? { does: 'deletes', doing: 'deleting' }
      : { does: 'writes', doing: 'writing' };
  const now = options.now ?? (() => Date.now());
  /** How far the org's clock stands ahead of this machine's now, asked once; 0 untold. */
  let asked: Promise<number> | undefined;
  const aheadNow = (): Promise<number> => {
    asked ??= (async () => {
      try {
        const before = now();
        const said = Date.parse((await org.serverTime?.()) ?? '');
        return Number.isFinite(said) ? said - (before + now()) / 2 : 0;
      } catch {
        return 0;
      }
    })();
    return asked;
  };
  const running: CallStillRunning[] = [];
  const endedCalls: CallEnded[] = [];
  let jobsEnded = Number.NEGATIVE_INFINITY;
  for (const call of calls) {
    const ahead = await aheadNow();
    /** How far the org's clock stood ahead of this machine's as the call went. */
    const aheadThen = aheadAt(options.clock, call.at) ?? ahead;
    const sentAt = Date.parse(call.at) + aheadThen;
    const orgNow = now() + ahead;
    if (call.job === undefined) {
      // No job named: a REST call, or a job never closed, which writes nothing.
      const leftMs = callLeftMs(sentAt, orgNow);
      if (leftMs === 0) {
        endedCalls.push({ call, from: sentAt, until: sentAt + LONGEST_CALL_MS });
        continue;
      }
      const retryAt = endsAt(leftMs, now());
      running.push({
        call,
        wrote: { from: sentAt, until: sentAt + LONGEST_CALL_MS },
        retryAt,
        why: `their ${doing} got no answer: ${mayStillRunWords(retryAt, leftMs)}`,
      });
      continue;
    }
    const job = `Bulk API job ${call.job}`;
    const read = org.ingestJobs
      ? await readJobResults(org.ingestJobs, call.job, {
          now,
          successfulOnly: true,
          ...(options.leaveOpen ? { leaveOpen: true as const } : {}),
        })
      : { state: 'unread' as const, reason: 'jobs are not read here' };
    if (read.state === 'ended') {
      // Aborted while it was open, or failed before its first row: it wrote nothing.
      if (read.info.numberRecordsProcessed === 0) continue;
      const until = Date.parse(read.info.systemModstamp ?? '');
      if (Number.isFinite(until)) endedCalls.push({ call, from: sentAt, until });
      if (until - aheadThen > jobsEnded) jobsEnded = until - aheadThen;
      continue;
    }
    if (read.state === 'never-closed') continue;
    if (read.state === 'running') {
      running.push(
        read.openUntil !== undefined
          ? {
              call,
              retryAt: read.openUntil,
              why:
                `${job}, which ${words.does} them, is open and never closed: it ${words.does} nothing ` +
                `unless it is closed, and is ended when read again from ${read.openUntil}`,
            }
          : {
              call,
              ...(read.info?.state === 'InProgress'
                ? { wrote: { from: sentAt, until: Number.POSITIVE_INFINITY } }
                : {}),
              why: `${job} is still ${words.doing} them in the org: ask again once it has ended`,
            },
      );
      continue;
    }
    const until = sentAt + JOB_KEPT_MS + LONGEST_CALL_MS;
    if (Number.isFinite(until) && orgNow >= until) continue;
    const wrote = { from: sentAt, until: Number.POSITIVE_INFINITY, unread: read.reason };
    const priced = jobPricedEnd({ at: call.at, rows: call.rows ?? call.ids.length }, aheadThen);
    if (Number.isFinite(priced) && ('gone' in read || jobSettled(call.job))) {
      if (orgNow >= priced) {
        endedCalls.push({ call, from: sentAt, until: priced, unread: read.reason });
        continue;
      }
      const retryAt = endsAt(priced - orgNow, now());
      running.push({
        call,
        wrote,
        retryAt,
        why:
          `${job}, which ${words.does} them, could not be read back (${read.reason}), and is ` +
          `priced to have ended by ${retryAt}: ask again from then`,
      });
      continue;
    }
    running.push({
      call,
      wrote,
      unreadJob: call.job,
      why:
        `${job}, which ${words.does} them, could not be read back (${read.reason}), and may still be ` +
        'running: ask again once the org answers for it' +
        (Number.isFinite(until)
          ? `, or from ${endsAt(until - orgNow, now())}, when no job of that day is left`
          : ''),
    });
  }
  return {
    running,
    ended: endedCalls,
    ...(Number.isFinite(jobsEnded) ? { jobsEndedAt: new Date(jobsEnded).toISOString() } : {}),
  };
}

/** What is said of the records of an object the org may still be running a call over. */
export interface UnderwayCount {
  underway?: number;
  retryAt?: string;
  /** Of those calls, the jobs a person's word settles: see {@link CallStillRunning.unreadJob}. */
  unreadJobs?: string[];
}

/** One more record of an object the org may still be running a call over, in what is said of it. */
export function countUnderway(
  result: UnderwayCount,
  { retryAt, unreadJob }: Pick<CallStillRunning, 'retryAt' | 'unreadJob'>,
): void {
  result.underway = (result.underway ?? 0) + 1;
  if (unreadJob !== undefined && !result.unreadJobs?.includes(unreadJob)) {
    result.unreadJobs = [...(result.unreadJobs ?? []), unreadJob];
  }
  if (retryAt !== undefined && !(Date.parse(retryAt) <= Date.parse(result.retryAt ?? ''))) {
    result.retryAt = retryAt;
  }
}

/** The call each record is of, by its first fifteen characters, of those the org may still be running. */
export function callOfRecord(
  running: readonly CallStillRunning[] = [],
): ReadonlyMap<string, CallStillRunning> {
  return new Map(
    running.flatMap((one) =>
      one.call.ids.map((id): [string, CallStillRunning] => [id.slice(0, 15), one]),
    ),
  );
}

/** Of `ids`, how many are of a call of `running`, and when to ask again, as a removal counts them. */
export function underwayOf(
  ids: readonly string[],
  running: ReadonlyMap<string, CallStillRunning>,
): UnderwayCount {
  const counted: UnderwayCount = {};
  for (const id of ids) {
    const one = running.get(id.slice(0, 15));
    if (one) countUnderway(counted, one);
  }
  return counted;
}

/**
 * The Bulk API jobs no line of the run's file answers that deleted records,
 * or wrote them over: a removal reads each, and leaves what one still runs
 * over to the next.
 */
export function ownJobsOpen(
  run: Partial<Record<'deletesOpen' | 'overwritesOpen' | 'updatesOpen', readonly UnansweredCall[]>>,
): string[] {
  const calls = [run.deletesOpen, run.overwritesOpen, run.updatesOpen].flatMap(
    (some) => some ?? [],
  );
  return [...new Set(calls.flatMap(({ job }) => job ?? []))];
}

/**
 * What the org still runs of a run being taken back, asked before anything of
 * the run is read. A call found running here is left alone, though it ended
 * a moment later: the next removal takes what it leaves.
 *
 * A Bulk API job the run left running wrote after the run's last line. The
 * records it wrote, dated by it, read as changed since the run by someone, and
 * its removal kept them: the run's last write is that job's end. Not that of
 * a job that wrote again what the run created: the records it names are told
 * one by one ({@link RunCallsNow.landing}), and the others were not its to write.
 */
export async function runCallsNow<
  Run extends {
    deletesOpen?: readonly UnansweredCall[];
    overwritesOpen?: readonly UnansweredCall[];
    updatesOpen?: readonly UnansweredCall[];
    clock?: readonly ClockReading[];
    lastWriteAt?: string;
  },
>(run: Run, org: RunningCallsOrg, options: { leaveOpen?: true } = {}): Promise<RunCallsNow<Run>> {
  const read = (
    calls: readonly UnansweredCall[] = [],
    doing: 'delete' | 'update',
  ): Promise<UnansweredRead> =>
    readUnansweredCalls(calls, doing, org, {
      ...(run.clock ? { clock: run.clock } : {}),
      ...options,
    });
  const deletes = await read(run.deletesOpen, 'delete');
  const overwrites = await read(run.overwritesOpen, 'update');
  const updates = await read(run.updatesOpen, 'update');
  const last = [run.lastWriteAt, deletes.jobsEndedAt, overwrites.jobsEndedAt]
    .filter((at) => at !== undefined)
    .reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a), run.lastWriteAt ?? '');
  return {
    run: last === (run.lastWriteAt ?? '') ? run : { ...run, lastWriteAt: last },
    deleting: deletes.running,
    overwriting: overwrites.running,
    overwrote: overwrites.ended,
    landing: [
      ...updates.ended,
      ...updates.running.flatMap(({ call, wrote }) => (wrote ? [{ call, ...wrote }] : [])),
    ].map((landing) => ({ ...landing, created: true })),
  };
}
