/**
 * The updates a writer sends (`BulkDataWriter`), each kept by its run while it
 * is out: a seed that gives its records a status back, a load that fills in
 * the lookups they went in without. Kept as it goes and until it answers, the
 * update a run was killed during is told apart, by the run's removal, from a
 * change someone made (`updatesSent`).
 */

import type { CallLine } from '../../core/engine/callLines.js';
import { updateRowsOf, type UpdateKept } from '../forge/updatesSent.js';
import type { WriterCalls } from './BulkDataWriter.js';
import type { SyncRunCreations } from './SyncRunCreations.js';

/** An update kept in the run's file while it is out. */
export interface UpdateCallKept extends UpdateKept {
  /** Settled once the file has its lines, which the call waits for. */
  readonly line: CallLine;
  /** As `UpdateKept.opened`, settled once the file names the job. */
  opened(job: string): CallLine;
}

/**
 * Keep in a run's file, through its `recorder`, that an update of `records`,
 * all of them the run's own, is about to go. What was sent is said by no line
 * where the file takes none: the update goes all the same, and its records
 * read as changed.
 */
export function updateInRunFile(
  recorder: Pick<
    ReturnType<SyncRunCreations['recorder']>,
    'rewriting' | 'writing' | 'overwriteOpened' | 'overwrote'
  >,
  objectApiName: string,
  records: ReadonlyArray<Readonly<Record<string, unknown>>>,
): UpdateCallKept {
  const said = (line: CallLine): Promise<void> => Promise.resolve(line).catch(() => undefined);
  return {
    line: said(recorder.rewriting?.(objectApiName, updateRowsOf(records))),
    again: () => void said(recorder.writing?.(objectApiName, records.length)),
    opened: (job) => said(recorder.overwriteOpened?.(objectApiName, job)),
    answered: () => {
      void said(recorder.writing?.(objectApiName, records.length, true));
      recorder.overwrote?.(objectApiName, []);
    },
  };
}

/** Keeps that an update of `records` is about to go; nothing for one the run has none to keep of. */
export type KeepUpdate = (
  objectApiName: string,
  records: ReadonlyArray<Readonly<Record<string, unknown>>>,
) => UpdateCallKept | undefined;

/**
 * What a writer tells of its updates, each kept by `keep` from before it goes
 * until its answer; one whose answer never came stays kept. What it tells of
 * any other write is passed over.
 */
export function updateCallsKept(
  keep: KeepUpdate,
): Required<Pick<WriterCalls, 'before' | 'sending' | 'opened' | 'broken' | 'unsent' | 'answered'>> {
  /** Per object, the rows of the update about to go, then what is kept of it while it is out. */
  const toUpdate = new Map<string, ReadonlyArray<Record<string, unknown>>>();
  const updating = new Map<string, UpdateCallKept>();
  const answered = (objectName: string): void => {
    updating.get(objectName)?.answered();
    updating.delete(objectName);
  };
  return {
    before: async (objectName, operation, rows) => {
      if (operation === 'update') toUpdate.set(objectName, rows);
      return undefined;
    },
    sending: (objectName, operation) => {
      if (operation !== 'update') return undefined;
      const records = toUpdate.get(objectName);
      if (!records) {
        // The network broke it, and it goes once more.
        updating.get(objectName)?.again();
        return undefined;
      }
      toUpdate.delete(objectName);
      const kept = keep(objectName, records);
      if (kept) updating.set(objectName, kept);
      return kept?.line;
    },
    opened: (objectName, operation, _rows, jobId) =>
      operation === 'update' ? updating.get(objectName)?.opened(jobId) : undefined,
    broken: (objectName, operation) => {
      // Its answer never came back: it stays out in the file.
      if (operation === 'update') updating.delete(objectName);
    },
    unsent: (objectName, operation) => {
      if (operation === 'update') answered(objectName);
    },
    answered: (objectName, operation) => {
      if (operation === 'update') answered(objectName);
    },
  };
}
