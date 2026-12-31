/**
 * A Bulk API job of a seed or sync run that the org can no longer be asked about —
 * one it no longer holds, past the seven days it keeps one, or one an error
 * keeps from being read —, settled by the person's word alone:
 * `sandforge seed --remove <run file> --accept-unread-job <job id>`.
 *
 * Such a job held the removal at exit 3 for good: read back it never could be
 * again. Settling it from a sweep was tried and dropped: the sweep's window
 * is the run's writes, and a job may write long after its line, or after a
 * first removal of the run began, which no class of a sweep holds; run on to
 * now, the window made `--sweep-untied` delete what a later run and a person
 * had made. `--sweep-list` shows what it can — the job's object in the run's
 * window —, and the person, who knows the org, says the job is done with.
 *
 * Refused (`UNREAD_JOB_NOT_ENDED`, exit 1, nothing deleted) while the org's
 * clock has not passed the time the job is priced to end, rounded up to the
 * minute: read once in error a few seconds after it went, a job may still be
 * queued. Accepted, the run's file takes the job's answer, none created,
 * dated when it went, with who settled it and when (`settledBy: 'accepted'`,
 * `settledAt`); the command's `--json` names it under `jobsSettled`, and no
 * removal names the job again.
 */

import { readFileSync } from 'node:fs';
import { endsAt } from '../src/core/common/callStillRunning.js';
import { BULK_JOB_ID } from '../src/core/engine/ingestJobRead.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import {
  answerJobsInFlight,
  type IngestJobReading,
  type JobAnswered,
} from '../src/modules/sync/inFlightJob.js';
import { jobPricedEnd } from '../src/modules/sync/jobPricedEnd.js';
import type { SyncRunCreations, SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';
import { ACCEPT_UNREAD_JOB, hourOf, jobLines, jobsJson } from './jobLines.js';
import type { AcceptedCall, AcceptedJob } from './inFlightCall.js';
import type { RunRefusal } from './runRefused.js';

/** The code a job accepted before its priced end is refused under. */
export const UNREAD_JOB_NOT_ENDED = 'UNREAD_JOB_NOT_ENDED';

/** What a removal's line accepts of the run's jobs. */
export interface AcceptedJobArgs {
  /** The jobs the person settles, by id; absent unless given. */
  acceptUnreadJobs?: string[];
}

/** The org's clock as read once, and how far it stands ahead of this machine's, in milliseconds. */
export interface OrgNow {
  now: number;
  ahead: number;
}

/** The org's clock now, read once by `serverTime`; undefined when it cannot be read. */
export async function orgClockNow(
  serverTime: () => Promise<string>,
  now: () => Date = () => new Date(),
): Promise<OrgNow | undefined> {
  try {
    const before = now().getTime();
    const orgNow = Date.parse(await serverTime());
    if (!Number.isFinite(orgNow)) return undefined;
    return { now: orgNow, ahead: orgNow - (before + now().getTime()) / 2 };
  } catch {
    return undefined;
  }
}

/** A line of the command saying why it cannot be read, then exit 2. */
function badLine(why: string): never {
  process.stderr.write(`${why} Run with --help.\n`);
  return process.exit(2);
}

/**
 * The jobs a removal's line accepts, each `--accept-unread-job <id>`; a
 * value that is no job's id, or the flag beside `--preview`, which reads no
 * job back, is a bad line (exit 2).
 */
export function acceptedJobArgsOf(args: readonly string[]): AcceptedJobArgs {
  const jobs: string[] = [];
  for (let at = 0; at < args.length; at++) {
    if (args[at] !== ACCEPT_UNREAD_JOB) continue;
    const value = args[at + 1];
    if (value === undefined || !BULK_JOB_ID.test(value)) {
      badLine(`${ACCEPT_UNREAD_JOB} takes the id of a Bulk API job, 750…, not "${value ?? ''}".`);
    }
    if (!jobs.includes(value)) jobs.push(value);
  }
  if (jobs.length > 0 && args.includes('--preview')) {
    badLine(
      `--preview reads no job back, and ${ACCEPT_UNREAD_JOB} settles one: give it to the removal.`,
    );
  }
  // Settled before the listing read, the job's object was looked at no more:
  // a listing comes first, and the person accepts at the removal after it.
  if (jobs.length > 0 && args.includes('--sweep-list')) {
    badLine(
      `--sweep-list shows what is left of a job, and ${ACCEPT_UNREAD_JOB} settles it: list ` +
        `first, then give ${ACCEPT_UNREAD_JOB} to the removal.`,
    );
  }
  return jobs.length > 0 ? { acceptUnreadJobs: jobs } : {};
}

/**
 * Refuse, before any org is contacted, a job accepted that the run's file
 * does not name as unanswered, or a removal from a summary, which reads no
 * job (exit 2).
 *
 * @param fromFile - Whether the run is taken back from its file.
 * @param own - Of a Sync run, its jobs that deleted records or wrote them over (`ownJobsOpen`).
 */
export function refuseJobsNotNamed(
  accepted: readonly string[] | undefined,
  run: Pick<SyncRunKept, 'jobs'>,
  fromFile: boolean,
  own: readonly string[] = [],
): void {
  if (!accepted?.length) return;
  if (!fromFile) {
    badLine(
      `${ACCEPT_UNREAD_JOB} settles a job of a run's file: a removal from its summary reads ` +
        "none. Give the run's file, or its run id.",
    );
  }
  const created = (run.jobs ?? []).flatMap((call) => (call.job !== undefined ? [call.job] : []));
  const named = [...created, ...own];
  const unknown = accepted.filter((job) => !named.includes(job));
  if (unknown.length > 0) {
    badLine(
      `${ACCEPT_UNREAD_JOB} ${unknown.join(', ')}: the run's file names no Bulk API job of ` +
        `that id that no line of it answers (it names ${named.length > 0 ? named.join(', ') : 'none'}).`,
    );
  }
}

/**
 * Write to the run's file, through its store, the answer of a job the person
 * settled: none created, dated when it went, naming it, read back since, and
 * who settled it and when (`SyncRunCreations.answerInFlight`). Whether the
 * file was there to take it. Written by a write of its own, beside the
 * store's, it could lose the line of one under way, or have its own lost.
 */
async function markAccepted(
  runs: Pick<SyncRunCreations, 'answerInFlight'>,
  runId: string,
  job: JobAnswered,
  settledAt: string,
): Promise<boolean> {
  try {
    return await runs.answerInFlight(runId, job.objectApiName, [], job.at, job.job, {
      by: 'accepted',
      at: settledAt,
    });
  } catch {
    return false;
  }
}

/**
 * Settle the jobs the person accepted, once the removal has read the run's
 * jobs back: each one the org could not be asked about, past its priced end
 * on the org's clock, gets its answer in the run's file. Before that end,
 * the removal is refused whole (`refuse`, `UNREAD_JOB_NOT_ENDED`), nothing
 * written. A job the org answered for is read, not accepted, and said so.
 *
 * @param serverTime - The org's clock now.
 * @returns The jobs, those settled now answered with `settled: 'accepted'`.
 */
export async function acceptUnreadJobs(input: {
  accepted: readonly string[] | undefined;
  jobs: readonly JobAnswered[];
  /** The store of the run's file, and the run: where the marks go. */
  runs: Pick<SyncRunCreations, 'answerInFlight'>;
  runId: string;
  serverTime: () => Promise<string>;
  /** The org's clock as already read (`orgClockNow`): read again from `serverTime` when absent. */
  clock?: OrgNow;
  say: (line: string) => void;
  refuse: (refused: RunRefusal) => never;
  now?: () => Date;
}): Promise<JobAnswered[]> {
  const { accepted, say } = input;
  if (!accepted?.length) return [...input.jobs];
  const now = input.now ?? (() => new Date());
  const unread: JobAnswered[] = [];
  for (const job of input.jobs) {
    if (!accepted.includes(job.job)) continue;
    if (job.read.state === 'unread' && !job.answered) {
      unread.push(job);
    } else {
      say(
        `  Bulk API job ${job.job} (${job.objectApiName}): the org answered for it ` +
          `(${job.read.state}): it is read, and ${ACCEPT_UNREAD_JOB} settles nothing of it`,
      );
    }
  }
  if (unread.length === 0) return [...input.jobs];
  const clock = input.clock ?? (await orgClockNow(input.serverTime, now));
  const orgNow = clock?.now ?? Number.NaN;
  const ahead = clock?.ahead ?? 0;
  if (!Number.isFinite(orgNow)) {
    input.refuse({
      code: UNREAD_JOB_NOT_ENDED,
      message:
        `${ACCEPT_UNREAD_JOB}: the org's clock could not be read, and whether the job is past ` +
        'the time it is priced to end cannot be told. Nothing was deleted.',
    });
  }
  // A line that names no date it went has no priced end: compared, it was
  // never early, and the job was accepted with no threshold at all.
  const undated = unread.filter((job) => !Number.isFinite(jobPricedEnd(job, ahead)));
  if (undated.length > 0) {
    input.refuse({
      code: UNREAD_JOB_NOT_ENDED,
      message:
        `${ACCEPT_UNREAD_JOB} ${undated.map((job) => job.job).join(', ')}: the job's line names ` +
        'no date it went, and whether it is past the time it is priced to end cannot be told. ' +
        'Nothing was deleted.',
    });
  }
  const early = unread.filter((job) => orgNow < jobPricedEnd(job, ahead));
  if (early.length > 0) {
    const last = Math.max(...early.map((job) => jobPricedEnd(job, ahead)));
    input.refuse({
      code: UNREAD_JOB_NOT_ENDED,
      retryAt: endsAt(last - orgNow, now().getTime()),
      message:
        early
          .map(
            (job) =>
              `${ACCEPT_UNREAD_JOB} ${job.job}: the job is priced to end by ` +
              `${hourOf(jobPricedEnd(job, ahead))} on the org's clock, and it is ` +
              `${hourOf(orgNow)} there: give it from then`,
          )
          .join('; ') + '. Nothing was deleted.',
    });
  }
  const settledAt = now().toISOString();
  const settled: JobAnswered[] = [];
  for (const job of input.jobs) {
    if (!unread.includes(job)) {
      settled.push(job);
      continue;
    }
    const named = `  Bulk API job ${job.job} of ${job.rows} ${job.objectApiName} row(s), not read back`;
    if (!(await markAccepted(input.runs, input.runId, job, settledAt))) {
      say(
        `${named}: you accepted it, but the run's file could not take the mark: the next ` +
          'removal names it again',
      );
      settled.push(job);
      continue;
    }
    say(
      `${named}, is settled as you accepted (${ACCEPT_UNREAD_JOB}): what it may have written ` +
        'stays in the org, in no file, and no removal names it again',
    );
    settled.push({ ...job, answered: true, settled: 'accepted' as const });
  }
  return settled;
}

/** Who reads the jobs back: the command, and how its sweep dates the run. */
export interface JobsReader {
  /** The command, as the org's clock is asked in its name: `sandforge seed --remove`. */
  command: string;
  /**
   * Set when the command's sweep dates a run by its writes whether it ended
   * or not, as Sync's does (`runWrites`): Seed's dates a run that ended by
   * its records alone.
   */
  byWrites?: true;
  /** Set where the org takes no delete: what an ended job created is said to stay. */
  noDelete?: boolean;
}

/**
 * Read back by their ids the Bulk API jobs a seed or sync run's file names
 * that no line of it answers (`answerJobsInFlight`), say each, then settle
 * those the person accepted ({@link acceptUnreadJobs}): the jobs as read, and
 * the run as its file reads now.
 *
 * @param conn - The connection to the target: what the jobs are read by, and its clock.
 * @param refuse - Ends the removal refused, its line and its `--json` said.
 * @param reader - The command that reads them; Seed's removal unless told.
 */
export async function readJobs(
  runs: Pick<SyncRunCreations, 'answerInFlight' | 'get' | 'pathOf'>,
  run: SyncRunKept,
  conn: unknown,
  args: { target: string } & AcceptedJobArgs,
  say: (line: string) => void,
  refuse: (refused: RunRefusal) => never,
  reader: JobsReader = { command: 'sandforge seed --remove' },
): Promise<{ jobs: JobAnswered[]; run: SyncRunKept }> {
  const serverTime = () =>
    removalOrg(conn as Parameters<typeof removalOrg>[0], reader.command).serverTime();
  const answered = await answerJobsInFlight(runs, run, conn as IngestJobReading, serverTime);
  // Read once: the time a line says a job may be accepted from, and the time
  // its acceptance is held to, on the same clock.
  const clock = answered.some((job) => job.read.state === 'unread' && !job.answered)
    ? await orgClockNow(serverTime)
    : undefined;
  const context = {
    run,
    ...(clock ? { clock } : {}),
    ...(reader.byWrites ? { byWrites: true as const } : {}),
    ...(reader.noDelete ? { noDelete: true } : {}),
  };
  for (const line of jobLines(answered, args.target, context)) say(line);
  const jobs = await acceptUnreadJobs({
    accepted: args.acceptUnreadJobs,
    jobs: answered,
    runs,
    runId: run.runId,
    serverTime,
    ...(clock ? { clock } : {}),
    say,
    refuse,
  });
  const now = jobs.some((job) => job.answered) ? await runs.get(run.runId) : undefined;
  return { jobs, run: now ?? run };
}

/**
 * The jobs of a run the person settled (`--accept-unread-job`), as the
 * answers of its file say them, `settledBy: "accepted"`; none of a run taken
 * back from its summary, nor of a file that cannot be read.
 */
export function acceptedJobsIn(
  runs: Pick<SyncRunCreations, 'pathOf'> | undefined,
  runId: string,
): Array<AcceptedJob | AcceptedCall> {
  if (!runs) return [];
  let text: string;
  try {
    text = readFileSync(runs.pathOf(runId), 'utf8');
  } catch {
    return [];
  }
  return text.split('\n').flatMap((line): Array<AcceptedJob | AcceptedCall> => {
    // A call settled at a word: its mark, `by: "accepted"`.
    if (line.includes('"callSettled"') && line.includes('"accepted"')) return acceptedCallOf(line);
    if (!line.includes('"settledBy"')) return [];
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return [];
    }
    const answer = value as Record<string, unknown>;
    if (answer['settledBy'] !== 'accepted') return [];
    const { job, object, at, settledAt } = answer;
    if (typeof job !== 'string' || typeof object !== 'string' || typeof at !== 'string') return [];
    return [
      {
        job,
        objectApiName: object,
        at,
        ...(typeof settledAt === 'string' ? { settledAt } : {}),
      },
    ];
  });
}

/**
 * The JSON of a removal refused after this command settled jobs at the
 * person's word, with `jobsSettled` beside its refusal: the marks are
 * written, and the refusal's answer said nothing of them.
 */
export function withSettledJobs(answer: string, jobs: readonly JobAnswered[]): string {
  const { jobsSettled } = jobsJson(jobs);
  if (!jobsSettled) return answer;
  const read = JSON.parse(answer) as Record<string, unknown>;
  const { elapsedMs, ...rest } = read;
  return `${JSON.stringify({ ...rest, jobsSettled, elapsedMs }, null, 2)}\n`;
}

/** The call a `callSettled` line of the run's file says the person settled, or nothing. */
function acceptedCallOf(line: string): AcceptedCall[] {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return [];
  }
  const mark = (value as { callSettled?: Record<string, unknown> }).callSettled;
  if (!mark || mark['by'] !== 'accepted') return [];
  const { object, at, settledAt } = mark;
  if (typeof object !== 'string' || typeof at !== 'string') return [];
  return [
    {
      call: true,
      objectApiName: object,
      at,
      ...(typeof settledAt === 'string' ? { settledAt } : {}),
    },
  ];
}
