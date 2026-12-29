/**
 * The calls a run's writer sends, noted while they are out (`CallsOut`): what
 * a Sync run, a Real-Time session and a Seed run tell of each call as it goes
 * and as it answers is told the notes as well.
 *
 * Noted once the run's own file has the line of the call, which the writer
 * waits for before it goes: a call whose line the disk refused is never sent,
 * and nothing waits for it.
 */

import type { BulkOperation } from '../../core/engine/BulkApiExecutor.js';
import type { CallLine } from '../../core/engine/callLines.js';
import type { SeedInsertCalls } from '../seed/seedInsert.js';
import type { WriterCalls } from './BulkDataWriter.js';
import type { CallDoing, CallsOut } from './callsOut.js';

/** What a call of `operation` does to the records of the org: an upsert writes over them, or makes them. */
function doingOf(operation: BulkOperation): CallDoing {
  return operation === 'insert' || operation === 'delete' ? operation : 'update';
}

/** `line`, and `then` once it is written: at once when there is none to wait for. */
function onceWritten(line: CallLine, then: () => void): CallLine {
  if (line !== undefined) return line.then(then);
  then();
  return undefined;
}

/** `calls`, each noted while it is out; `calls` as they are for a run that notes none. */
export function writerCallsNoted(calls: WriterCalls, callsOut: CallsOut | undefined): WriterCalls {
  if (!callsOut) return calls;
  return {
    ...calls,
    sending: (objectApiName, operation, rows, ids) =>
      onceWritten(calls.sending(objectApiName, operation, rows, ids), () =>
        callsOut.goes({ doing: doingOf(operation), objectApiName, rows }),
      ),
    opened: (objectApiName, operation, rows, jobId) =>
      onceWritten(calls.opened?.(objectApiName, operation, rows, jobId), () =>
        callsOut.opened(objectApiName, jobId),
      ),
    broken: (objectApiName, operation, rows) => {
      callsOut.broke(objectApiName);
      calls.broken?.(objectApiName, operation, rows);
    },
    unsent: (objectApiName, operation) => {
      callsOut.answered(objectApiName);
      calls.unsent?.(objectApiName, operation);
    },
    answered: (objectApiName, ...answer) => {
      callsOut.answered(objectApiName);
      calls.answered(objectApiName, ...answer);
    },
  };
}

/** The calls of a seed's own insert, noted the same way: a job is said again with its id once open. */
export function insertCallsNoted(
  calls: SeedInsertCalls,
  callsOut: CallsOut | undefined,
): SeedInsertCalls {
  if (!callsOut) return calls;
  return {
    ...calls,
    sending: (objectApiName, rows, call) =>
      onceWritten(calls.sending(objectApiName, rows, call), () => {
        if (call?.job !== undefined) callsOut.opened(objectApiName, call.job);
        else callsOut.goes({ doing: 'insert', objectApiName, rows });
      }),
    broken: (objectApiName, rows) => {
      callsOut.broke(objectApiName);
      calls.broken?.(objectApiName, rows);
    },
    answered: (objectApiName, ids) => {
      callsOut.answered(objectApiName);
      calls.answered(objectApiName, ids);
    },
  };
}
