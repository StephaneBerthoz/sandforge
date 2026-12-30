/**
 * The REST call a run of `sandforge seed` or `sandforge sync` had under way
 * when it stopped, as their removals say it and settle it.
 *
 * A run killed during a REST call leaves in the org up to the rows of that
 * call, whose ids the org never gave back: its file names the call and none
 * of its records (`SyncRunKept.inFlight`). Sync's removal said so; Seed's read
 * the Bulk API jobs alone, and a seed killed during its first call said "The
 * run created nothing" with up to 200 records of it in the org. Both now say
 * the call on a line, and under one `--json` key, `inFlightCall`.
 *
 * Nothing of the call is deleted on a guess: the records the run's user
 * created in its window are for `--sweep-list` to show, and for `--sweep` to
 * take what it ties to the run. The call's object is among the objects either
 * looks at, created by the run or not (`SweepInput.calledObjects`). Once one
 * of them has looked through the call's window on that object and nothing of
 * it is left there, the run's file takes a mark
 * (`SyncRunCreations.settleInFlight`), the command's `--json` says so, and no
 * removal names the call again. What is left is counted, with what takes it:
 * a listing that found 150 accounts tied to nothing settled the call, and the
 * accounts left every list of what the run left. The call's date is this
 * machine's, the window the org's: the two are set side by side by how far
 * the org's clock stood as the run wrote, by the reading its file keeps
 * (`clockReadings`), or, of a file that keeps none, when the sweep read it
 * ({@link orgClock}), checked against how the org dated the run's own
 * records, and a call that cannot be placed so settles nothing. Nor does a
 * look at a call the org may still be running, ten minutes at most after it
 * went (`callStillRunning`): a run killed during a call, listed at once with
 * nothing of it there, was settled, and the org wrote its rows a moment
 * later, in no list and copied again by the next run. Nor does what
 * a user without View All Data was shown: a sweep and its listing leave out,
 * without a word, what sharing hides from the user they read as.
 *
 * Kept here, beside the runs it settles, for the Sync page's removal as for
 * the command lines: settled by the command line alone, a call a closed
 * window stopped during refused every later run of its configuration from the
 * page (`earlierRunOpen`), with no way out there. The command lines name the
 * options of their own removal in what they say (`OptionWords`).
 */

import type {
  CallStaysLeft,
  CallStaysWhy,
  CallUnchecked,
  ForgeSweepListing,
  ForgeSweepResult,
  ForgeSweepUnread,
  ForgeSweepUnreadCode,
  ForgeSweepWindow,
  ForgeWrittenBetween,
} from '@sandforge/shared';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import {
  LONGEST_CALL_MS,
  callLeftMs,
  endsAt,
  mayStillRunWords,
} from '../../core/common/callStillRunning.js';
import { CALL_PRINTS, printsOfCall } from '../../core/common/callPrints.js';
import { unseenIn, type ReadAsConnection } from '../../core/metadata/readAs.js';
import type { UnansweredRows } from '../forge/handWorkOfCalls.js';
import { SWEEP_TRAIL_MS, USER_UNTOLD_REFUSAL, type SweepInput } from '../forge/ForgeRunSweep.js';
import { createdRead, type RunWrites } from '../seed/seedRunSweep.js';
import { aheadAt, clockOff } from './clockReadings.js';
import type {
  CallSettledBy,
  SyncRunCall,
  SyncRunCreations,
  SyncRunKept,
} from './SyncRunCreations.js';

/**
 * How what is said of a call names an option of a sweep, as the reader runs
 * it: a command line's own removal (`sweepOptionWords`), or the option as it
 * is, the default.
 */
export type OptionWords = (option: string) => string;

/** The option as it is. */
const asItIs: OptionWords = (option) => option;

/** The call, as a removal's line and its `--json` name it: its object, its rows, when it went. */
export interface InFlightCall {
  objectApiName: string;
  rows: number;
  /** When it went, on this machine's clock. */
  at: string;
  /** When the first of its sends went, `at` dating the last: see {@link SyncRunCall.sends}. */
  firstAt?: string;
  /**
   * Set for an upsert whose every row went to a record the run's file names:
   * how many of those the org no longer holds, and may have made anew. No
   * other row of it is out of the file (`withUpsertsLookedFor`).
   */
  gone?: number;
  /** Set by the command that settled it, its `--json` saying so; no later one names it. */
  settled?: true;
  /** What settled it: the sweep, or its listing. */
  by?: CallSettledBy;
  /**
   * Set for a call that broke once it was out (`SyncRunKept.brokenCalls`):
   * the run went on, or ended, and the call stays named all the same.
   */
  broke?: true;
  /**
   * Set when its window cannot be checked, and why: the run created
   * records, and none of them is left in the org or its recycle bin to date
   * that window (`runGone`); or it created none, and the user it wrote as
   * cannot be told, which a sweep looks for (`userUnknown`). Or when that
   * window was looked through and a sweep can do no more: it holds records of
   * the call's object the call or a person made, and nothing tells which
   * (`handWork`); or the call has no place in it by the org's clock, or its
   * object is one no sweep of the run looks at (`unplaced`). No sweep settles
   * it then; the person does, {@link ACCEPT_UNREAD_CALL}. Never set for a read
   * that failed: the next one may say what is there.
   */
  unchecked?: CallUnchecked;
  /**
   * Set while the org may still be running it: when the same line may settle
   * it, by this machine's clock.
   */
  retryAt?: string;
}

/** Why a call's window cannot be checked: see {@link InFlightCall.unchecked}. */
export type { CallUnchecked };

/**
 * What a removal does beside settling a call at a word, as its line says it
 * for Seed and Sync alike: the command is the run's removal, and takes back
 * the rest of the run.
 */
export const ACCEPT_UNREAD_CALL_DOES =
  'deleting nothing of the call, as that removal undoes the rest of the run';

/**
 * {@link ACCEPT_UNREAD_CALL_DOES}, of a Sync run, which writes over records
 * and deletes some: a seed does neither.
 */
export const ACCEPT_UNREAD_CALL_DOES_SYNC = `${ACCEPT_UNREAD_CALL_DOES}: what it wrote over given back, what it deleted brought back`;

/**
 * {@link ACCEPT_UNREAD_CALL_DOES} where the org takes no delete, a production
 * one: the word goes alone there, and the removal it rides on is not made.
 * The call's word goes once no Bulk API job of the run is open (`wordAlone`).
 */
function acceptedAlone(jobs: SyncRunKept['jobs']): string {
  const open = (jobs ?? []).map((job) => job.job ?? job.objectApiName);
  const once = open.length > 0 ? `once Bulk API job ${open.join(', ')} is settled, ` : '';
  return (
    `${once}deleting nothing: the org takes no delete, and nothing of the run is undone ` + 'there'
  );
}

/**
 * The flag of a seed's or a sync's removal that settles, at the person's
 * word, a call whose window cannot be checked: `<Object>@<date>`, the call's
 * object and the date its line gives it ({@link callWord}), as
 * `--accept-unread-job` settles a job the org can no longer be asked about.
 */
export const ACCEPT_UNREAD_CALL = '--accept-unread-call';

/** A call as {@link ACCEPT_UNREAD_CALL} names it: its object, `@`, its date. */
export function callWord(call: Pick<InFlightCall, 'objectApiName' | 'at'>): string {
  return `${call.objectApiName}@${call.at}`;
}

/**
 * Every REST call of a run whose records the org may hold and whose ids it
 * never gave back, that no sweep settled: the call under way of a run with no
 * end that no Bulk API job id names, a job being read back by its id
 * (`answerJobsInFlight`); then each call that broke once it was out, whether
 * the run went on and ended or not (`SyncRunKept.brokenCalls`). Named by the
 * call under way alone, a call that broke was forgotten at the next call's
 * line, or at the run's end, and its removal ended on 0.
 */
export function restCallsOpen(
  run: Partial<Pick<SyncRunKept, 'end' | 'inFlight' | 'brokenCalls'>>,
): InFlightCall[] {
  const call = run.inFlight;
  const named = ({ objectApiName, rows, at, sends, gone }: SyncRunCall): InFlightCall => ({
    objectApiName,
    rows,
    at,
    ...(sends !== undefined ? { firstAt: sends[0] } : {}),
    ...(gone !== undefined ? { gone } : {}),
  });
  const underWay =
    run.end === undefined && call !== undefined && call.job === undefined ? [named(call)] : [];
  const broken = (run.brokenCalls ?? []).map((one): InFlightCall => ({
    ...named(one),
    broke: true,
  }));
  return [...underWay, ...broken];
}

/** When each send of a call a run's file names went, of one that went several times. */
function sendsOfCall(
  run: Pick<SyncRunKept, 'inFlight' | 'brokenCalls'>,
  call: Pick<InFlightCall, 'objectApiName' | 'at'>,
): string[] | undefined {
  return [run.inFlight, ...(run.brokenCalls ?? [])].find(
    (one) => one?.objectApiName === call.objectApiName && one.at === call.at,
  )?.sends;
}

/** The most records of its object the call can have made: its rows, less those a record in the org is named for. */
export function mostMade({ rows, gone }: Pick<InFlightCall, 'rows' | 'gone'>): number {
  return gone ?? rows;
}

/**
 * The rows a run sent that no answer came for, by object, REST calls first
 * ({@link restCallsOpen}), then each Bulk API job no line of its file answers:
 * what its user is seen to have created there may be the run's own.
 */
export function unansweredRowsOf(
  run: Partial<Pick<SyncRunKept, 'end' | 'inFlight' | 'brokenCalls' | 'jobs'>>,
): UnansweredRows[] {
  return [
    ...restCallsOpen(run).map((call) => ({ ...call, rows: mostMade(call) })),
    ...(run.jobs ?? []),
  ].map(({ objectApiName, rows }) => ({ objectApiName, rows }));
}

/**
 * The REST call a removal names first of {@link restCallsOpen}, or undefined:
 * its sweep settles the others with it ({@link callAfterSweep}).
 */
export function restCallUnderWay(
  run: Pick<SyncRunKept, 'end' | 'inFlight' | 'brokenCalls'>,
): InFlightCall | undefined {
  return restCallsOpen(run)[0];
}

/**
 * The line a removal says of the call.
 *
 * @param listingWords - What shows the run's window, as the command names it
 *   (`sweepOptionWords('--sweep-list')`).
 */
export function inFlightCallLine(call: InFlightCall, target: string, listingWords: string): string {
  const what = call.broke
    ? `a call of ${call.rows} ${call.objectApiName} row(s) broke once it was out, its answer ` +
      'never back'
    : `the run stopped during a call of ${call.rows} ${call.objectApiName} row(s)`;
  const { gone } = call;
  const left =
    gone === undefined
      ? `those ${target} took are not in its file, and stay`
      : `${gone} of the records this call wrote over ${gone === 1 ? 'is' : 'are'} gone: the org may ` +
        `have made ${gone === 1 ? 'it' : 'them'} anew, under an Id its file does not name`;
  return (
    `  ${what}: ${left}; ` + `${listingWords} shows what the run's user created in the run's window`
  );
}

/**
 * The call under `inFlightCall`, for a removal's `--json`: with `settled` and
 * `by` from the command that settled it, and nothing from a later one.
 */
export function inFlightCallJson(call: InFlightCall | undefined): { inFlightCall?: InFlightCall } {
  if (!call) return {};
  const { objectApiName, rows, at, gone } = call;
  return {
    inFlightCall: {
      objectApiName,
      rows,
      at,
      ...(gone !== undefined ? { gone } : {}),
      ...(call.settled ? { settled: true as const, ...(call.by ? { by: call.by } : {}) } : {}),
      ...(call.broke ? { broke: true as const } : {}),
      // Its window not checked, and why: what the line says, the JSON says.
      ...(call.unchecked ? { unchecked: call.unchecked } : {}),
      ...(call.retryAt !== undefined ? { retryAt: call.retryAt } : {}),
    },
  };
}

/**
 * A Bulk API job of the run the person settled though the org could not be
 * asked about it (`--accept-unread-job`), as its answer in the run's file
 * says it (`acceptedJobsIn`).
 */
export interface AcceptedJob {
  job: string;
  objectApiName: string;
  /** When it went, by this machine's clock. */
  at: string;
  /** When the person settled it. */
  settledAt?: string;
}

/**
 * A REST call of the run the person settled at a word, no sweep able to
 * check its window ({@link ACCEPT_UNREAD_CALL}), as its mark in the run's
 * file says it (`callSettled`, `by: "accepted"`).
 */
export interface AcceptedCall {
  call: true;
  objectApiName: string;
  /** When it went, by this machine's clock. */
  at: string;
  /** When the person settled it. */
  settledAt?: string;
}

/** An ISO date as the day and the minute it says, in UTC; as it is when it says none. */
export function minuteOf(at: string | number): string {
  const date = new Date(at);
  return Number.isFinite(date.getTime())
    ? `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`
    : String(at);
}

/**
 * What a removal says of a run whose file leaves it nothing to remove: removed
 * already, or created nothing — unless it stopped during a call, or its file
 * names a Bulk API job no line of it answers, either of which may have
 * created records its file never named, or one the person settled though
 * no line of the org answered it. Settled so, the run whose job was its only
 * write said "The run created nothing" to every removal and preview after.
 *
 * @param jobs - The jobs the run's file names that no line of it answers,
 *   which this removal did not read back: a preview reads none.
 * @param accepted - The jobs and the calls the person settled
 *   (`acceptedJobsIn`): settled so, a call that had written in the org left
 *   "The run created nothing" said of a run it wrote in.
 */
export function nothingToRemoveLines(
  removedAt: string | undefined,
  call: InFlightCall | undefined,
  target: string,
  listingWords: string,
  jobs = 0,
  accepted: ReadonlyArray<AcceptedJob | AcceptedCall> = [],
): string[] {
  const head =
    removedAt !== undefined
      ? `what the run created was deleted already, on ${removedAt}`
      : call || jobs > 0 || accepted.length > 0
        ? "The run's file names nothing it created: there is nothing of it to delete from the file."
        : 'The run created nothing: there is nothing of it to delete.';
  return [
    head,
    ...(call ? [inFlightCallLine(call, target, listingWords)] : []),
    ...accepted.map(
      (one) =>
        `  ${'job' in one ? `Bulk API job ${one.job} (${one.objectApiName})` : `a call of ${one.objectApiName}`}` +
        acceptedSaid(one, target),
    ),
  ];
}

/** When a job or call the person settled went, and when it was settled: what it may have left. */
function acceptedSaid(one: { at: string; settledAt?: string }, target: string): string {
  return (
    `, sent ${minuteOf(one.at)}, was settled as you accepted` +
    `${one.settledAt !== undefined ? ` on ${minuteOf(one.settledAt)}` : ''}: ` +
    `what it may have written is in ${target}, in no file`
  );
}

/**
 * What a panel's removal says, after its refusal of a run it finds nothing
 * of to remove, of the calls the person settled at a word
 * (`SyncRunKept.callsAccepted`), as {@link nothingToRemoveLines} says them:
 * settled so, the panel said "This run created nothing to remove." of a run
 * a call of which may have written in the org. Empty when it names none.
 */
export function callsAcceptedSaid(run: Pick<SyncRunKept, 'callsAccepted'>): string {
  return (run.callsAccepted ?? [])
    .map((one) => ` A call of ${one.objectApiName}${acceptedSaid(one, 'the org')}.`)
    .join('');
}

/** The org's clock, as a sweep read it, and its dates of the run's records: see {@link orgClock}. */
export interface OrgClock {
  /** `serverTime`, each answer of which says how far the org's clock stands from this machine's. */
  of(serverTime: () => Promise<string>): () => Promise<string>;
  /** How far the org's clock stood ahead of this machine's when last read; undefined until then. */
  ahead(): number | undefined;
  /** How the run's records are dated, read once when asked ({@link OrgClock.recordsDated}). */
  datesRecordsBy(read: () => Promise<ForgeWrittenBetween | null | undefined>): void;
  /**
   * The first and last `CreatedDate` of the run's records; `null` once read,
   * none of them left in the org or its recycle bin; undefined unread, or
   * never told how.
   */
  recordsDated(): Promise<ForgeWrittenBetween | null | undefined>;
  /** The org the sweep reads, whose user {@link OrgClock.unseen} is told of. */
  readsOrg(org: ReadAsConnection): void;
  /**
   * Why what was read of the org may leave a record out ({@link unseenIn}),
   * read once when asked; undefined for a user who sees every record.
   */
  unseen(): Promise<string | undefined>;
}

/**
 * The org's clock as a sweep's window is moved onto it (`writtenSince`): the
 * same read, kept, halfway through the call as the sweep reckons it, so the
 * call's date can be set in the window the sweep looked in.
 *
 * @param now - This machine's clock, in epoch milliseconds.
 */
export function orgClock(now: () => number = () => Date.now()): OrgClock {
  let ahead: number | undefined;
  let dating: (() => Promise<ForgeWrittenBetween | null | undefined>) | undefined;
  let dated: Promise<ForgeWrittenBetween | null | undefined> | undefined;
  let read: ReadAsConnection | undefined;
  let unseen: Promise<string | undefined> | undefined;
  return {
    of: (serverTime) => async () => {
      const before = now();
      const said = await serverTime();
      const orgNow = Date.parse(said);
      if (Number.isFinite(orgNow)) ahead = orgNow - (before + now()) / 2;
      return said;
    },
    ahead: () => ahead,
    datesRecordsBy: (read) => {
      dating = read;
    },
    recordsDated: () => {
      dated ??= dating ? dating().catch(() => undefined) : Promise.resolve(undefined);
      return dated;
    },
    readsOrg: (org) => {
      read = org;
    },
    unseen: () =>
      (unseen ??= read
        ? unseenIn(read, 'the org')
        : Promise.resolve('the user the org is read as is not known')),
  };
}

/**
 * The writes a sweep of a run is dated by beside its records: its first write
 * to the last it made itself, the call it stopped during among them, whose
 * line stays in its file once the call is settled. Never the answer a removal
 * read back since (`SyncRunKept.lastOwnWriteAt`): dated when the org ended a
 * job, or when it was read, it carried the window to the hour of the removal.
 * Undefined for a run whose file dates no write.
 */
export function runWrites(
  run: Pick<SyncRunKept, 'firstWrittenAt' | 'lastWriteAt' | 'lastOwnWriteAt' | 'clock'>,
  serverTime: () => Promise<string>,
): RunWrites | undefined {
  if (run.firstWrittenAt === undefined) return undefined;
  const lastAt = run.lastOwnWriteAt ?? run.lastWriteAt;
  return {
    at: run.firstWrittenAt,
    ...(lastAt !== undefined ? { lastAt } : {}),
    serverTime,
    ...(run.clock ? { clock: run.clock } : {}),
  };
}

/**
 * {@link runWrites} of a run that stopped part way: its records alone ended
 * the window a minute after the last one the file names, and the call it
 * stopped during came after it, settled or not. So of a run that ended with a
 * call that broke once out (`SyncRunKept.brokenCalls`), which may have written
 * after its last record, up to when it broke. Undefined for any other run
 * that ended, which its records date.
 */
export function callWrites(
  run: Pick<
    SyncRunKept,
    'end' | 'firstWrittenAt' | 'lastWriteAt' | 'lastOwnWriteAt' | 'brokenCalls' | 'clock'
  >,
  serverTime: () => Promise<string>,
): RunWrites | undefined {
  return run.end !== undefined && (run.brokenCalls ?? []).length === 0
    ? undefined
    : runWrites(run, serverTime);
}

/** The most statements a run's records are dated by, per object: its first ids and its last. */
const RECORDS_DATING_STATEMENTS = 2;

/**
 * What a sweep of a run is told, built by `build` given the org's clock as
 * {@link orgClock} keeps it; of a run that stopped during a REST call, with
 * the call's object among those it looks at (`SweepInput.calledObjects`),
 * the rows it carried, which the run may have written there itself
 * (`SweepInput.unansweredRows`), the prints of those rows when the run kept them,
 * which tell the call's records (`callRowsRecognized.ts`), and the run's records
 * dated for the call to be settled by ({@link callAfterSweep}). The object of a Bulk API job no line of the
 * run's file answers is looked at too, in the run's own window: what a
 * listing shows of it is for the person to judge before settling a job the
 * org can no longer be asked about (`acceptUnreadJobs`), which no sweep does.
 */
export async function sweepInputOfRun(
  run: SyncRunKept,
  clock: OrgClock,
  removal: Pick<RemovalOrg, 'queryDeleted' | 'serverTime' | 'query'>,
  build: (serverTime: () => Promise<string>) => Promise<SweepInput>,
  signal?: AbortSignal,
): Promise<SweepInput> {
  const input = await build(clock.of(() => removal.serverTime()));
  const calls = restCallsOpen(run);
  const unanswered = unansweredRowsOf(run);
  const objects = [...new Set(unanswered.map((one) => one.objectApiName))];
  if (objects.length === 0) return input;
  if (calls.length > 0) {
    clock.readsOrg(removal);
    // Read, and none of them left: `null`, nothing of the org's to date the
    // window by. The sweep's own read went through them all: finding none,
    // nothing is read again. Finding some, the read looks at the first ids
    // of each object and its last, then at those between when it finds
    // nothing there: a removal that kept records changed since, then a
    // purged recycle bin, leave some only in the middle, and read as gone
    // the call's window was said unchecked while the records still dated it.
    // Only a read that went to its end tells that none is left: one a stop
    // cut short (`CreatedRead.complete`) leaves them unread, `undefined`.
    const found = input.writtenBetween !== undefined;
    const whole = input.createdReadWhole === true;
    clock.datesRecordsBy(async () => {
      if (!found) return whole ? null : undefined;
      // Stopped by the stop the input was built under when none is given.
      const read = (part: 'ends' | 'middle') =>
        createdRead(removal, run.created, signal ?? input.signal, RECORDS_DATING_STATEMENTS, part);
      const ends = await read('ends');
      if (ends.written || !ends.complete) return ends.written;
      const middle = await read('middle');
      return middle.written ?? (middle.complete ? null : undefined);
    });
  }
  return {
    ...input,
    calledObjects: objects,
    unansweredRows: unanswered,
    ...(calls.length > 0
      ? {
          calls: calls.map(({ objectApiName, at }) => {
            const ahead = aheadAt(run.clock, at);
            const sends = sendsOfCall(run, { objectApiName, at });
            const prints = printsOfCall(run[CALL_PRINTS], { objectApiName, at });
            return {
              objectApiName,
              at,
              ...(sends !== undefined ? { sends } : {}),
              ...(ahead !== undefined ? { ahead } : {}),
              ...(prints ? { prints } : {}),
            };
          }),
        }
      : {}),
  };
}

/** Whether `names` holds `name`, spelled either way. */
function holds(names: readonly string[] | undefined, name: string): boolean {
  return (names ?? []).some((known) => known.toLowerCase() === name.toLowerCase());
}

/** Why a call stays named: for a page to word in its language, and as the run's log says it. */
export interface CallStays {
  why: CallStaysWhy;
  words: string;
}

/**
 * What each of the sweep's own reasons says of the object it names: `never`,
 * one no sweep of the run looks at, whatever it reads again; `failed`, one
 * the next read may tell of; `read`, one whose records were read. What the
 * org answered has no code, and is a read that failed.
 */
const UNREAD_AS: Readonly<Record<ForgeSweepUnreadCode, 'never' | 'failed' | 'read'>> = {
  noSuchObject: 'never',
  notQueryable: 'never',
  notDeletable: 'never',
  undated: 'never',
  flagUnread: 'failed',
  tieUnread: 'read',
  overBound: 'read',
  notAnswered: 'failed',
  childrenUnread: 'read',
  automatedUserUnread: 'read',
};

/** The entry of `object` among those a sweep could not look at, when it stands for `as`. */
function unreadAs(
  unread: readonly ForgeSweepUnread[],
  object: string,
  as: 'never' | 'failed',
): ForgeSweepUnread | undefined {
  return unread.find(
    ({ objectApiName, code }) =>
      holds([objectApiName], object) && (code === undefined ? 'failed' : UNREAD_AS[code]) === as,
  );
}

/**
 * The read of `object` that failed, among what a sweep could not read:
 * nothing of its records can be told by it, and another read may tell. A
 * lookup of the object that could not be read is none: its records were.
 */
export function failedReadOf(
  unread: readonly ForgeSweepUnread[],
  object: string,
): ForgeSweepUnread | undefined {
  return unreadAs(unread, object, 'failed');
}

/**
 * How a read that failed is made again, by whichever command or page asked
 * for it: never the word that settles the call, which may leave records of
 * the run in the org for the next one to write a second time.
 */
export function readAgainWords(object: string): string {
  return (
    'run the same command again; should the org refuse it each time, run it as a user who may ' +
    `read ${object}`
  );
}

/** Why a call whose object could not be read stays named, and what to do. */
function objectUnread(object: string, { reason }: ForgeSweepUnread): CallStays {
  return {
    why: { code: 'unread', said: reason },
    words:
      `the sweep could not read ${object} (${reason}), and what the call left there is not ` +
      `known: ${readAgainWords(object)}`,
  };
}

/**
 * Why what a sweep found of `object` cannot be judged, or undefined when it
 * can: a lookup of the run's records that may name some of them could not be
 * read. Said tied to nothing for it, a record of the run passed for hand work.
 */
function tiesUnread(
  unread: readonly ForgeSweepUnread[],
  object: string,
  left: CallStaysLeft,
): CallStays | undefined {
  const count = left.untied + left.handWork;
  const entry = unread.find((one) => one.code === 'tieUnread' && holds(one.mayTie, object));
  if (entry === undefined || count === 0) return undefined;
  const tie = entry.objectApiName + (entry.field !== undefined ? `.${entry.field}` : '');
  const said = entry.said ?? entry.reason;
  return {
    why: { code: 'unread', said, tie },
    words:
      `${count} ${object} record(s) the run's user created in its window are still in the org, ` +
      `and ${tie}, which may name some as the run's, could not be read (${said}): ` +
      readAgainWords(entry.objectApiName),
  };
}

/**
 * Why a sweep's listing did not look through the call's window, on the call's
 * object, or undefined when it did: from before the call went to a minute
 * after, the trail a sweep gives a run's last write, on the org's clock.
 *
 * @param ahead - How far the org's clock stood ahead of this machine's as
 *   the call went, by the run's file; when the sweep read it, of a file that
 *   does not say ({@link OrgClock.ahead}).
 */
export function callUncovered(
  listing: ForgeSweepListing | undefined,
  call: InFlightCall,
  ahead: number | undefined,
): CallStays | undefined {
  if (!listing) return { why: { code: 'notRead' }, words: 'the sweep read nothing' };
  if (listing.refusal !== undefined || listing.window === undefined) {
    return { why: { code: 'refused' }, words: 'the sweep was refused' };
  }
  const object = call.objectApiName;
  const failed = failedReadOf(listing.unread, object);
  if (failed) return objectUnread(object, failed);
  if (
    !holds(listing.looked, object) ||
    unreadAs(listing.unread, object, 'never') ||
    holds(listing.notLooked, object)
  ) {
    return {
      why: { code: 'notLooked' },
      words: `the sweep did not look at ${object}`,
    };
  }
  if (ahead === undefined || listing.readAt === undefined) {
    return {
      why: { code: 'clockUnread' },
      words: "the org's clock could not be read, and the call's date is this machine's",
    };
  }
  const went = Date.parse(call.at) + ahead;
  const from = Date.parse(listing.window.from);
  const to = Date.parse(listing.window.to);
  // The window is said to the second: a second's leeway either side.
  if (!(from <= went + 1_000 && to + 1_000 >= went + SWEEP_TRAIL_MS)) {
    return {
      why: { code: 'windowShort' },
      words: "the sweep's window does not reach a minute past the call",
    };
  }
  return undefined;
}

/**
 * Whether no sweep of the run will ever look through the call's window: it
 * leaves the object out, or its window ends before the call, as the clocks
 * stood when both went. Asked again, each says the same: the word alone
 * settles the call.
 */
function neverCovered({ why }: CallStays): boolean {
  return why.code === 'notLooked' || why.code === 'windowShort';
}

/**
 * How long the org could still be running the call as the listing began to
 * read, in milliseconds; 0 once it could not.
 *
 * @param ahead - As {@link callUncovered} takes it.
 */
export function callRunningFor(
  listing: Pick<ForgeSweepListing, 'readAt'>,
  call: Pick<InFlightCall, 'at'>,
  ahead: number,
): number {
  return callLeftMs(Date.parse(call.at) + ahead, Date.parse(listing.readAt ?? ''));
}

/** The dates the org gave the records of a run a removal took back since, kept as it took them. */
export interface DatedSince {
  datedBy?: ForgeWrittenBetween;
}

/**
 * Why the org's clock cannot set the call in the window, or undefined when it
 * can: of a run that created records, how far the clock stood as the run
 * wrote, read from their `CreatedDate` against the dates its file gave its
 * writes — never before its first call went, never after it noted the last —
 * must hold how far it is said to stand (`ahead`). Read now, for a file that
 * keeps no reading of its own, a machine woken from sleep, or a removal run
 * from another machine, sets the call somewhere else in the window than where
 * the org dated what it wrote. A run that created nothing has no record to
 * check it by: the reading its file keeps sets its call, and one kept before
 * files did is set by the clock now. So does a run whose records went since,
 * by the dates the org had given them, when they were kept ({@link DatedSince}).
 */
async function clockApart(
  run: Pick<SyncRunKept, 'created' | 'firstWrittenAt' | 'lastWrittenAt'> & DatedSince,
  clock: Pick<OrgClock, 'recordsDated'>,
  ahead: number,
): Promise<CallStays | undefined> {
  const names = run.created.some((object) => object.ids.length > 0);
  if (!names && !run.datedBy) return undefined;
  const dated = names ? await clock.recordsDated() : run.datedBy;
  const off = dated
    ? clockOff(ahead, dated, { first: run.firstWrittenAt, last: run.lastWrittenAt })
    : undefined;
  if (off === undefined) {
    return {
      why: { code: 'undated' },
      words: "the run's records could not be dated, to check the org's clock against the run's",
    };
  }
  if (off === 0) return undefined;
  const seconds = Math.round(off / 1000);
  return {
    why: { code: 'clockApart', seconds },
    words:
      `the org's clock stands ${seconds}s from where it stood as the run wrote, by how it dated the ` +
      "run's records: the call cannot be placed in the window",
  };
}

/** What of `object` `counts` names. */
function countOf(
  counts: ReadonlyArray<{ objectApiName: string; count: number }> | undefined,
  object: string,
): number {
  return (counts ?? [])
    .filter((count) => holds([count.objectApiName], object))
    .reduce((sum, count) => sum + count.count, 0);
}

/**
 * What of the call's object stays in its window: what a listing found, none
 * of which it deletes; or, after a sweep, what it found and did not take, the
 * classes it was not asked for, and what it took and could not delete.
 */
function callLeft(
  object: string,
  listing: ForgeSweepListing,
  sweep: ForgeSweepResult | undefined,
): CallStaysLeft {
  const mostOfCall = (sweep ?? listing).handWork.find((entry) =>
    holds([entry.objectApiName], object),
  )?.ofCalls;
  const ofCall = mostOfCall ? { ofCall: mostOfCall } : {};
  // A record told for every row the call sent: what else is there is
  // someone's, and says nothing of the call.
  const handWork = mostOfCall === 0 ? 0 : countOf((sweep ?? listing).handWork, object);
  if (sweep) {
    const left = (kind: 'late' | 'untied'): number =>
      countOf(
        (sweep.left ?? [])
          .filter((entry) => entry.class === kind)
          .flatMap((entry) => entry.objects),
        object,
      );
    const kept = sweep.objects
      .filter((result) => holds([result.objectApiName], object))
      .reduce(
        (sum, result) => sum + Math.max(0, result.found - result.deleted - result.alreadyGone),
        0,
      );
    return { tied: 0, late: left('late'), untied: left('untied'), handWork, ...ofCall, kept };
  }
  const found = listing.found.find((entry) => holds([entry.objectApiName], object));
  const classes = found?.classes;
  return {
    tied: classes ? classes.made + classes.madeOver : 0,
    late: classes?.late ?? 0,
    untied: classes?.untied ?? 0,
    handWork,
    ...ofCall,
    kept: found && !classes ? found.count : 0,
  };
}

/**
 * What a call whose window holds what no sweep can judge is settled by: the
 * person looks, and gives the word. What is there may be someone's work:
 * nothing here says to delete it. Told to delete it by hand, with no other
 * way out, the person was left between the work of a colleague and a call
 * that every removal named again.
 */
function lookThenAccept(accepting: string): string {
  return (
    'look at them in the org, and delete there only what you know the call wrote; once you ' +
    `have, ${accepting}: what stays there is in no file, and no removal names the call again`
  );
}

/**
 * Whether what stays of the call's object is for a person to judge: none of
 * it tied to the run, which its sweep deletes and the next run would write
 * again beside, nor kept by a sweep, which says why.
 */
function leftToJudge(left: CallStaysLeft): boolean {
  return left.tied + left.kept === 0;
}

/**
 * The words for what stays of the call's object, or undefined when nothing
 * does. What the call or a person made is said with the span it was created
 * in, as the listing says it, and with how many of it the call can have made
 * when there are more: a person has to find those records in the org, among
 * what people made there, and "in its window" gave no date to look by. Whose
 * they are nothing says: the call's own were named "hand work" here, and left
 * in the org as someone's.
 *
 * @param accepting - The word that settles the call, and what it does.
 */
function callLeftWords(
  call: Pick<InFlightCall, 'objectApiName' | 'rows' | 'gone'>,
  left: CallStaysLeft,
  window: ForgeSweepWindow,
  accepting: string,
  sweepOptionWords: OptionWords = asItIs,
  noDelete = false,
): (CallStays & { unchecked?: CallUnchecked }) | undefined {
  const object = call.objectApiName;
  const judged = leftToJudge(left);
  const mostOfCall = left.ofCall ?? mostMade(call);
  const total = left.tied + left.late + left.untied + left.handWork + left.kept;
  if (total === 0) return undefined;
  const deletedBy = (option: string): string =>
    noDelete ? 'which no command deletes there' : `which ${sweepOptionWords(option)} deletes`;
  const parts = [
    left.tied > 0 ? `${left.tied} tied to the run, ${deletedBy('--sweep')}` : '',
    left.late > 0 ? `${left.late} made late, ${deletedBy('--sweep-late')}` : '',
    left.untied > 0
      ? `${left.untied} tied to nothing, ${deletedBy('--sweep-untied')}` +
        (noDelete ? '' : ' unless hand work is seen')
      : '',
    left.handWork > 0
      ? `${left.handWork} the call or a person made, which no sweep deletes` +
        `, created from ${window.from} to ${window.to}` +
        (left.handWork > mostOfCall ? `, at most ${mostOfCall} of them the call's` : '')
      : '',
    left.kept > 0 ? `${left.kept} the sweep kept or the org refused` : '',
  ].filter(Boolean);
  return {
    why: { code: 'left', left, window },
    words:
      `${total} ${object} record(s) the run's user created in its window are still in the org — ` +
      `${parts.join('; ')}; ${sweepOptionWords('--sweep-list')} lists them` +
      (judged ? `: ${lookThenAccept(accepting)}` : '') +
      (!judged && noDelete
        ? ', and settles the call once those tied to the run are deleted in the org itself'
        : ''),
    ...(judged ? { unchecked: 'handWork' as const } : {}),
  };
}

/**
 * When the records of the call's object the listing names were created at the
 * latest: the end of the run's window, or of the call when it came later.
 */
function lastDateOf(windowEnd: string, call: Pick<InFlightCall, 'at'>, ahead: number): string {
  const end = Date.parse(call.at) + ahead + LONGEST_CALL_MS;
  return end > Date.parse(windowEnd)
    ? new Date(Math.floor(end / 1000) * 1000).toISOString().replace('.000Z', 'Z')
    : windowEnd;
}

/** What settling the call did, and the line that says it. */
export interface CallSettled {
  settled: boolean;
  line: string;
  /** Why it stays named, for a page to word in its language. Absent once settled. */
  why?: CallStaysWhy;
  /** Set when no sweep can settle it, and why ({@link InFlightCall.unchecked}). */
  unchecked?: CallUnchecked;
  /** Set while the org may still be running it ({@link InFlightCall.retryAt}). */
  retryAt?: string;
}

/**
 * Settle the call once a sweep, or its listing, looked through its window on
 * its object and nothing of that object is left there: the mark written to
 * the run's file, and a line that says it. Otherwise the line says why the
 * call stays named — what is left of it, and what takes it — and nothing is
 * written.
 *
 * @param sweep - What the sweep did, for one that ran: what it left, rather
 *   than what its listing found.
 */
export async function settleCoveredCall(input: {
  store: Pick<SyncRunCreations, 'settleInFlight'>;
  run: Pick<
    SyncRunKept,
    'runId' | 'created' | 'firstWrittenAt' | 'lastWrittenAt' | 'runUserId' | 'jobs' | 'clock'
  > &
    DatedSince;
  call: InFlightCall;
  listing: ForgeSweepListing | undefined;
  sweep?: ForgeSweepResult;
  clock: Pick<OrgClock, 'ahead' | 'recordsDated' | 'unseen'>;
  /** How an option of a sweep is named in the line: as it is unless given. */
  optionWords?: OptionWords;
  /**
   * The word that settles a call no sweep can check, and what it does, as
   * the line says it: the removal of the run's file unless given. A Frozen
   * removal given it settles the call and stops there, taking nothing back.
   */
  acceptWords?: (call: InFlightCall) => string;
  /**
   * What settles a call whose reading fails each time it is asked again, as
   * the line says it: the run's records deleted, their recycle bin emptied,
   * and the word the list then gives, unless given.
   */
  sameAgain?: (call: InFlightCall) => string;
  /** Set where the org takes no delete: what the word does there says so. */
  noDelete?: boolean;
  /**
   * Set for a sweep that is previewed (`SweepParts.foreseen`): what settling
   * the call would do is said, and the store is given nothing.
   */
  foreseen?: true;
  by: CallSettledBy;
  now?: () => Date;
}): Promise<CallSettled> {
  const { call, by, listing, sweep } = input;
  const accepting =
    input.acceptWords?.(call) ??
    `${ACCEPT_UNREAD_CALL} ${callWord(call)} of the removal of the run's file settles it at ` +
      `your word, ${input.noDelete ? acceptedAlone(input.run.jobs) : ACCEPT_UNREAD_CALL_DOES}`;
  const named = call.broke
    ? `  the call of ${call.rows} ${call.objectApiName} row(s) that broke once it was out`
    : `  the call of ${call.rows} ${call.objectApiName} row(s) the run stopped during`;
  const stays = ({
    why,
    words,
    unchecked,
  }: CallStays & { unchecked?: CallUnchecked }): CallSettled => ({
    settled: false,
    line: `${named} stays named: ${words}`,
    why,
    ...(unchecked ? { unchecked } : {}),
  });
  // Neither an object no sweep looks at nor a clock set since can be looked
  // at again: sent back to the listing by the word, and to nothing by the
  // listing, the call stayed named for good. A read that failed can.
  const unplaced = (why: CallStays): CallStays & { unchecked: CallUnchecked } => ({
    why: why.why,
    words:
      `${why.words}: look in the org for what the call wrote, ${mostMade(call)} ` +
      `${call.objectApiName} record(s) at most, created ` +
      (call.firstAt === undefined
        ? 'in the'
        : `between ${minuteOf(call.firstAt)}, when it first went, and`) +
      ` ten minutes after ${minuteOf(call.at)}; once you have, ${accepting}`,
    unchecked: 'unplaced',
  });
  // A reading that failed may pass the next time; one that never does leaves
  // the word, given once nothing of the run is left to date the call by.
  const listAgain = (input.optionWords ?? asItIs)('--sweep-list');
  const again = ({ why, words }: CallStays): CallStays => ({
    why,
    words:
      `${words}: ${listAgain} looks again, and says what settles the call; if it ends the same ` +
      'way, ' +
      (input.sameAgain?.(call) ??
        `delete the run's records ${input.noDelete ? 'in the org itself' : 'without a sweep'}, ` +
          `empty them from the org's recycle bin, and ${listAgain} then gives the word that ` +
          'settles it'),
  });
  // As the call went, by the run's file: the clock now may have been set since.
  const ahead = aheadAt(input.run.clock, call.at) ?? input.clock.ahead();
  // First of all: neither what the listing found, nor the person's word it
  // sends to, says anything of rows the org has yet to write.
  if (listing?.readAt !== undefined && ahead !== undefined) {
    const leftMs = callRunningFor(listing, call, ahead);
    if (leftMs > 0) {
      // What was left as the list began to read, from then on by this machine's
      // clock: counted from now, the time given came later by as long as the
      // list took to read, and later again at each list.
      const readAt = Date.parse(listing.readAt) - (input.clock.ahead() ?? ahead);
      const retryAt = endsAt(leftMs, readAt);
      const now = (input.now?.() ?? new Date()).getTime();
      return {
        ...stays({
          why: { code: 'stillRunning', retryAt },
          words: mayStillRunWords(retryAt, Math.max(0, readAt + leftMs - now)),
        }),
        retryAt,
      };
    }
  }
  // Nothing of the run left in the org or its recycle bin: the window has
  // nothing of the org's to be dated by, and this machine's clock alone set
  // it wrong by as much as the clock moved since — a listing that found
  // nothing there settled a call whose records were in the org. Settled at
  // the person's word alone, nothing deleted.
  if (
    input.run.created.some((object) => object.ids.length > 0) &&
    (await input.clock.recordsDated()) === null
  ) {
    return {
      ...stays({
        why: { code: 'runGone' },
        words:
          "nothing the run created is left in the org or its recycle bin to date the call's " +
          `window, which cannot be checked: ${accepting}`,
      }),
      unchecked: 'runGone',
    };
  }
  // A run that created nothing, whose user is kept nowhere and told by
  // nothing it wrote over: the sweep, which looks for what that user
  // created, is refused for it (`USER_UNTOLD_REFUSAL`, said of no other
  // run), and nothing else settles the call. Named as stays the sweep was
  // refused, it had no way out. Only that refusal: one for anything else —
  // the org's clock unread — is no word to settle at.
  if (listing?.refusal === USER_UNTOLD_REFUSAL) {
    return {
      ...stays({
        why: { code: 'userUnknown' },
        words:
          `the sweep was refused (${listing.refusal}), and the run created nothing to tell the ` +
          `user it wrote as: ${accepting}`,
      }),
      unchecked: 'userUnknown',
    };
  }
  const uncovered = callUncovered(listing, call, ahead);
  if (uncovered !== undefined) {
    if (neverCovered(uncovered)) return stays(unplaced(uncovered));
    // An object that could not be read says itself how it is read again.
    return stays(uncovered.why.code === 'unread' ? uncovered : again(uncovered));
  }
  if (!listing?.window || ahead === undefined) {
    return stays(again({ why: { code: 'notRead' }, words: 'the sweep read nothing' }));
  }
  // A sweep that did not run through — refused, stopped, or a part that threw
  // after its listing was read, which ends it in failure with none of its
  // objects, counted from which nothing was left, and always says why — is no
  // sweep that left nothing. Settled so, the call went with what it wrote
  // still in the org. A sweep that ran to its end and kept something ends in
  // failure too, its objects whole: what it counts stands.
  if (
    sweep &&
    (sweep.refusal !== undefined || sweep.status === 'refused' || sweep.status === 'cancelled')
  ) {
    return stays(again({ why: { code: 'notThrough' }, words: 'the sweep did not go through' }));
  }
  // An object past the bound a sweep takes of one object, or one the sweep
  // could not read, is no object read whole: once a sweep had run, nothing of
  // it counted as left. Nor is one the run's own records may name by a lookup
  // that could not be read judged tied to nothing.
  const object = call.objectApiName;
  const pastBound = listing.found.find(
    (found) => holds([found.objectApiName], object) && found.overBound,
  );
  if (pastBound) {
    return stays({
      why: { code: 'overBound', count: pastBound.count },
      words:
        `${pastBound.count} ${object} record(s) or more the run's user created in its window, past ` +
        `what a sweep deletes of one object: it deletes none of them; ${lookThenAccept(accepting)}`,
      unchecked: 'handWork',
    });
  }
  const unread = [...listing.unread, ...(sweep?.unread ?? [])];
  const failed = failedReadOf(unread, object);
  if (failed) return stays(objectUnread(object, failed));
  const found = callLeft(object, listing, sweep);
  // With some of it tied to the run, or kept, the word is refused whatever
  // the rest is, and that is what is said.
  const untold = leftToJudge(found) ? tiesUnread(unread, object, found) : undefined;
  if (untold) return stays(untold);
  const left = callLeftWords(
    call,
    found,
    listing.window && {
      from: listing.window.from,
      to: lastDateOf(listing.window.to, call, ahead),
    },
    accepting,
    input.optionWords,
    input.noDelete,
  );
  if (left !== undefined) return stays(left);
  const apart = await clockApart(input.run, input.clock, ahead);
  if (apart !== undefined) {
    return stays(apart.why.code === 'clockApart' ? unplaced(apart) : again(apart));
  }
  // Asked last, of a call nothing else keeps named: one read of the org.
  const unseen = await input.clock.unseen();
  if (unseen !== undefined) {
    return stays({
      why: { code: 'unseen' },
      words:
        `nothing of it was found, but ${unseen}, and a record it cannot see may still be there: ` +
        "the run's removal, its sweep or its listing, settles the call as a user who has View " +
        'All Data',
    });
  }
  if (input.foreseen) {
    return {
      settled: true,
      line:
        `${named} would be settled: the sweep looks at ${call.objectApiName} through the call's ` +
        'window, and would leave nothing of it there',
    };
  }
  const settledAt = (input.now?.() ?? new Date()).toISOString();
  const kept = await input.store
    .settleInFlight(input.run.runId, call, by, settledAt)
    .catch(() => false);
  const looked =
    `this ${by === 'sweep' ? 'sweep' : 'listing'} looked at ${call.objectApiName} through the ` +
    `call's window, and ${by === 'sweep' ? 'left' : 'found'} nothing of it there`;
  return kept
    ? {
        settled: true,
        line: `${named} is settled: ${looked}; the run's file names the call no more`,
      }
    : {
        settled: false,
        line:
          `${named}: ${looked}, but the run's file could not take the mark: free disk space, or ` +
          `restore the right to write to that file, and ${listAgain} settles the call`,
        why: { code: 'fileRefused' },
      };
}

/**
 * The call a removal names once its sweep, or its listing, has read:
 * settled, and said so, when the sweep looked through its window and nothing
 * of it is left there ({@link settleCoveredCall}); said as named still
 * otherwise, with what is left. Every other call of the run whose rows the
 * org may hold ({@link restCallsOpen}) is settled, or said, alike: settled
 * one a removal, a run with two broken calls ended its first removal on 0
 * with the second named nowhere in what it said.
 *
 * @param store - The store of the run's file; absent for a run taken back
 *   from its summary, which names no call.
 * @returns The first call left named, or the call, with `settled` and `by`,
 *   once all are settled; undefined of a run that stopped during none.
 */
export async function callAfterSweep(input: {
  store: Pick<SyncRunCreations, 'settleInFlight'> | undefined;
  run: Pick<
    SyncRunKept,
    | 'runId'
    | 'created'
    | 'firstWrittenAt'
    | 'lastWrittenAt'
    | 'end'
    | 'inFlight'
    | 'brokenCalls'
    | 'runUserId'
    | 'jobs'
    | 'clock'
  >;
  call: InFlightCall | undefined;
  listing: ForgeSweepListing | undefined;
  sweep?: ForgeSweepResult;
  clock: Pick<OrgClock, 'ahead' | 'recordsDated' | 'unseen'>;
  /** How an option of a sweep is named in the line: as it is unless given. */
  optionWords?: OptionWords;
  /** Set where the org takes no delete: see {@link settleCoveredCall}. */
  noDelete?: boolean;
  /** Set for a sweep that is previewed: see {@link settleCoveredCall}. */
  foreseen?: true;
  by: CallSettledBy;
  /** Told each line, and why the call it is about stays named, when it does. */
  say: (line: string, why?: CallStaysWhy) => void;
  now?: () => Date;
}): Promise<InFlightCall | undefined> {
  const { store, call, say, ...rest } = input;
  if (!store || !call || call.settled) return call;
  const same = (one: InFlightCall): boolean =>
    one.objectApiName === call.objectApiName && Date.parse(one.at) === Date.parse(call.at);
  let named: InFlightCall | undefined;
  for (const one of [call, ...restCallsOpen(input.run).filter((other) => !same(other))]) {
    const settled = await settleCoveredCall({ ...rest, store, call: one });
    say(settled.line, settled.why);
    if (!settled.settled) {
      const { unchecked, retryAt } = settled;
      named ??= {
        ...one,
        ...(unchecked ? { unchecked } : {}),
        ...(retryAt !== undefined ? { retryAt } : {}),
      };
    }
  }
  return named ?? { ...call, settled: true, by: input.by };
}
