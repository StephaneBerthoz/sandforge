/**
 * The Bulk API jobs of the loads of a sas no answer came for, read back from
 * the org by their ids.
 *
 * A job goes on to its end on the org's side once it is closed, whatever
 * becomes of the load that sent it. A load killed during one, or that failed
 * as it could not read the job's state, named the job as a call of so many
 * rows and no more: nothing could tell what it wrote, nor that it had ended,
 * and the person settled it at a word, the job's records left in the org to
 * find by hand. A load's journal now names each job by its id before the job
 * is closed, as a Seed or a Sync run does (`answerJobsInFlight`), and the job
 * is read back as the load is removed, or as the data is loaded again: what
 * it created goes with its load, which a removal, a sweep or a reload's purge
 * then takes with the rest.
 */

import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { readJobCreated, type JobAnswered } from '../sync/inFlightJob.js';
import { refusedWhileItsJobRuns } from '../sync/removalLeftOpen.js';
import type {
  RecordedLoad,
  SasReferenceIdMappingStore,
  StoppedCall,
} from './SasReferenceIdMappingStore.js';

/**
 * The code a removal is refused with once a Bulk API job of its load was read
 * back: what the job created is named with the load now, and was not in what
 * the person confirmed.
 */
export const LOAD_JOB_ENDED = 'LOAD_JOB_ENDED';

/** What reading back one of the jobs of the loads came to. */
export interface LoadJobRead extends JobAnswered {
  /** The load it is of, as the store names it; absent for a load that had named no record. */
  loadedAt?: string;
  /** When that load began, on this machine's clock. */
  startedAt: string;
  /** Set for a read that writes nothing: the sas holds no answer of the job, ended or not. */
  peeked?: true;
}

/** How the jobs are read. */
export interface LoadJobsOptions {
  /**
   * Read only, for a dry run: a job still open is not aborted, and nothing is
   * written to the sas.
   */
  peek?: boolean;
  now?: () => Date;
}

/**
 * Read back each Bulk API job among the calls open, and keep in the sas what
 * it answered: the records it created with the load that sent it, or that it
 * wrote nothing. One still running, or the org cannot be asked about, stays
 * open, said so.
 *
 * @param open - The calls the store names open (`stoppedCalls`).
 */
export async function readLoadJobs(
  store: Pick<SasReferenceIdMappingStore, 'answerJob'>,
  open: readonly StoppedCall[],
  conn: IngestJobReading,
  options: LoadJobsOptions = {},
): Promise<LoadJobRead[]> {
  const now = options.now ?? (() => new Date());
  const done: LoadJobRead[] = [];
  for (const stopped of open) {
    const { job, objectApiName, rows, at } = stopped.call;
    if (job === undefined) continue;
    const read = await readJobCreated(
      conn,
      job,
      false,
      () => now().getTime(),
      options.peek ? { leaveOpen: true } : {},
    );
    const over = read.state === 'ended' || read.state === 'never-closed';
    const answered =
      over &&
      !options.peek &&
      (await store
        .answerJob(
          stopped,
          read.state === 'ended' ? { ids: read.created, endedAt: read.at } : { ids: [] },
        )
        .catch(() => false));
    done.push({
      job,
      objectApiName,
      rows,
      at,
      read,
      answered,
      startedAt: stopped.startedAt,
      ...(stopped.loadedAt !== undefined ? { loadedAt: stopped.loadedAt } : {}),
      ...(options.peek ? { peeked: true as const } : {}),
    });
  }
  return done;
}

/**
 * `load` as the store reads it now that a job of it answered: with no call
 * open when the store names it no more, its one job having written nothing.
 * As it was when the store could not be read.
 */
export async function loadOnceItsJobsAnswered(
  store: Pick<SasReferenceIdMappingStore, 'loadsToTakeBack'>,
  load: RecordedLoad,
): Promise<RecordedLoad> {
  const loads = await store.loadsToTakeBack().catch(() => undefined);
  if (!loads) return load;
  const named = loads.find((one) => one.endedAt === load.endedAt);
  if (named) return named;
  const answered = { ...load };
  delete answered.inFlight;
  delete answered.unanswered;
  return answered;
}

/** Whether the job holds its load open no more: answered in the sas, or read as over by a dry run. */
export function jobIsOver(job: LoadJobRead): boolean {
  return (
    job.answered ||
    (job.peeked === true && (job.read.state === 'ended' || job.read.state === 'never-closed'))
  );
}

/** The records the jobs just read back put with their loads: none of a job only peeked at. */
export function recordsJoined(jobs: readonly LoadJobRead[]): number {
  return jobs.reduce(
    (sum, job) => sum + (job.answered && job.read.state === 'ended' ? job.read.created.length : 0),
    0,
  );
}

/**
 * Each job whose records are now named with its load, in words: what a
 * removal or a reload confirmed before it was read would take besides.
 */
export function joinedWords(jobs: readonly LoadJobRead[]): string {
  return jobs
    .flatMap((job) =>
      job.answered && job.read.state === 'ended' && job.read.created.length > 0
        ? [
            `Bulk API job ${job.job} ended in the org: the ${job.read.created.length} ` +
              `${job.objectApiName} record(s) it created are now named with ` +
              (job.loadedAt !== undefined
                ? `the load of ${job.loadedAt}`
                : `the load begun at ${job.startedAt}`),
          ]
        : [],
    )
    .join('; ');
}

/**
 * What a removal answers for the jobs of a load it has nothing else to take
 * of, once they are read back: the records one created, now named with the
 * load and to be confirmed, or that one has not ended. Undefined when no job
 * changes what the removal says of the load.
 */
function removalRefusedForJobs(
  jobs: readonly LoadJobRead[],
): { message: string; code: string } | undefined {
  if (recordsJoined(jobs) > 0) return { message: jobEndedWords(jobs), code: LOAD_JOB_ENDED };
  return refusedWhileItsJobRuns(
    jobs,
    new Map(jobs.map(({ job, read }) => [job, read.state])),
    'load',
  );
}

/**
 * `refused`, of a load with nothing left to remove, once its Bulk API jobs no
 * answer came for are read back: taken back while one ran, a load was said
 * removed already whatever that job had written since. An org the guard
 * refuses the delete of (`guarded`) is not read, nor one of a load refused
 * for anything else.
 */
export async function refusedForItsJobs<Load extends { orgId: string }>(
  refused: { message: string; code: string } | undefined,
  load: Load | undefined,
  org: {
    guarded: (orgId: string) => boolean;
    read: (load: Load) => Promise<readonly LoadJobRead[]>;
  },
): Promise<{ message: string; code: string } | undefined> {
  const nothingLeft = refused?.code === 'ALREADY_REMOVED' || refused?.code === 'NOTHING_TO_REMOVE';
  if (!load || !nothingLeft || org.guarded(load.orgId)) return refused;
  return removalRefusedForJobs(await org.read(load).catch(() => [])) ?? refused;
}

/** Why a removal confirmed before the jobs were read deletes nothing: it would take more than was confirmed. */
export function jobEndedWords(jobs: readonly LoadJobRead[]): string {
  return `${joinedWords(jobs)}, and nothing was deleted: check what a removal deletes now, then confirm it again.`;
}
