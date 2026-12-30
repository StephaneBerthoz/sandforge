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
 * matched to (`UnmatchedWrites`). An update of records the run created, the
 * statuses it gives back, is kept while it is out (`SeedRunRecorder.updating`);
 * any other update and a delete create nothing of the run's, and are not kept:
 * the records an upsert or an update wrote over were the target's before.
 */

import type { PrintedRow } from '../../core/common/rowPrints.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import type { BulkOperation } from '../../core/engine/BulkApiExecutor.js';
import { createdIds, type WriterCalls } from '../sync/BulkDataWriter.js';
import { sentWhileKept } from '../forge/updatesSent.js';
import { sendNoted } from '../sync/callsOut.js';
import { insertCallsNoted, writerCallsNoted } from '../sync/writerCallsOut.js';
import type { SeedRunRecorder, SeedUpdateKept } from './SeedRunCreations.js';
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
  recorder: Pick<SeedRunRecorder, 'sending' | 'answered' | 'broken' | 'updating' | 'callsOut'>,
  onCreated?: (count: number) => void,
): WriterCalls {
  /** Per object, the rows of the update about to go, then what is kept of it while it is out. */
  const toUpdate = new Map<string, ReadonlyArray<Record<string, unknown>>>();
  const updating = new Map<string, SeedUpdateKept>();
  const calls: WriterCalls = {
    before: async (objectName, operation, rows) => {
      if (operation === 'update') toUpdate.set(objectName, rows);
      return undefined;
    },
    // Each line handed back to the writer, which sends the call once it is written.
    sending: (objectName, operation, rows, _ids, _again, sent) => {
      if (creates(operation)) {
        return recorder.sending(objectName, rows, {
          ...(operation === 'upsert' ? { upsert: true } : {}),
          ...(sent ? { sent } : {}),
        });
      }
      const records = toUpdate.get(objectName);
      if (!records) {
        updating.get(objectName)?.again();
        return undefined;
      }
      toUpdate.delete(objectName);
      const kept = recorder.updating?.(objectName, records);
      if (kept) updating.set(objectName, kept);
      return kept?.line;
    },
    opened: (objectName, operation, rows, jobId) =>
      creates(operation)
        ? recorder.sending(objectName, rows, {
            job: jobId,
            ...(operation === 'upsert' ? { upsert: true } : {}),
          })
        : updating.get(objectName)?.opened(jobId),
    broken: (objectName, operation, rows) => {
      if (creates(operation)) recorder.broken?.(objectName, rows);
      // Its answer never came back: it stays out in the file.
      else updating.delete(objectName);
    },
    unsent: (objectName, operation) => {
      if (creates(operation)) return;
      updating.get(objectName)?.answered();
      updating.delete(objectName);
    },
    answered: (objectName, operation, outcomes, _at, unmatched) => {
      if (!creates(operation)) {
        updating.get(objectName)?.answered();
        updating.delete(objectName);
        return;
      }
      const created = [...createdIds(operation, outcomes), ...(unmatched?.created ?? [])];
      recorder.answered(objectName, created);
      onCreated?.(created.length);
    },
  };
  return writerCallsNoted(calls, recorder.callsOut);
}

/**
 * Send what writes `records`, those of them the run created kept in its file
 * while it is out: an update of them, or a call the org dates them anew for,
 * `records` then saying what they hold as it goes.
 */
export async function whileInTheFile<Answer>(
  recorder: Pick<SeedRunRecorder, 'updating'> | undefined,
  objectApiName: string,
  records: ReadonlyArray<Readonly<Record<string, unknown>>>,
  send: () => Promise<Answer>,
): Promise<Answer> {
  const kept = recorder?.updating?.(objectApiName, records);
  if (!kept) return send();
  await kept.line;
  return sentWhileKept(kept, send);
}

/** Send an update of `records`, kept as {@link whileInTheFile} keeps it, and noted among the run's calls. */
export function updateKept<Answer>(
  recorder: Pick<SeedRunRecorder, 'updating' | 'callsOut'> | undefined,
  objectApiName: string,
  records: ReadonlyArray<Readonly<Record<string, unknown>>>,
  send: () => Promise<Answer>,
): Promise<Answer> {
  const call = { doing: 'update', objectApiName, rows: records.length } as const;
  return whileInTheFile(recorder, objectApiName, records, () =>
    sendNoted(recorder?.callsOut, call, send),
  );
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

/**
 * Send an insert of records that go with those of the run they are made under,
 * a case's link to its article: kept as the run's own inserts are while it is
 * out, and none of them named once it answers. Killed during it, the run's
 * removal names the call, and its sweep deletes what came of it.
 *
 * @param sent - The rows of the call, whose prints tell what came of it.
 */
export async function insertKept<Answer>(
  recorder: Parameters<typeof seedInsertCalls>[0] | undefined,
  objectApiName: string,
  sent: readonly PrintedRow[],
  send: () => Promise<Answer>,
): Promise<Answer> {
  const calls = recorder && seedInsertCalls(recorder);
  // Refused its line, the call is not sent, as no insert of the run is.
  await calls?.sending(objectApiName, sent.length, { sent });
  try {
    const answer = await send();
    calls?.answered(objectApiName, []);
    return answer;
  } catch (err: unknown) {
    if (whatTheWriteLeft(err) === 'may-have-written') calls?.broken?.(objectApiName, sent.length);
    else calls?.answered(objectApiName, []);
    throw err;
  }
}
