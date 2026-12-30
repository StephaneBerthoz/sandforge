/**
 * What `sandforge frozen` says of the Bulk API jobs of the loads of a sas no
 * answer came for, once it read each back by its id (`readLoadJobs`): a line
 * per job, those still unanswered under the `--json` key `jobsUnanswered`, as
 * the removals of `sandforge seed` and `sandforge sync` name theirs; and the
 * word that settles one the org can no longer be asked about
 * (`--accept-unread-job`), deleting nothing.
 */

import type { IngestJobReading } from '../src/core/engine/ingestJobRead.js';
import { readLoadJobs, type LoadJobRead } from '../src/modules/frozendataset/loadJobs.js';
import type {
  SasReferenceIdMappingStore,
  StoppedCall,
} from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { jobPricedEnd } from '../src/modules/sync/jobPricedEnd.js';
import { ACCEPT_UNREAD_JOB, hourOf } from './jobLines.js';
import type { RunRefusal } from './runRefused.js';
import { acceptUnreadJobs, type OrgNow } from './unreadJobs.js';

/** How the lines of a load's jobs name what is around them. */
export interface LoadJobWords {
  /** The org, as the command was given it. */
  target: string;
  /** What the command calls a load: `load`, or a replay's word. */
  run: string;
  /** The removal, as its line names it (`removalLineOf`). */
  removal: string;
  /**
   * Set for a load that replaces none: it writes beside what the loads before
   * it created, a job's records read back among them.
   */
  beside?: boolean;
  /** The org's clock as read, for the time a job may be settled from. */
  clock?: OrgNow;
}

/** The load a job is of, as its line names it. */
function loadOf(job: LoadJobRead, run: string): string {
  return job.loadedAt !== undefined
    ? `the ${run} of ${job.loadedAt}`
    : `the ${run} begun at ${job.startedAt}`;
}

/**
 * The lines of the jobs a step read back, in the order it read them. What a
 * job created is said with what takes it back, never as taken: a load that
 * replaces none read its records back, and said they were "taken back" with
 * the load they are now named with, which nothing had taken.
 */
export function loadJobLines(jobs: readonly LoadJobRead[], words: LoadJobWords): string[] {
  const { target, run, removal, clock } = words;
  return jobs.map((job) => {
    const of = `  Bulk API job ${job.job} (${job.objectApiName})`;
    const load = loadOf(job, run);
    switch (job.read.state) {
      case 'ended': {
        const created = job.read.created.length;
        const ended = `${of}: it ended in ${target} with ${created} record(s) created`;
        if (job.answered) {
          return created > 0
            ? `${ended}, now named with ${load}: a removal of that ${run} deletes them` +
                (words.beside ? `, and this ${run} writes beside them` : '')
            : ended;
        }
        return job.peeked
          ? created > 0
            ? `${ended}: a real ${run} names them with ${load} before it writes` +
              (words.beside ? ', and writes beside them' : '')
            : ended
          : `${ended}, but the sas could not take them: they stay, and the next step reads it again`;
      }
      case 'never-closed':
        return `${of}: never closed, it wrote nothing`;
      case 'running':
        return job.read.openUntil !== undefined
          ? `${of}: open, never closed: it writes nothing unless it is closed; from ` +
              `${hourOf(job.read.openUntil)} the next ${run} or removal ends it`
          : `${of}: still running in ${target}: what it creates stays until it has ended and is ` +
              'read back';
      default: {
        const ends = jobPricedEnd(job, clock?.ahead ?? 0);
        const when =
          Number.isFinite(ends) && ends > (clock?.now ?? Date.now())
            ? `, from ${hourOf(ends)}, when it is priced to have ended`
            : '';
        return (
          `${of}: could not be read back (${job.read.reason}): what it created stays, in no ` +
          `file. Once you are sure nothing of it is left, ${removal} ${ACCEPT_UNREAD_JOB} ` +
          `${job.job} settles it at your word, deleting nothing${when}`
        );
      }
    }
  });
}

/** Raised when a job accepted is refused, nothing written: caught by {@link acceptLoadJobs}. */
class JobsRefused extends Error {
  constructor(readonly refused: RunRefusal) {
    super(refused.message);
  }
}

/**
 * Settle, at the person's word (`--accept-unread-job <id>`), the jobs of the
 * loads of the sas into the target that the org can no longer be asked about
 * (`acceptUnreadJobs`): each read back first — one the org answers for is
 * read, not accepted —, and refused, nothing written, before the time it is
 * priced to end. Nothing of the org is deleted.
 *
 * @param open - The calls the store names open (`stoppedCalls`).
 * @param badLine - Ends the command on an id that names no job open (exit 2).
 */
export async function acceptLoadJobs(input: {
  accepted: readonly string[];
  open: readonly StoppedCall[];
  store: Pick<SasReferenceIdMappingStore, 'answerJob' | 'settleCall'>;
  conn: IngestJobReading;
  serverTime: () => Promise<string>;
  words: LoadJobWords;
  say: (line: string) => void;
  badLine: (why: string) => never;
  now?: () => Date;
}): Promise<{ jobs: LoadJobRead[]; refused?: RunRefusal }> {
  const { accepted, open, store, words } = input;
  const named = open.filter(({ call }) => call.job !== undefined);
  const unknown = accepted.filter((job) => !named.some(({ call }) => call.job === job));
  if (unknown.length > 0) {
    input.badLine(
      `${ACCEPT_UNREAD_JOB} ${unknown.join(', ')}: no load of this sas into ${words.target} ` +
        'names a Bulk API job of that id that nothing answered (it names ' +
        `${named.length > 0 ? named.map(({ call }) => call.job).join(', ') : 'none'}).`,
    );
  }
  const options = input.now ? { now: input.now } : {};
  const asked = named.filter(({ call }) => accepted.includes(call.job ?? ''));
  const jobs = await readLoadJobs(store, asked, input.conn, options);
  for (const line of loadJobLines(
    jobs.filter((job) => job.read.state !== 'unread'),
    words,
  )) {
    input.say(line);
  }
  try {
    const settled = await acceptUnreadJobs({
      accepted,
      jobs,
      runs: {
        answerInFlight: async (_run, _object, _ids, _at, job, settledBy) => {
          const stopped = asked.find(({ call }) => call.job === job);
          return stopped !== undefined && settledBy !== undefined
            ? store.settleCall(stopped.call, stopped.loadedAt, 'accepted', settledBy.at)
            : false;
        },
      },
      runId: '',
      serverTime: input.serverTime,
      say: input.say,
      refuse: (refused) => {
        throw new JobsRefused(refused);
      },
      ...options,
    });
    return { jobs: jobs.map((job, at) => ({ ...job, ...settled[at] })) };
  } catch (err: unknown) {
    if (err instanceof JobsRefused) return { jobs, refused: err.refused };
    throw err;
  }
}
