/**
 * The other runs of this machine beside a run, as a sweep and the reading
 * back of a call are told of them: the records each names, and, for one whose
 * records are not all named, when it may have written them.
 *
 * The records of a call no answer came for are told by the values it sent. A
 * run that loads the same rows again, from another window or a terminal,
 * leaves records with the same values, and only their Ids tell them from the
 * call's. Those of a run that names none — a command line's seen from the
 * panel, the panel's seen from a terminal, one killed in the same call —
 * cannot be told: two imports of one page, the first having written nothing,
 * read as one, and taking back the first deleted what the second had written.
 * While such a run may have written the object of the call in its time,
 * nothing is taken for the call's ({@link runsThatMayHaveWritten}).
 */

import type { ForgeRunBeside, ForgeUnendedRun } from '@sandforge/shared';
import { LONGEST_CALL_MS } from '../../core/common/callStillRunning.js';

/**
 * How far apart in time two runs may stand and still be taken to have
 * written in the same window: this machine's clock, which dates the runs that
 * kept no date of the org's, may stand a little off the org's.
 */
export const OTHER_RUN_LEEWAY_MS = 60_000;

/**
 * How long a Bulk API job no answer came for may still make its records, as
 * counted here: a day, as long as a run still writing counts
 * (`storageWritten.ts`). The org starts a job when it can.
 */
const JOB_COUNTED_MS = 24 * 60 * 60_000;

/** A span, in epoch milliseconds; a side nothing dates is not a number. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

/** A call or a Bulk API job of a run that names no record of it: its object, and when the org may have run it. */
export interface UnansweredWrite extends Span {
  readonly objectApiName: string;
}

/** Another run of this machine that wrote to the org. */
export interface OtherRun {
  /** The records it names: never this run's, but for those of {@link wroteOver}. */
  readonly ids: readonly string[];
  /** Of those, the ones it only wrote over: another run made them, and this one may have. */
  readonly wroteOver?: readonly string[];
  /** Set for a run whose records could not be named. */
  readonly idsUntold?: true;
  /** Set for a run that only changed records or deleted some: none it creates. */
  readonly createsNone?: true;
  /** Set for one that wrote only outside the window of the run it is told to. */
  readonly outsideWindow?: true;
  /** Of one that never said it ended, what the refusals name it by. */
  readonly unended?: ForgeUnendedRun;
  /** What it does, by its action in the audit trail, where it is known. */
  readonly action?: string;
  /** When it wrote, in epoch milliseconds, where it is known: see {@link Span}. */
  readonly from?: number;
  readonly to?: number;
  /**
   * Set for a run whose records are not named and that nothing says ended
   * with every call answered: the org may have run its last one for ten
   * minutes past `to`.
   */
  readonly lastCallUntold?: true;
  /** Of one that names its records, the calls and the jobs of it that name none. */
  readonly unanswered?: readonly UnansweredWrite[];
  /** The file, or the folder, of one that cannot be read (`runsNotRead.ts`). */
  readonly notRead?: string;
}

/**
 * When the org may have run a call sent at `sent` by this machine's clock and
 * at `went` by the org's: the other runs are dated by the one or by the other.
 *
 * @param first - When the first of its sends went, by this machine's clock, `sent` being the last.
 */
export function callSpan(sent: number, went: number, first = sent): Span {
  return {
    from: first + Math.min(0, went - sent),
    to: Math.max(sent, went) + LONGEST_CALL_MS,
  };
}

/** The records a run names as its own making, those it only wrote over left out. */
export function createdBy({ ids, wroteOver = [] }: OtherRun): string[] {
  const over = new Set(wroteOver.map((id) => id.slice(0, 15)));
  return ids.filter((id) => !over.has(id.slice(0, 15)));
}

/**
 * The other runs of this machine that wrote to an org in the time of the calls
 * of a run, or that nothing says did not. Never throws: a run that cannot be
 * read is told as one that may have (`runsNotRead.ts`).
 */
export type RunsDuring = (calls: Span) => Promise<readonly OtherRun[]>;

/**
 * When the org may have run a call sent `at`, or the Bulk API job it went as:
 * ten minutes, or a day; from `firstAt` on, of a call that went several times.
 */
export function unansweredWrite(call: {
  objectApiName: string;
  at: string;
  firstAt?: string;
  job?: string;
}): UnansweredWrite {
  return {
    objectApiName: call.objectApiName,
    from: Date.parse(call.firstAt ?? call.at),
    to: Date.parse(call.at) + (call.job === undefined ? LONGEST_CALL_MS : JOB_COUNTED_MS),
  };
}

/** Whether two spans meet, give or take {@link OTHER_RUN_LEEWAY_MS}; one not dated may be anywhere. */
export function spansMeet(one: Span, other: Span): boolean {
  return !(one.to < other.from - OTHER_RUN_LEEWAY_MS || one.from > other.to + OTHER_RUN_LEEWAY_MS);
}

/** When a run may have written, its last call counted where nothing says it was answered. */
export function withLastCall<T extends Span & Pick<OtherRun, 'lastCallUntold'>>(run: T): T {
  return run.lastCallUntold ? { ...run, to: run.to + LONGEST_CALL_MS } : run;
}

/** What a list names a run by: what it does, and `span`, of each date there is one of. */
function named(
  { action, notRead }: OtherRun,
  { from, to }: Span,
  unanswered?: true,
): ForgeRunBeside {
  const iso = (at: number): string => new Date(at).toISOString();
  return {
    ...(action !== undefined ? { action } : {}),
    ...(Number.isFinite(from) ? { from: iso(from) } : {}),
    ...(Number.isFinite(to) ? { to: iso(to) } : {}),
    ...(unanswered ? { unanswered } : {}),
    ...(notRead !== undefined ? { notRead } : {}),
  };
}

/**
 * Whether `run`, whose records are not all named, may have created records of
 * `objectApiName` in the time `during`, and what a list names it by. One
 * dated by its end alone may have begun at any time before it. Undefined for a
 * run every record of which is named, or that wrote at another time, or
 * creates none.
 */
export function mayHaveWritten(
  run: OtherRun,
  objectApiName: string,
  during: Span,
): ForgeRunBeside | undefined {
  if (run.idsUntold && !run.createsNone) {
    const { from = Number.NaN, to = Number.NaN } = run;
    const wrote = { from: from < to ? from : Number.NaN, to };
    if (spansMeet(withLastCall({ ...run, ...wrote }), during)) return named(run, wrote);
  }
  const name = objectApiName.toLowerCase();
  const calls = (run.unanswered ?? []).filter(
    (call) => call.objectApiName.toLowerCase() === name && spansMeet(call, during),
  );
  if (calls.length === 0) return undefined;
  const span = {
    from: Math.min(...calls.map(({ from }) => from)),
    to: Math.max(...calls.map(({ to }) => to)),
  };
  return named(run, span, true);
}

/** Those of `runs` that may have created records of `objectApiName` in the time `during`: {@link mayHaveWritten}. */
export function runsThatMayHaveWritten(
  runs: readonly OtherRun[],
  objectApiName: string,
  during: Span,
): ForgeRunBeside[] {
  return runs.flatMap((run) => mayHaveWritten(run, objectApiName, during) ?? []);
}
