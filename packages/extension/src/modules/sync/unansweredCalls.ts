/**
 * The calls of a run that named, before they went, the records they delete
 * and that no line of its file answers (`SyncRunCreations`, `deleting`), and
 * which of them the org may still be running.
 *
 * A process killed during such a call, or a connection that broke, leaves the
 * org to go on with it: a Bulk API job runs to its end once it is closed,
 * whatever became of its sender, and a REST call lasts ten minutes at most
 * (`callStillRunning`). A record it names that is still in the org is then
 * one it has yet to delete. Counted as back in the org already, as the first
 * removal of a run killed during a job of 250 contacts counted them all, it
 * went to the recycle bin seconds later, and no removal of the run looked for
 * it again.
 */

import {
  callLeftMs,
  endsAt,
  LONGEST_CALL_MS,
  mayStillRunWords,
} from '../../core/common/callStillRunning.js';
import { readJobResults, type IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { aheadAt, type ClockReading } from './clockReadings.js';

/** How long the org keeps a Bulk API job it has ended: one it no longer holds past this has ended. */
export const JOB_KEPT_MS = 7 * 24 * 60 * 60_000;

/** A call that named the records it deletes, no line of the run's file answering it. */
export interface UnansweredCall {
  objectApiName: string;
  /** The records it was sent, in their order. */
  ids: string[];
  /** When it went, its last try, on the clock of the machine that sent it. */
  at: string;
  /** The Bulk API job it is, once the org opened one. */
  job?: string;
}

/** Whether `call` was sent `ids`, told by the first of them and by how many they are. */
function sentThe(call: UnansweredCall, ids: readonly string[]): boolean {
  return call.ids.length === ids.length && call.ids[0] === ids[0];
}

/** The calls no line answers, as the lines of a run's file are read one after the other. */
export class UnansweredCalls {
  private readonly open = new Map<string, UnansweredCall[]>();

  /**
   * A line names records a call is about to delete. The lines of one call
   * carry one date; a call tried again names its records once more, and is
   * dated by its last try.
   */
  named(objectApiName: string, ids: readonly string[], at: string): void {
    const calls = this.open.get(objectApiName) ?? [];
    this.open.set(objectApiName, calls);
    const last = calls.at(-1);
    if (last && last.job === undefined) {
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

  /** The org opened the Bulk API job the object's last call is. */
  opened(objectApiName: string, job: string): void {
    const last = this.open.get(objectApiName)?.at(-1);
    if (last) last.job = job;
  }

  /** The object's last call answered: one before it that broke stays without an answer. */
  answered(objectApiName: string): void {
    this.open.get(objectApiName)?.pop();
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
}

/** What tells whether the org is still running a call: its clock, and its Bulk API jobs. */
export interface RunningCallsOrg {
  serverTime?: () => Promise<string>;
  ingestJobs?: IngestJobReading;
}

/**
 * Those of `calls` the org may still be running, read from it now: a Bulk API
 * job by its id, a REST call by when it went.
 *
 * Asked before the records are read: what a call found ended here has deleted
 * is in the recycle bin by then. A job that cannot be read back is taken for
 * running until the org would keep it no longer ({@link JOB_KEPT_MS}).
 *
 * @param options - `clock`, what the run's file says of the org's clock;
 *   `leaveOpen` for a read that writes nothing, which aborts no job left open.
 */
export async function callsStillRunning(
  calls: readonly UnansweredCall[],
  org: RunningCallsOrg,
  options: { clock?: readonly ClockReading[]; leaveOpen?: true; now?: () => number } = {},
): Promise<CallStillRunning[]> {
  if (calls.length === 0) return [];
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
  for (const call of calls) {
    const ahead = await aheadNow();
    const sentAt = Date.parse(call.at) + (aheadAt(options.clock, call.at) ?? ahead);
    const orgNow = now() + ahead;
    if (call.job === undefined) {
      // No job named: a REST call, or a job never closed, which deletes nothing.
      const leftMs = callLeftMs(sentAt, orgNow);
      if (leftMs === 0) continue;
      const retryAt = endsAt(leftMs, now());
      running.push({
        call,
        retryAt,
        why: `their delete got no answer: ${mayStillRunWords(retryAt, leftMs)}`,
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
    if (read.state === 'ended' || read.state === 'never-closed') continue;
    if (read.state === 'running') {
      running.push(
        read.openUntil !== undefined
          ? {
              call,
              retryAt: read.openUntil,
              why:
                `${job}, which deletes them, is open and never closed: it deletes nothing unless ` +
                `it is closed, and is ended when read again from ${read.openUntil}`,
            }
          : {
              call,
              why: `${job} is still deleting them in the org: ask again once it has ended`,
            },
      );
      continue;
    }
    const until = sentAt + JOB_KEPT_MS + LONGEST_CALL_MS;
    if (Number.isFinite(until) && orgNow >= until) continue;
    running.push({
      call,
      why:
        `${job}, which deletes them, could not be read back (${read.reason}), and may still be ` +
        'running: ask again once the org answers for it' +
        (Number.isFinite(until)
          ? `, or from ${endsAt(until - orgNow, now())}, when no job of that day is left`
          : ''),
    });
  }
  return running;
}
