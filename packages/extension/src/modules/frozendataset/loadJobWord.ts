/**
 * Settling a Bulk API job of a Frozen load no answer came for at the person's
 * word, from the panel: one the org can no longer be asked about, past the
 * seven days it keeps a job, or that an error keeps from being read. Every
 * load of the same data stayed refused for such a job, and the command line
 * alone took the word (`sandforge frozen remove … --accept-unread-job`), with a
 * configuration file to export first.
 *
 * Read back first, as the command line reads it: one the org answers for is
 * read, not accepted, what it created named with its load, which a removal
 * then takes. Refused before the time the job is priced to end, on the org's
 * clock: read once in error a few seconds after it went, it may still be
 * queued. Nothing of the org is deleted.
 */

import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { readClock } from '../sync/clockReadings.js';
import { jobPricedEnd } from '../sync/jobPricedEnd.js';
import { jobIsOver, readLoadJobs } from './loadJobs.js';
import type { LoadCallSettled } from './loadCallSettle.js';
import type { SasReferenceIdMappingStore, StoppedCall } from './SasReferenceIdMappingStore.js';

/** What {@link settleLoadJobAtWord} did: `joined`, the records of a job that ended, named with its load now. */
export type LoadJobWordGiven = LoadCallSettled & { joined?: number };

/**
 * Settle the job at the person's word, or say why it stays named, for the
 * page to word (`why`).
 *
 * @param stopped - The job, as its load names it open.
 * @param serverTime - The org's clock now.
 */
export async function settleLoadJobAtWord(input: {
  store: Pick<SasReferenceIdMappingStore, 'answerJob' | 'settleCall'>;
  stopped: StoppedCall;
  conn: IngestJobReading;
  serverTime: () => Promise<string>;
  now?: () => Date;
}): Promise<LoadJobWordGiven> {
  const { store, stopped } = input;
  const now = input.now ?? (() => new Date());
  const { call } = stopped;
  const named = `Bulk API job ${call.job ?? ''} of ${call.rows} ${call.objectApiName} row(s)`;
  const stays = (why: LoadCallSettled['why'], words: string): LoadJobWordGiven => ({
    settled: false,
    line: `${named} stays named: ${words}`,
    ...(why ? { why } : {}),
  });
  const [job] = await readLoadJobs(store, [stopped], input.conn, { now });
  if (!job) return stays({ code: 'job' }, 'it is no Bulk API job');
  const { read } = job;
  if (jobIsOver(job)) {
    const joined = read.state === 'ended' ? read.created.length : 0;
    return {
      settled: true,
      joined,
      line: `${named} has ended: the ${joined} record(s) it created are now named with its load`,
    };
  }
  if (read.state === 'running') {
    return stays({ code: 'jobRunning' }, 'the org is still running it, or holds it open');
  }
  if (read.state !== 'unread') {
    return stays({ code: 'fileRefused' }, 'it has ended, and the sas could not take its answer');
  }
  const clock = await readClock(input.serverTime, 'Frozen load job', () => now().getTime());
  const ends = clock ? jobPricedEnd(call, clock.ahead) : Number.NaN;
  // A line that names no date it went has no priced end: never past it, said so.
  if (!clock || !Number.isFinite(ends)) {
    return stays(
      { code: 'jobEarly', said: read.reason },
      `the org could not be asked about it (${read.reason}), nor for its clock, and whether it ` +
        'is past the time it is priced to end cannot be told',
    );
  }
  if (now().getTime() + clock.ahead < ends) {
    const retryAt = new Date(ends).toISOString();
    return {
      ...stays(
        { code: 'jobEarly', retryAt, said: read.reason },
        `the org could not be asked about it (${read.reason}), and it is priced to have ended by ` +
          `${retryAt}, the org's clock: give the word from then`,
      ),
      retryAt,
    };
  }
  const settledAt = now().toISOString();
  if (!(await store.settleCall(call, stopped.loadedAt, 'accepted', settledAt))) {
    return stays({ code: 'fileRefused' }, 'the sas could not take its mark');
  }
  return {
    settled: true,
    line:
      `${named} is settled as you accepted: the org could not be asked about it ` +
      `(${read.reason}), and what it wrote stays in the org, in no file`,
  };
}
