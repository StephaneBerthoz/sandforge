/**
 * The writers of a Frozen load, a checkpoint's replay among them: the one
 * its cancel stops, and the one that gives back the statuses a reload's purge
 * set aside, whatever stopped the load.
 *
 * A trigger of the target that runs a query per record passes the 100 a
 * transaction allows on a call of 200, and the target rolls the whole call
 * back: a load into such an org wrote none of the records of the object, and
 * a reload's purge deleted none, where the same records go 50 at a time. Both
 * writers send such a call again smaller (`BulkDataWriterDeps.splitOnLimits`),
 * sharing one allowance of smaller calls and one size per object and
 * operation, as one run (`splitting`): the gate of the load bounds them by
 * what the target's daily API requests leave past it (`limitBy`), and its
 * report says what they cost (`smallerCallsPart`).
 *
 * What a reload's purge deletes, and the second task of an email tied late,
 * is read again right before each delete: a record someone else changed since
 * the load began stays (`core/removal/unlessChanged.ts`).
 *
 * Their updates and deletes are noted while they are out, as the load's
 * inserts are from its journal: killed during one, a rewind of the org waits
 * for it.
 */

import { randomUUID } from 'node:crypto';
import type { Connection } from 'jsforce';
import type { FrozenLoadReportInfo, FrozenSmallerCalls } from '@sandforge/shared';
import { limitSplitting } from '../../core/common/governorLimit.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import type { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import type { RetryConfig } from '../../core/engine/RetryStrategy.js';
import { lookOver, type LookBefore } from '../../core/removal/unlessChanged.js';
import { removalOrg } from '../forge/ForgeRunRemoval.js';
import { datesIn, type MovedDates } from '../forge/movedDates.js';
import { BulkDataWriter, type WriterCalls } from '../sync/BulkDataWriter.js';
import { CallsOut } from '../sync/callsOut.js';
import { changesNoted, everyCallNoted } from '../sync/writerCallsOut.js';

/** What the writers of a load are built over. */
export interface LoadWritersDeps {
  connection: Connection;
  /** The org the connection is to: the dates the load moves on the records of other runs there are kept. */
  orgId: string;
  /** The rows past which a write goes as a Bulk API job. */
  threshold: number;
  bulkManager: BulkApiManager;
  retryConfig: Partial<RetryConfig>;
  /** The load's cancel: it stops the load's writer, never the one that gives statuses back. */
  signal: AbortSignal;
  log: (message: string) => void;
}

/** The writers of a load, and what the smaller calls of both cost. */
export interface LoadWriters {
  /** The load's writer: its inserts, its updates and the purge's deletes, stopped by its cancel. */
  writer: BulkDataWriter;
  /** The writer that gives back the statuses a reload's purge set aside: no cancel stops it. */
  restoring: BulkDataWriter;
  /** Told of an insert the load's journal keeps no call of: the task of an email tied after the others. */
  unkept: WriterCalls;
  /** What both look at the records they delete by, which a purge tells what it has yet to delete. */
  look: LookBefore;
  /** The dates both move, which a reload's sweeps read and count with them. */
  dates: MovedDates;
  /**
   * Grants both no more smaller calls together than the load's gate allows,
   * from the daily API requests it read the target has left past what it
   * priced the load at (`splitAllowanceAnswerOf`); a gate that could not
   * read them changes nothing.
   */
  limitBy(check: { readonly estimate: number; readonly remaining?: number }): void;
  /** What a limit of the target's automation cost the load, for its report: nothing when none refused a call. */
  smallerCallsPart(): Pick<FrozenLoadReportInfo, 'smallerCalls'>;
}

/**
 * What a limit of the target's automation cost the writes of `writer` and of
 * every writer sharing its splitting, per object and kind of write, in the
 * order the first call of each was refused. A load sends no upsert: one would
 * be said with the inserts.
 */
export function smallerCallsOf(
  writer: Pick<BulkDataWriter, 'limitReports' | 'limitCost'>,
): FrozenSmallerCalls[] {
  return writer.limitReports().map(({ objectApiName, op, notes }) => {
    const cost = writer.limitCost(objectApiName, op);
    return {
      objectApiName,
      write: op === 'upsert' ? 'insert' : op,
      notes,
      ...(cost ? { cost } : {}),
    };
  });
}

/** The writers of a load over `deps`. */
export function loadWriters(deps: LoadWritersDeps): LoadWriters {
  const splitting = limitSplitting();
  const dates = datesIn(deps.orgId);
  const org = removalOrg(deps.connection, 'frozen:load');
  const look = lookOver(deps.connection);
  const callsOut = (): CallsOut =>
    new CallsOut({ orgId: deps.orgId, runId: randomUUID(), by: 'load' });
  const writerStoppedBy = (signal: AbortSignal | undefined): BulkDataWriter =>
    dates.writing(
      org,
      new BulkDataWriter({
        connection: deps.connection,
        bulkExecutor: new BulkApiExecutor(deps.threshold),
        bulkManager: deps.bulkManager,
        retryConfig: deps.retryConfig,
        ...(signal ? { signal } : {}),
        onProgress: () => undefined,
        log: deps.log,
        splitOnLimits: true,
        splitting,
        calls: changesNoted(callsOut()),
        look,
      }),
    );
  const writer = writerStoppedBy(deps.signal);
  return {
    writer,
    restoring: writerStoppedBy(undefined),
    unkept: everyCallNoted(callsOut()),
    look,
    dates,
    // One allowance for both: limiting the one limits the other.
    limitBy: (check) => writer.limitSmallerCallsBy(check),
    smallerCallsPart: () => {
      const smallerCalls = smallerCallsOf(writer);
      return smallerCalls.length > 0 ? { smallerCalls } : {};
    },
  };
}
