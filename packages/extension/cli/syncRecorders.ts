/**
 * The recorders of a `sandforge-sync` run: what it keeps in memory for its
 * summary, and what it writes to its file as it goes.
 */

import { bothLines, type CallLine } from '../src/core/engine/callLines.js';
import { ChangedAsItWrote } from '../src/core/engine/changedAsItWrote.js';
import type { WriterCalls } from '../src/modules/sync/BulkDataWriter.js';
import type { ForgeLastModified, SyncExecutionResult } from '@sandforge/shared';
import {
  OverwritesRead,
  pausesKept,
  type SyncCreationRecorder,
  type SyncRunKept,
  type SyncRunOverwritten,
} from '../src/modules/sync/SyncRunCreations.js';
import type { WentAlong } from '../src/modules/sync/broughtAlong.js';
import { WritingTimes, type WritingPause } from '../src/modules/sync/writingTimes.js';

/** What a run created, kept in memory as it writes it, for its summary. */
export function memoryCreations(runId: string): SyncCreationRecorder & {
  /** Per object in the order first written, each id once. */
  created(): Array<{ objectApiName: string; ids: string[] }>;
  /** When the run last wrote something it created. */
  lastWrittenAt(): string | undefined;
  /**
   * When the run first wrote to the target: its first call, one that creates
   * or an update, as the panel's file dates it (`SyncRunKept.firstWrittenAt`).
   */
  firstWrittenAt(): string | undefined;
  /**
   * When the run last wrote to the target, whatever it wrote: a call as it
   * went or as it answered, as the run's file dates it (`SyncRunKept.lastWriteAt`).
   */
  lastWriteAt(): string | undefined;
  /** When it was not writing since it last created something, as its file tells it (`SyncRunKept.pauses`). */
  pauses(): WritingPause[] | undefined;
  /** What it wrote over, per object, as the run's file reads it back (`SyncRunKept.overwritten`). */
  overwritten(): SyncRunOverwritten[];
  /** Of its records, those someone changed as it wrote (`SyncRunKept.changedAsItWrote`). */
  theirs(): Pick<SyncRunKept, 'changedAsItWrote'>;
  /**
   * What it deleted as the source had, per object in the order it first
   * deleted some, each record once, as the run's file reads it back
   * (`SyncRunKept.deleted`).
   */
  deletions(): Array<{ objectApiName: string; ids: string[] }>;
  /**
   * Of {@link deletions}, those Salesforce brings back no more, each once, as
   * the run's file reads them back (`SyncRunKept.notComingBack`).
   */
  broughtBackNoMore(): Array<{ objectApiName: string; ids: string[] }>;
  /** What the org deleted along with them, as the run's file reads it back (`SyncRunKept.wentAlong`). */
  wentAlongWith(): WentAlong[];
  /** The relations it kept what they hold of, as the run's file reads them back (`SyncRunKept.relationsKept`). */
  keptRelations(): SyncRunKept['relationsKept'];
  /** What it found changed before it wrote to it again, as the run's file reads it back (`SyncRunKept.changedBefore`). */
  foundChanged(): { changedBefore?: readonly ForgeLastModified[] };
  /**
   * How many of its calls the org answered, or broke once they were out: a
   * call that may have written, whatever its answer said.
   */
  callsSettled(): number;
  /** How many of its calls broke once they were out: the org may hold their records. */
  callsBroken(): number;
} {
  const byObject = new Map<string, string[]>();
  const overwrites = new OverwritesRead();
  const theirs = ChangedAsItWrote.heard();
  /** What it deleted, per object, by the first fifteen characters of each id. */
  const deletedByObject = new Map<string, Map<string, string>>();
  /** Of those, the ones Salesforce brings back no more, kept the same way. */
  const lostByObject = new Map<string, Map<string, string>>();
  const wentAlong = new Map<string, WentAlong['rows']>();
  let keptRelations: SyncRunKept['relationsKept'];
  const changedBefore: ForgeLastModified[] = [];
  /** Keep `ids` in `among`, each once. */
  const keepOnce = (
    among: Map<string, Map<string, string>>,
    objectApiName: string,
    ids: readonly string[],
  ): void => {
    const ofObject = among.get(objectApiName) ?? new Map<string, string>();
    for (const id of ids) if (!ofObject.has(id.slice(0, 15))) ofObject.set(id.slice(0, 15), id);
    among.set(objectApiName, ofObject);
  };
  const read = (among: Map<string, Map<string, string>>) =>
    [...among].map(([objectApiName, ids]) => ({ objectApiName, ids: [...ids.values()] }));
  /** The ids kept so far, by their first fifteen characters, as a run's file reads them back. */
  const seen = new Set<string>();
  let last: string | undefined;
  let first: string | undefined;
  let lastWrite: string | undefined;
  const times = new WritingTimes();
  let settled = 0;
  let broke = 0;
  /** Per object, how many records its calls created that no row was matched to. */
  const createdOfNoRow = new Map<string, number>();
  /** Keep `ids` among what it created, each once; answers how many it did not name yet. */
  const name = (objectApiName: string, ids: readonly string[]): number => {
    // Each id once, as the panel's file reads a run back (`readRunFile`):
    // an id noted twice went into the summary twice, and its removal
    // counted the second as already gone.
    const fresh = ids.filter((id) => {
      const key = id.slice(0, 15);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (fresh.length > 0) {
      byObject.set(objectApiName, [...(byObject.get(objectApiName) ?? []), ...fresh]);
    }
    return fresh.length;
  };
  /** A call goes or answers: the first dates the run's first write, each its last. */
  const calling = (rows: number, call?: string): void => {
    if (rows <= 0) return;
    const now = new Date().toISOString();
    first ??= now;
    lastWrite = now;
    if (call === undefined) times.wrote(now);
    else times.went(call, now);
  };
  /** The call `call` answered: the run's last write, and it was writing since it went. */
  const settling = (call: string): void => {
    lastWrite = new Date().toISOString();
    times.answered(call, lastWrite);
  };
  return {
    runId,
    sending: (objectApiName, rows) => calling(rows, objectApiName),
    writing: (objectApiName, rows, answered) => {
      if (!answered) calling(rows, `update ${objectApiName}`);
      else if (rows > 0) settling(`update ${objectApiName}`);
    },
    // An answer dates the run's last write, an upsert that matched every row
    // included, however few it created. The records of its rows are noted once
    // the write returned; those no row was matched to are named here alone.
    answered: (objectApiName, _ids, ofNoRow = []) => {
      settled++;
      settling(objectApiName);
      const named = name(objectApiName, ofNoRow);
      if (named === 0) return;
      createdOfNoRow.set(objectApiName, (createdOfNoRow.get(objectApiName) ?? 0) + named);
      last = lastWrite;
      first ??= last;
    },
    // A call that broke once out may have written: kept as one the org answered.
    broken: () => {
      settled++;
      broke++;
    },
    // So is a delete, of which nothing else here says it went when the org
    // deleted none of its records. It went as a write that creates nothing.
    deleteAnswered: (objectApiName) => {
      settled++;
      settling(`update ${objectApiName}`);
    },
    deleteBroke: () => {
      settled++;
      broke++;
    },
    note: (objectApiName, ids) => {
      if (ids.length === 0) return;
      name(objectApiName, ids);
      last = new Date().toISOString();
      first ??= last;
      lastWrite = last;
      times.wrote(last);
    },
    // Records it created, written again once the records their lookups name
    // were: when it last wrote, which its removal reads the org's dates against.
    touched: (_objectApiName, rows) => {
      if (rows <= 0) return;
      last = new Date().toISOString();
      lastWrite = last;
      times.wrote(last);
    },
    // What a call writes over, named before it goes and answered after it:
    // writes of the run, dated as the run's file dates them.
    overwriting: (objectApiName, backup, ids) => {
      if (ids.length === 0) return;
      overwrites.candidates(objectApiName, backup, ids);
      calling(ids.length);
    },
    overwrote: (objectApiName, notWritten) => {
      overwrites.answer(objectApiName, notWritten);
      lastWrite = new Date().toISOString();
      times.wrote(lastWrite);
    },
    overwriteBroke: (objectApiName) => {
      overwrites.broke(objectApiName);
      lastWrite = new Date().toISOString();
    },
    // What a delta run deleted as the source had: the summary carried a bare
    // count, and a removal from the summary alone never brought them back.
    // A write of the run, dated as the run's file dates it.
    deleted: (objectApiName, ids) => {
      if (ids.length === 0) return;
      keepOnce(deletedByObject, objectApiName, ids);
      calling(ids.length);
    },
    notComingBack: (objectApiName, ids) => {
      if (ids.length > 0) keepOnce(lostByObject, objectApiName, ids);
    },
    wentAlong: (objectApiName, rows) => {
      if (rows.length > 0) {
        wentAlong.set(objectApiName, [...(wentAlong.get(objectApiName) ?? []), ...rows]);
      }
    },
    relationsKept: (backup, ids) => {
      if (ids.length === 0) return;
      keptRelations = { backup, ids: [...new Set([...(keptRelations?.ids ?? []), ...ids])] };
    },
    changedBefore: (found) => {
      changedBefore.push(found);
    },
    foundChanged: () => (changedBefore.length > 0 ? { changedBefore } : {}),
    overwrittenCount: () => overwrites.count,
    createdOfNoRow: () => createdOfNoRow,
    flush: async () => undefined,
    created: () => [...byObject].map(([objectApiName, ids]) => ({ objectApiName, ids: [...ids] })),
    lastWrittenAt: () => last,
    firstWrittenAt: () => first,
    lastWriteAt: () => lastWrite,
    pauses: () => pausesKept(times, { lastWrittenAt: last, lastWriteAt: lastWrite }),
    overwritten: () => overwrites.read(),
    changedAsItWrote: theirs.tell,
    theirs: () => theirs.kept,
    deletions: () => read(deletedByObject),
    broughtBackNoMore: () => read(lostByObject),
    wentAlongWith: () =>
      [...wentAlong].map(([objectApiName, rows]) => ({ objectApiName, rows: [...rows] })),
    keptRelations: () => keptRelations,
    callsSettled: () => settled,
    callsBroken: () => broke,
  };
}

/**
 * Each line of a run told to both its recorders: the summary's, in memory,
 * and the run's file, written as it goes, which a run killed, stopped by a
 * Ctrl-C or ended by an error leaves behind. The command kept them in memory
 * alone, printed once the run returned: one that did not return left no
 * trace of what it created, and the Bulk API job it had under way ran on to
 * its end in the target. What each hands back of a call's line, the call
 * waits for: see `SyncCreationRecorder.sending`.
 */
export function bothRecorders(
  summary: SyncCreationRecorder,
  file: SyncCreationRecorder | undefined,
): SyncCreationRecorder {
  if (!file) return summary;
  return {
    runId: summary.runId,
    ...(file.callsOut ? { callsOut: file.callsOut } : {}),
    note: (objectApiName, ids, at) => {
      summary.note(objectApiName, ids, at);
      file.note(objectApiName, ids, at);
    },
    // The summary keeps no call's ids: it is noted what the write created.
    noteUnanswered: (objectApiName, ids) => {
      summary.note(objectApiName, ids);
      if (file.noteUnanswered) file.noteUnanswered(objectApiName, ids);
      else file.note(objectApiName, ids);
    },
    // The call goes once both have its line: the summary's at once, the file's once on the disk.
    sending: (objectApiName, rows, call) =>
      bothLines(
        summary.sending?.(objectApiName, rows, call),
        file.sending?.(objectApiName, rows, call),
      ),
    answered: (objectApiName, ids, ofNoRow) => {
      summary.answered?.(objectApiName, ids, ofNoRow);
      file.answered?.(objectApiName, ids, ofNoRow);
    },
    // A call that broke once out: the summary counts it as a call that may have written.
    broken: (objectApiName, rows) => {
      summary.broken?.(objectApiName, rows);
      file.broken?.(objectApiName, rows);
    },
    writing: (objectApiName, rows, answered) =>
      bothLines(
        summary.writing?.(objectApiName, rows, answered),
        file.writing?.(objectApiName, rows, answered),
      ),
    touched: (objectApiName, rows) => {
      summary.touched?.(objectApiName, rows);
      file.touched?.(objectApiName, rows);
    },
    overwriting: (objectApiName, backup, ids, held, again) => {
      summary.overwriting?.(objectApiName, backup, ids);
      file.overwriting?.(objectApiName, backup, ids, held, again);
    },
    // Of the records it writes again, those someone changed meanwhile: --remove keeps them.
    changedBefore: (found) => {
      summary.changedBefore?.(found);
      file.changedBefore?.(found);
    },
    // The job an update or an upsert is, named in the run's file before the job is closed.
    overwriteOpened: (objectApiName, job) => file.overwriteOpened?.(objectApiName, job),
    overwrote: (objectApiName, notWritten) => {
      summary.overwrote?.(objectApiName, notWritten);
      file.overwrote?.(objectApiName, notWritten);
    },
    // Its answer never came back: each record it names may be written over.
    overwriteBroke: (objectApiName) => {
      summary.overwriteBroke?.(objectApiName);
      file.overwriteBroke?.(objectApiName);
    },
    changedAsItWrote: (objectApiName, ids) => {
      summary.changedAsItWrote?.(objectApiName, ids);
      file.changedAsItWrote?.(objectApiName, ids);
    },
    // Each record a delete is sent, named in the run's file before the call
    // goes: the summary dates the call, and keeps the records once deleted.
    toDelete: (objectApiName, ids, held) => {
      file.toDelete?.(objectApiName, ids, held);
    },
    deleting: (objectApiName, ids) => {
      const named = file.deleting?.(objectApiName, ids);
      if (named !== undefined) summary.writing?.(objectApiName, ids.length);
      return named;
    },
    // The job a delete is, named in the run's file before the job is closed.
    deleteOpened: (objectApiName, job) => file.deleteOpened?.(objectApiName, job),
    deleteAnswered: (objectApiName, notDeleted) => {
      summary.deleteAnswered?.(objectApiName, notDeleted);
      file.deleteAnswered?.(objectApiName, notDeleted);
    },
    deleteBroke: (objectApiName, rows) => {
      summary.deleteBroke?.(objectApiName, rows);
      file.deleteBroke?.(objectApiName, rows);
    },
    // Kept in the run's file, which --remove brings them back from.
    deleted: (objectApiName, ids, held) => {
      summary.deleted?.(objectApiName, ids);
      file.deleted?.(objectApiName, ids, held);
    },
    // Of those, the ones --remove brings back no more: said apart from either.
    notComingBack: (objectApiName, ids) => {
      summary.notComingBack?.(objectApiName, ids);
      file.notComingBack?.(objectApiName, ids);
    },
    // What went along with them, which comes back with them.
    wentAlong: (objectApiName, rows) => {
      summary.wentAlong?.(objectApiName, rows);
      file.wentAlong?.(objectApiName, rows);
    },
    relationsKept: (backup, ids) => {
      summary.relationsKept?.(backup, ids);
      file.relationsKept?.(backup, ids);
    },
    // Which source record each record written came from: in the run's file,
    // which --verify reads them from.
    copies: (objectApiName, pairs) => {
      file.copies?.(objectApiName, pairs);
    },
    // The encrypted fields it wrote whose values from before were read masked:
    // in the run's file, which --remove says it does not give back.
    unkept: (objectApiName, fields) => {
      file.unkept?.(objectApiName, fields);
    },
    // The fields it wrote otherwise than it read them: in the run's file,
    // which --verify leaves them out of the comparison from.
    notAsRead: (objectApiName, fields) => {
      file.notAsRead?.(objectApiName, fields);
    },
    // The checkpoint taken first: named in the run's file, once it begins.
    checkpoint: (taken) => {
      summary.checkpoint?.(taken);
      file.checkpoint?.(taken);
    },
    overwrittenCount: () => summary.overwrittenCount?.() ?? file.overwrittenCount?.() ?? 0,
    createdOfNoRow: () => summary.createdOfNoRow?.() ?? file.createdOfNoRow?.() ?? new Map(),
    unreadJobs: () => file.unreadJobs?.() ?? [],
    flush: async () => (await summary.flush()) ?? (await file.flush()),
  };
}

/**
 * The calls a writer awaits the lines of (`WriterCalls.sending`, `opened`),
 * each refusal noted as it comes: what stopped a run before a call
 * (`runFileStopOf`). The line an update or a delete is given once it answered
 * (`syncWriterCalls`) is waited on by no call: refused, it stopped none, and
 * a run that went to its end read as one its file stopped.
 */
export function watchingCalls(calls: WriterCalls): WriterCalls & {
  /** Whether the line of a call was refused, the call not sent. */
  callRefused(): boolean;
} {
  let refused = false;
  /** `line`, its refusal noted as it comes. */
  const watched = (line: CallLine): CallLine => {
    line?.then(undefined, () => {
      refused = true;
    });
    return line;
  };
  return {
    ...calls,
    sending: (...call) => watched(calls.sending(...call)),
    ...(calls.opened
      ? {
          opened: (objectName, operation, rows, jobId) =>
            watched(calls.opened?.(objectName, operation, rows, jobId)),
        }
      : {}),
    callRefused: () => refused,
  };
}

/**
 * What a Sync run wrote, as it returned, for the stop its file caused
 * (`runFileStopOf`): whether it sent nothing that could have written — no
 * call answered, none that broke once out, no record written or refused, none
 * created, deleted or written over —, and whether it may have written: a
 * record written, created, deleted or written over, or a call that broke
 * once out.
 */
export function syncWrites(
  result: Pick<SyncExecutionResult, 'totalSuccess' | 'totalFailed'>,
  kept: Pick<
    ReturnType<typeof memoryCreations>,
    'callsSettled' | 'callsBroken' | 'created' | 'deletions' | 'overwritten'
  >,
): { sentNothing: boolean; mayHaveWritten: boolean } {
  const recorded =
    kept.created().length > 0 || kept.deletions().length > 0 || kept.overwritten().length > 0;
  return {
    sentNothing:
      kept.callsSettled() === 0 &&
      result.totalSuccess === 0 &&
      result.totalFailed === 0 &&
      !recorded,
    mayHaveWritten: result.totalSuccess > 0 || kept.callsBroken() > 0 || recorded,
  };
}
