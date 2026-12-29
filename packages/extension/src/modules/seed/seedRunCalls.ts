/**
 * The calls a writer of the Seed page sends (`BulkDataWriter`), kept by the
 * run's recorder as they go: a CSV import and a clone from another org write
 * through it, and what they created is kept the way a seed's is
 * (`SeedRunCreations`), so that it can be taken back.
 *
 * Each insert or upsert call is kept before it goes, a Bulk API job again
 * with its id once the org has opened it, and what the call created once it
 * answers: every row an insert wrote, the rows of an upsert the org says it
 * created (`createdIds`), and what a Bulk API job created that no row was
 * matched to (`UnmatchedWrites`). An update or a delete creates nothing of the run's,
 * and is not kept: the records an upsert or an update wrote over were the
 * target's before.
 */

import type { BulkOperation } from '../../core/engine/BulkApiExecutor.js';
import { createdIds, type WriterCalls } from '../sync/BulkDataWriter.js';
import { insertCallsNoted, writerCallsNoted } from '../sync/writerCallsOut.js';
import type { SeedRunRecorder } from './SeedRunCreations.js';
import type { SeedInsertCalls } from './seedInsert.js';

/** Whether a call of `operation` can create a record of the run's. */
function creates(operation: BulkOperation): operation is 'insert' | 'upsert' {
  return operation === 'insert' || operation === 'upsert';
}

/**
 * The writer's calls, kept by `recorder`.
 *
 * @param onCreated - Told how many records each call created: what the run
 *   created in all, which says whether it left anything to take back.
 */
export function seedWriterCalls(
  recorder: Pick<SeedRunRecorder, 'sending' | 'answered' | 'broken' | 'callsOut'>,
  onCreated?: (count: number) => void,
): WriterCalls {
  const calls: WriterCalls = {
    // Each line handed back to the writer, which sends the call once it is written.
    sending: (objectName, operation, rows, _ids, _again, sent) =>
      creates(operation)
        ? recorder.sending(objectName, rows, {
            ...(operation === 'upsert' ? { upsert: true } : {}),
            ...(sent ? { sent } : {}),
          })
        : undefined,
    opened: (objectName, operation, rows, jobId) =>
      creates(operation)
        ? recorder.sending(objectName, rows, {
            job: jobId,
            ...(operation === 'upsert' ? { upsert: true } : {}),
          })
        : undefined,
    broken: (objectName, operation, rows) => {
      if (creates(operation)) recorder.broken?.(objectName, rows);
    },
    answered: (objectName, operation, outcomes, _at, unmatched) => {
      if (!creates(operation)) return;
      const created = [...createdIds(operation, outcomes), ...(unmatched?.created ?? [])];
      recorder.answered(objectName, created);
      onCreated?.(created.length);
    },
  };
  return writerCallsNoted(calls, recorder.callsOut);
}

/**
 * The calls of a seed's own insert (`seedInsert`), kept by `recorder` as each
 * goes, answers, or breaks once out: the panel's run and the command line's.
 */
export function seedInsertCalls(
  recorder: Pick<SeedRunRecorder, 'sending' | 'answered' | 'broken' | 'callsOut'>,
): SeedInsertCalls {
  const calls: SeedInsertCalls = {
    sending: (objectApiName, rows, call) => recorder.sending(objectApiName, rows, call),
    answered: (objectApiName, ids) => recorder.answered(objectApiName, ids),
    broken: (objectApiName, rows) => recorder.broken?.(objectApiName, rows),
  };
  return insertCallsNoted(calls, recorder.callsOut);
}
