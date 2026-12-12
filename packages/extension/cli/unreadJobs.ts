/**
 * A Bulk API job of a seed run that the org can no longer be asked about —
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

import { appendFileSync, existsSync } from 'node:fs';
import { OWNER_ONLY_FILE_MODE } from '../src/core/storage/ownerOnlyFiles.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import {
  answerJobsInFlight,
  type IngestJobReading,
  type JobAnswered,
} from '../src/modules/sync/inFlightJob.js';
import type { SyncRunCreations, SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';
import { ACCEPT_UNREAD_JOB, hourOf, jobLines, jobPricedEnd } from './jobLines.js';
import type { RunRefusal } from './runRefused.js';

/** The code a job accepted before its priced end is refused under. */
export const UNREAD_JOB_NOT_ENDED = 'UNREAD_JOB_NOT_ENDED';

/** A Bulk API job's id, as the org gives one: its key prefix, 750. */
const JOB_ID = /^750[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/** What a removal's line accepts of the run's jobs. */
export interface AcceptedJobArgs {
  /** The jobs the person settles, by id; absent unless given. */
  acceptUnreadJobs?: string[];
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
    if (value === undefined || !JOB_ID.test(value)) {
      badLine(`${ACCEPT_UNREAD_JOB} takes the id of a Bulk API job, 750…, not "${value ?? ''}".`);
    }
    if (!jobs.includes(value)) jobs.push(value);
  }
  if (jobs.length > 0 && args.includes('--preview')) {
    badLine(
      `--preview reads no job back, and ${ACCEPT_UNREAD_JOB} settles one: give it to the ` +
        'removal, or to its --sweep-list.',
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
 */
export function refuseJobsNotNamed(
  accepted: readonly string[] | undefined,
  run: Pick<SyncRunKept, 'jobs'>,
  fromFile: boolean,
): void {
  if (!accepted?.length) return;
  if (!fromFile) {
    badLine(
      `${ACCEPT_UNREAD_JOB} settles a job of a run's file: a removal from its summary reads ` +
        "none. Give the run's file, or its run id.",
    );
  }
  const named = (run.jobs ?? []).flatMap((call) => (call.job !== undefined ? [call.job] : []));
  const unknown = accepted.filter((job) => !named.includes(job));
  if (unknown.length > 0) {
    badLine(
      `${ACCEPT_UNREAD_JOB} ${unknown.join(', ')}: the run's file names no Bulk API job of ` +
        `that id that no line of it answers (it names ${named.length > 0 ? named.join(', ') : 'none'}).`,
    );
  }
}

/**
 * Write to the run's `file` the answer of a job the person settled: none
 * created, dated when it went, naming it, read back since, and who settled it
 * and when. Whether the file was there to take it.
 */
function markAccepted(file: string, job: JobAnswered, settledAt: string): boolean {
  if (!existsSync(file)) return false;
  const line = {
    object: job.objectApiName,
    created: [],
    at: job.at,
    job: job.job,
    readBack: true,
    settledBy: 'accepted',
    settledAt,
  };
  try {
    // On a line of its own, as an answer read back is.
    appendFileSync(file, `\n${JSON.stringify(line)}\n`, { mode: OWNER_ONLY_FILE_MODE });
    return true;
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
  file: string;
  serverTime: () => Promise<string>;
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
          `(${job.read.state}): it is read, and ${ACCEPT_UNREAD_JOB} takes nothing of it`,
      );
    }
  }
  if (unread.length === 0) return [...input.jobs];
  let orgNow = Number.NaN;
  let ahead = 0;
  try {
    const before = now().getTime();
    orgNow = Date.parse(await input.serverTime());
    ahead = orgNow - (before + now().getTime()) / 2;
  } catch {
    orgNow = Number.NaN;
  }
  if (!Number.isFinite(orgNow)) {
    input.refuse({
      code: UNREAD_JOB_NOT_ENDED,
      message:
        `${ACCEPT_UNREAD_JOB}: the org's clock could not be read, and whether the job is past ` +
        'the time it is priced to end cannot be told. Nothing was deleted.',
    });
  }
  const early = unread.filter((job) => orgNow < jobPricedEnd(job, ahead));
  if (early.length > 0) {
    input.refuse({
      code: UNREAD_JOB_NOT_ENDED,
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
  return input.jobs.map((job) => {
    if (!unread.includes(job)) return job;
    const named = `  Bulk API job ${job.job} of ${job.rows} ${job.objectApiName} row(s), not read back`;
    if (!markAccepted(input.file, job, settledAt)) {
      say(
        `${named}: you accepted it, but the run's file could not take the mark: the next ` +
          'removal names it again',
      );
      return job;
    }
    say(
      `${named}, is settled as you accepted (${ACCEPT_UNREAD_JOB}): what it may have written ` +
        'stays in the org, in no file, and no removal names it again',
    );
    return { ...job, answered: true, settled: 'accepted' as const };
  });
}

/**
 * Read back by their ids the Bulk API jobs a seed run's file names that no
 * line of it answers (`answerJobsInFlight`), say each, then settle those the
 * person accepted ({@link acceptUnreadJobs}): the jobs as read, and the run
 * as its file reads now.
 *
 * @param conn - The connection to the target: what the jobs are read by, and its clock.
 * @param refuse - Ends the removal refused, its line and its `--json` said.
 */
export async function readJobs(
  runs: Pick<SyncRunCreations, 'answerInFlight' | 'get' | 'pathOf'>,
  run: SyncRunKept,
  conn: unknown,
  args: { target: string } & AcceptedJobArgs,
  say: (line: string) => void,
  refuse: (refused: RunRefusal) => never,
): Promise<{ jobs: JobAnswered[]; run: SyncRunKept }> {
  const serverTime = () =>
    removalOrg(conn as Parameters<typeof removalOrg>[0], 'sandforge seed --remove').serverTime();
  const answered = await answerJobsInFlight(runs, run, conn as IngestJobReading, serverTime);
  for (const line of jobLines(answered, args.target)) say(line);
  const jobs = await acceptUnreadJobs({
    accepted: args.acceptUnreadJobs,
    jobs: answered,
    file: runs.pathOf(run.runId),
    serverTime,
    say,
    refuse,
  });
  const now = jobs.some((job) => job.answered) ? await runs.get(run.runId) : undefined;
  return { jobs, run: now ?? run };
}
