/**
 * Adapter from the existing `BulkDataWriter` (modules/sync — streaming,
 * Bulk API 2.0 and REST batch paths with retry) to the narrow
 * {@link FrozenDmlWriter} interface consumed by the frozen-dataset loader.
 *
 * The writer is already bound to a connection (hence an org), so the
 * `orgId` parameter of the interface is accepted for signature uniformity
 * and ignored.
 */

import type { BulkDataWriter, WriterCalls } from '../sync/BulkDataWriter.js';
import { answeredInOrder } from '../sync/callPlaces.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { WriteCancelledError } from '../sync/WriteCancelledError.js';
import type { FrozenDmlWriter } from './loadTypes.js';

/** Default REST batch size delegated to the writer. */
export const DEFAULT_FROZEN_LOAD_BATCH_SIZE = 200;

/**
 * Adapt a {@link BulkDataWriter} to the frozen-load DML interface.
 *
 * @param unkept - Told of the calls of an insert given no hook of its own,
 *   which the load's journal does not keep.
 */
export function createBulkDmlWriter(
  writer: BulkDataWriter,
  batchSize: number = DEFAULT_FROZEN_LOAD_BATCH_SIZE,
  unkept?: WriterCalls,
): FrozenDmlWriter {
  return {
    insert: (_orgId, objectApiName, records, onAnswered, onSending, onUnanswered) =>
      writtenBeforeTheCancel(
        writer.insert(
          objectApiName,
          records,
          batchSize,
          callsOf(onAnswered, onSending, onUnanswered) ?? unkept,
        ),
      ),
    update: (_orgId, objectApiName, records, condition, calls) =>
      writtenBeforeTheCancel(
        condition || calls
          ? writer.update(objectApiName, records, batchSize, {
              ...(condition ? { condition } : {}),
              ...(calls ? { calls } : {}),
            })
          : writer.update(objectApiName, records, batchSize),
      ),
    delete: (_orgId, objectApiName, recordIds) =>
      writtenBeforeTheCancel(writer.delete(objectApiName, recordIds, batchSize)),
  };
}

/**
 * The calls of an insert told to the load as {@link answeredInOrder} tells
 * them, the hook told before each call goes handing back to the writer what it
 * hands back: the promise of the call's line in the load's journal
 * (`journalCallsOf`), which the writer waits on before the call goes. Dropped
 * here, the call went while its line was still on its way to the disk, and a
 * load killed then left a call no journal named. The id of a Bulk API job, and
 * a REST call that broke once it was out, go to the load too: kept here, a job
 * was named by nothing once its load stopped, and a call that broke read as
 * one that had created nothing. Undefined with no hook.
 */
function callsOf(
  onAnswered: Parameters<FrozenDmlWriter['insert']>[3],
  onSending: Parameters<FrozenDmlWriter['insert']>[4],
  onUnanswered: Parameters<FrozenDmlWriter['insert']>[5],
): WriterCalls | undefined {
  if (!onAnswered && !onSending && !onUnanswered) return undefined;
  const inOrder = answeredInOrder(onAnswered);
  return {
    ...inOrder,
    sending: (objectName, operation, rows, ids, again, sent) => {
      inOrder.sending(objectName, operation, rows, ids, again, sent);
      return onSending?.(rows, sent);
    },
    ...(onUnanswered
      ? {
          opened: (_objectName, _operation, rows, jobId) => onUnanswered.opened(rows, jobId),
          broken: (_objectName, _operation, rows) => onUnanswered.broken(rows),
        }
      : {}),
  };
}

/**
 * What a write answered, or what it wrote before the load's cancel stopped it:
 * nothing for a write the cancel came before, or an upload aborted while its
 * job was open, the outcomes of the batches sent for a REST write stopped
 * before one of them. The loader reads them record by record and stops at its
 * next check of the cancel, with its mapping kept; raised through it, the
 * cancel would end the load as a failure before that mapping was kept.
 */
async function writtenBeforeTheCancel(
  write: Promise<OperationOutcome[]>,
): Promise<OperationOutcome[]> {
  try {
    return await write;
  } catch (err: unknown) {
    if (err instanceof WriteCancelledError) return err.written;
    throw err;
  }
}
