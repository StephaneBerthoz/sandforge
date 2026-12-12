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
 * the org's clock stood when the sweep read it ({@link orgClock}), checked
 * against how the org dated the run's own records, and a call that cannot be
 * placed so settles nothing.
 */

import type { ForgeSweepListing, ForgeSweepResult, ForgeWrittenBetween } from '@sandforge/shared';
import type { RemovalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { SWEEP_TRAIL_MS, type SweepInput } from '../src/modules/forge/ForgeRunSweep.js';
import { seedWrittenBetween, type RunWrites } from '../src/modules/seed/seedRunSweep.js';
import { bulkJobSeconds } from '../src/core/engine/bulkJobCost.js';
import type { JobAnswered } from '../src/modules/sync/inFlightJob.js';
import type {
  CallSettledBy,
  SyncRunCreations,
  SyncRunKept,
} from '../src/modules/sync/SyncRunCreations.js';
import { sweepOptionWords } from './removal/sweepCli.js';

/** The call, as a removal's line and its `--json` name it: its object, its rows, when it went. */
export interface InFlightCall {
  objectApiName: string;
  rows: number;
  /** When it went, on this machine's clock. */
  at: string;
  /** Set by the command that settled it, its `--json` saying so; no later one names it. */
  settled?: true;
  /** What settled it: the sweep, or its listing. */
  by?: CallSettledBy;
}

/**
 * The REST call a run stopped during, or undefined: the call under way of a
 * run with no end that no Bulk API job id names, a job being read back by its
 * id (`answerJobsInFlight`).
 */
export function restCallUnderWay(
  run: Pick<SyncRunKept, 'end' | 'inFlight'>,
): InFlightCall | undefined {
  const call = run.inFlight;
  if (run.end !== undefined || call === undefined || call.job !== undefined) return undefined;
  return { objectApiName: call.objectApiName, rows: call.rows, at: call.at };
}

/**
 * The line a removal says of the call.
 *
 * @param listingWords - What shows the run's window, as the command names it
 *   (`sweepOptionWords('--sweep-list')`).
 */
export function inFlightCallLine(call: InFlightCall, target: string, listingWords: string): string {
  return (
    `  the run stopped during a call of ${call.rows} ${call.objectApiName} ` +
    `row(s): those ${target} took are not in its file, and stay; ` +
    `${listingWords} shows what the run's user created in the run's window`
  );
}

/**
 * The call under `inFlightCall`, for a removal's `--json`: with `settled` and
 * `by` from the command that settled it, and nothing from a later one.
 */
export function inFlightCallJson(call: InFlightCall | undefined): { inFlightCall?: InFlightCall } {
  if (!call) return {};
  const { objectApiName, rows, at } = call;
  return {
    inFlightCall: {
      objectApiName,
      rows,
      at,
      ...(call.settled ? { settled: true as const, ...(call.by ? { by: call.by } : {}) } : {}),
    },
  };
}

/**
 * What a removal says of a run whose file leaves it nothing to remove: removed
 * already, or created nothing — unless it stopped during a call, or its file
 * names a Bulk API job no line of it answers, either of which may have
 * created records its file never named.
 *
 * @param jobs - The jobs the run's file names that no line of it answers,
 *   which this removal did not read back: a preview reads none.
 */
export function nothingToRemoveLines(
  removedAt: string | undefined,
  call: InFlightCall | undefined,
  target: string,
  listingWords: string,
  jobs = 0,
): string[] {
  const head =
    removedAt !== undefined
      ? `what the run created was removed already, on ${removedAt}`
      : call || jobs > 0
        ? "The run's file names nothing it created: there is nothing of it to remove from the file."
        : 'The run created nothing: there is nothing of it to remove.';
  return call ? [head, inFlightCallLine(call, target, listingWords)] : [head];
}

/** The org's clock, as a sweep read it, and its dates of the run's records: see {@link orgClock}. */
export interface OrgClock {
  /** `serverTime`, each answer of which says how far the org's clock stands from this machine's. */
  of(serverTime: () => Promise<string>): () => Promise<string>;
  /** How far the org's clock stood ahead of this machine's when last read; undefined until then. */
  ahead(): number | undefined;
  /** How the run's records are dated, read once when asked ({@link OrgClock.recordsDated}). */
  datesRecordsBy(read: () => Promise<ForgeWrittenBetween | undefined>): void;
  /** The first and last `CreatedDate` of the run's records; undefined unread, or never told how. */
  recordsDated(): Promise<ForgeWrittenBetween | undefined>;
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
  let dating: (() => Promise<ForgeWrittenBetween | undefined>) | undefined;
  let dated: Promise<ForgeWrittenBetween | undefined> | undefined;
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
  run: Pick<SyncRunKept, 'firstWrittenAt' | 'lastWriteAt' | 'lastOwnWriteAt'>,
  serverTime: () => Promise<string>,
): RunWrites | undefined {
  if (run.firstWrittenAt === undefined) return undefined;
  const lastAt = run.lastOwnWriteAt ?? run.lastWriteAt;
  return { at: run.firstWrittenAt, ...(lastAt !== undefined ? { lastAt } : {}), serverTime };
}

/**
 * How long after its line a Bulk API job may still write: the time a gate
 * prices a job of its rows at, its wait and 60 records saved a second
 * (`bulkJobSeconds`), in milliseconds.
 */
export function jobSpanMs(rows: number): number {
  return Math.ceil(bulkJobSeconds(rows, 'save') * 1000);
}

/**
 * {@link runWrites} of a run that stopped part way: its records alone ended
 * the window a minute after the last one the file names, and the call it
 * stopped during came after it, settled or not. Of a run whose file names a
 * Bulk API job no line of it answers, ended or not, the window runs on to the
 * end that job would have had (`jobSpanMs`): processed once it was closed,
 * the job may have written well after its line, and a job the org no longer
 * holds is settled by a sweep that looked there ({@link callsAfterSweep}).
 * Undefined for a run that ended keeping no such job, which its records date.
 */
export function callWrites(
  run: Pick<SyncRunKept, 'end' | 'firstWrittenAt' | 'lastWriteAt' | 'lastOwnWriteAt' | 'jobs'>,
  serverTime: () => Promise<string>,
): RunWrites | undefined {
  const jobs = run.jobs ?? [];
  if (run.end !== undefined && jobs.length === 0) return undefined;
  const writes = runWrites(run, serverTime);
  if (!writes || jobs.length === 0) return writes;
  const ends = [
    Date.parse(writes.lastAt ?? writes.at),
    ...jobs.map((job) => Date.parse(job.at) + jobSpanMs(job.rows)),
  ].filter(Number.isFinite);
  return ends.length > 0
    ? { ...writes, lastAt: new Date(Math.max(...ends)).toISOString() }
    : writes;
}

/** The most statements a run's records are dated by, per object: its first ids and its last. */
const RECORDS_DATING_STATEMENTS = 2;

/**
 * What a sweep of a run is told, built by `build` given the org's clock as
 * {@link orgClock} keeps it; of a run that stopped during a REST call, or
 * whose file names a Bulk API job no line of it answers, with their objects
 * among those it looks at (`SweepInput.calledObjects`), and the run's records
 * dated for the call or the job to be settled by ({@link callsAfterSweep}).
 */
export async function sweepInputOfRun(
  run: SyncRunKept,
  clock: OrgClock,
  removal: Pick<RemovalOrg, 'queryDeleted' | 'serverTime'>,
  build: (serverTime: () => Promise<string>) => Promise<SweepInput>,
  signal?: AbortSignal,
): Promise<SweepInput> {
  const input = await build(clock.of(() => removal.serverTime()));
  const call = restCallUnderWay(run);
  const objects = [
    ...new Set([
      ...(call ? [call.objectApiName] : []),
      ...(run.jobs ?? []).map((job) => job.objectApiName),
    ]),
  ];
  if (objects.length === 0) return input;
  clock.datesRecordsBy(() =>
    seedWrittenBetween(removal, run.created, signal, RECORDS_DATING_STATEMENTS),
  );
  return { ...input, calledObjects: objects };
}

/** Whether `names` holds `name`, spelled either way. */
function holds(names: readonly string[] | undefined, name: string): boolean {
  return (names ?? []).some((known) => known.toLowerCase() === name.toLowerCase());
}

/**
 * Why a sweep's listing did not look through the call's window, on the call's
 * object, or undefined when it did: from before the call went to a minute
 * after, the trail a sweep gives a run's last write, on the org's clock.
 *
 * @param ahead - How far the org's clock stood ahead of this machine's when
 *   the sweep read it ({@link OrgClock.ahead}).
 * @param span - How long after its line the call may have written: nothing
 *   for a REST call, a Bulk API job's time for a job ({@link jobSpanMs}).
 * @param past - What the window must reach a minute past, as the line names it.
 */
export function callUncovered(
  listing: ForgeSweepListing | undefined,
  call: Pick<InFlightCall, 'objectApiName' | 'at'>,
  ahead: number | undefined,
  span = 0,
  past = 'the call',
): string | undefined {
  if (!listing) return 'the sweep read nothing';
  if (listing.refusal !== undefined || listing.window === undefined) return 'the sweep was refused';
  const object = call.objectApiName;
  const unread = listing.unread.map((entry) => entry.objectApiName);
  if (!holds(listing.looked, object) || holds(unread, object) || holds(listing.notLooked, object)) {
    return `the sweep did not look at ${object}: what the call left there is to check by hand`;
  }
  if (ahead === undefined) {
    return "the org's clock could not be read, and the call's date is this machine's";
  }
  const went = Date.parse(call.at) + ahead;
  const from = Date.parse(listing.window.from);
  const to = Date.parse(listing.window.to);
  // The window is said to the second: a second's leeway either side.
  if (!(from <= went + 1_000 && to + 1_000 >= went + span + SWEEP_TRAIL_MS)) {
    return `the sweep's window does not reach a minute past ${past}`;
  }
  return undefined;
}

/** The leeway of the org's clock, from one read to the next: its dates are to the second. */
const CLOCK_LEEWAY_MS = 2_000;

/**
 * Why the org's clock now cannot set the call in the window, or undefined
 * when it can: of a run that created records, how far the clock stood as the
 * run wrote, read from their `CreatedDate` against the dates its file gave
 * its writes — never before its first call went, never after it noted the
 * last — must hold how far it stands now. A machine woken from sleep, or a
 * removal run from another machine, sets the call somewhere else in the
 * window than where the org dated what it wrote. A run that created nothing
 * has nothing to check it by.
 */
async function clockApart(
  run: Pick<SyncRunKept, 'created' | 'firstWrittenAt' | 'lastWrittenAt'>,
  clock: Pick<OrgClock, 'recordsDated'>,
  ahead: number,
): Promise<string | undefined> {
  if (!run.created.some((object) => object.ids.length > 0)) return undefined;
  const dated = await clock.recordsDated();
  const first = Date.parse(run.firstWrittenAt ?? '');
  const last = Date.parse(run.lastWrittenAt ?? '');
  if (!dated || !Number.isFinite(first) || !Number.isFinite(last)) {
    return "the run's records could not be dated, to check the org's clock against the run's";
  }
  // As the run wrote, the org stood between these two of this machine's clock.
  const atLeast = Date.parse(dated.last) - last - CLOCK_LEEWAY_MS;
  const atMost = Date.parse(dated.first) - first + CLOCK_LEEWAY_MS;
  if (ahead >= atLeast && ahead <= atMost) return undefined;
  const off = Math.round(Math.min(Math.abs(ahead - atLeast), Math.abs(ahead - atMost)) / 1000);
  return (
    `the org's clock stands ${off}s from where it stood as the run wrote, by how it dated the ` +
    "run's records: the call cannot be placed in the window"
  );
}

/** What a sweep, or its listing, leaves in the call's window of the call's object, by what takes it. */
interface CallLeft {
  /** Tied to the run: what `--sweep` takes. */
  tied: number;
  /** Tied to the run, made late: what `--sweep-late` takes. */
  late: number;
  /** Tied to nothing of the run: what `--sweep-untied` takes, unless refused. */
  untied: number;
  /** On an object people make by hand, tied to nothing: no sweep takes it. */
  handWork: number;
  /** Kept by the sweep — changed since, held, refused by the org — or not classed. */
  kept: number;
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
): CallLeft {
  const handWork = countOf((sweep ?? listing).handWork, object);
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
    return { tied: 0, late: left('late'), untied: left('untied'), handWork, kept };
  }
  const found = listing.found.find((entry) => holds([entry.objectApiName], object));
  const classes = found?.classes;
  return {
    tied: classes ? classes.made + classes.madeOver : 0,
    late: classes?.late ?? 0,
    untied: classes?.untied ?? 0,
    handWork,
    kept: found && !classes ? found.count : 0,
  };
}

/** The words for what stays of the call's object, or undefined when nothing does. */
function callLeftWords(object: string, left: CallLeft): string | undefined {
  const total = left.tied + left.late + left.untied + left.handWork + left.kept;
  if (total === 0) return undefined;
  const parts = [
    left.tied > 0 ? `${left.tied} tied to the run, which ${sweepOptionWords('--sweep')} takes` : '',
    left.late > 0 ? `${left.late} made late, which ${sweepOptionWords('--sweep-late')} takes` : '',
    left.untied > 0
      ? `${left.untied} tied to nothing, which ${sweepOptionWords('--sweep-untied')} takes ` +
        'unless hand work is seen'
      : '',
    left.handWork > 0
      ? `${left.handWork} as hand work, which no sweep takes: to delete by hand`
      : '',
    left.kept > 0 ? `${left.kept} the sweep kept or the org refused` : '',
  ].filter(Boolean);
  return (
    `${total} ${object} record(s) the run's user created in its window are still in the org — ` +
    `${parts.join('; ')}; ${sweepOptionWords('--sweep-list')} lists them`
  );
}

/**
 * Why a call, or a job, of a run stays named once a sweep, or its listing,
 * has read, or undefined when it looked through its window on its object and
 * nothing of that object is left there.
 *
 * @param span - How long after its line it may have written ({@link callUncovered}).
 */
async function whyStillNamed(
  input: {
    run: Pick<SyncRunKept, 'created' | 'firstWrittenAt' | 'lastWrittenAt'>;
    listing: ForgeSweepListing | undefined;
    sweep?: ForgeSweepResult;
    clock: Pick<OrgClock, 'ahead' | 'recordsDated'>;
  },
  call: Pick<InFlightCall, 'objectApiName' | 'at'>,
  span = 0,
  past = 'the call',
): Promise<string | undefined> {
  const { listing, sweep } = input;
  const ahead = input.clock.ahead();
  const uncovered = callUncovered(listing, call, ahead, span, past);
  if (uncovered !== undefined) return uncovered;
  if (!listing || ahead === undefined) return 'the sweep read nothing';
  if (sweep && (sweep.status === 'refused' || sweep.status === 'cancelled')) {
    return 'the sweep did not go through';
  }
  const left = callLeftWords(call.objectApiName, callLeft(call.objectApiName, listing, sweep));
  if (left !== undefined) return left;
  return clockApart(input.run, input.clock, ahead);
}

/** What settling the call did, and the line that says it. */
export interface CallSettled {
  settled: boolean;
  line: string;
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
  run: Pick<SyncRunKept, 'runId' | 'created' | 'firstWrittenAt' | 'lastWrittenAt'>;
  call: InFlightCall;
  listing: ForgeSweepListing | undefined;
  sweep?: ForgeSweepResult;
  clock: Pick<OrgClock, 'ahead' | 'recordsDated'>;
  by: CallSettledBy;
  now?: () => Date;
}): Promise<CallSettled> {
  const { call, by } = input;
  const named = `  the call of ${call.rows} ${call.objectApiName} row(s) the run stopped during`;
  const stays = (why: string): CallSettled => ({
    settled: false,
    line: `${named} stays named: ${why}`,
  });
  const why = await whyStillNamed(input, call);
  if (why !== undefined) return stays(why);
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
          `${named}: ${looked}, but the run's file could not take the mark: the next removal ` +
          'names the call again',
      };
}

/**
 * The call a removal names once its sweep, or its listing, has read:
 * settled, and said so, when the sweep looked through its window and nothing
 * of it is left there ({@link settleCoveredCall}); said as named still
 * otherwise, with what is left.
 *
 * @param store - The store of the run's file; absent for a run taken back
 *   from its summary, which names no call.
 * @returns The call, with `settled` and `by` once settled; undefined of a run
 *   that stopped during none.
 */
export async function callAfterSweep(input: {
  store: Pick<SyncRunCreations, 'settleInFlight'> | undefined;
  run: Pick<SyncRunKept, 'runId' | 'created' | 'firstWrittenAt' | 'lastWrittenAt'>;
  call: InFlightCall | undefined;
  listing: ForgeSweepListing | undefined;
  sweep?: ForgeSweepResult;
  clock: Pick<OrgClock, 'ahead' | 'recordsDated'>;
  by: CallSettledBy;
  say: (line: string) => void;
  now?: () => Date;
}): Promise<InFlightCall | undefined> {
  const { store, call, say, ...rest } = input;
  if (!store || !call) return call;
  const settled = await settleCoveredCall({ ...rest, store, call });
  say(settled.line);
  return settled.settled ? { ...call, settled: true, by: input.by } : call;
}

/**
 * Settle a Bulk API job of the run that the org could not be asked about any
 * more — a job it no longer holds, past the seven days it keeps one —, as a
 * call is settled: once a sweep, or its listing, looked at the job's object
 * through its window, to the end the job would have had ({@link jobSpanMs}),
 * and nothing of that object is left there. The mark is the job's answer,
 * none created, dated when it went, as a job never closed is answered
 * (`answerJobsInFlight`): a removal no longer reads the job back, and the run
 * no longer names it. Unsettled, such a job held the removal at exit 3 with
 * no way out: read back it never could be. A job read open or running is
 * left to its next read.
 */
async function settleUnreadJob(input: {
  store: Pick<SyncRunCreations, 'answerInFlight'>;
  run: Pick<SyncRunKept, 'runId' | 'created' | 'firstWrittenAt' | 'lastWrittenAt'>;
  job: JobAnswered;
  listing: ForgeSweepListing | undefined;
  sweep?: ForgeSweepResult;
  clock: Pick<OrgClock, 'ahead' | 'recordsDated'>;
  by: CallSettledBy;
}): Promise<CallSettled> {
  const { job, by } = input;
  const named = `  Bulk API job ${job.job} of ${job.rows} ${job.objectApiName} row(s), not read back,`;
  const why = await whyStillNamed(
    input,
    job,
    jobSpanMs(job.rows),
    'the end the job would have had, at 60 records a second',
  );
  if (why !== undefined) return { settled: false, line: `${named} stays named: ${why}` };
  const kept = await input.store
    .answerInFlight(input.run.runId, job.objectApiName, [], job.at, job.job)
    .catch(() => false);
  const looked =
    `this ${by === 'sweep' ? 'sweep' : 'listing'} looked at ${job.objectApiName} through the ` +
    `job's window, and ${by === 'sweep' ? 'left' : 'found'} nothing of it there`;
  return kept
    ? {
        settled: true,
        line: `${named} is settled: ${looked}; the run's file names the job no more`,
      }
    : {
        settled: false,
        line:
          `${named.slice(0, -1)}: ${looked}, but the run's file could not take the mark: the next ` +
          'removal names the job again',
      };
}

/**
 * {@link callAfterSweep}, and the Bulk API jobs a removal read back that the
 * org could not be asked about, each settled, and said, when the sweep
 * looked through its window and nothing of it is left there
 * ({@link settleUnreadJob}).
 *
 * @param jobs - The jobs as the removal read them back (`answerJobsInFlight`).
 * @returns The call, and the jobs, those settled now answered.
 */
export async function callsAfterSweep(
  input: Parameters<typeof callAfterSweep>[0] & {
    store: Pick<SyncRunCreations, 'settleInFlight' | 'answerInFlight'> | undefined;
    jobs: readonly JobAnswered[];
  },
): Promise<{ call: InFlightCall | undefined; jobs: JobAnswered[] }> {
  const call = await callAfterSweep(input);
  const { store, jobs, say } = input;
  const after: JobAnswered[] = [];
  for (const job of jobs) {
    if (!store || job.answered || job.read.state !== 'unread') {
      after.push(job);
      continue;
    }
    const settled = await settleUnreadJob({ ...input, store, job });
    say(settled.line);
    after.push(settled.settled ? { ...job, answered: true } : job);
  }
  return { call, jobs: after };
}
