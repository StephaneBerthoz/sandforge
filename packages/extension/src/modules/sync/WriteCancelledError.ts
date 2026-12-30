import type { SyncLookupsLeftOut, SyncWrittenWithoutFields } from '@sandforge/shared';
import type { OperationOutcome, PendingLookup } from './DataSync.js';

/**
 * A write the run's cancel stopped before it was done. Either a write the
 * cancel came before, which sent nothing, a Bulk API upload whose job was
 * aborted while it was still open, none of whose records was written, or a
 * write sent in REST batches, stopped before one of them. `written` holds the
 * outcomes of the records sent before the cancel, in input order: they are
 * the first `written.length` records, and the ones after them were never sent.
 *
 * Thrown rather than answered with those outcomes: an empty list read as an
 * object that had nothing to write, and a run cancelled on its last object
 * ended as a success. The run that catches it ends cancelled, and counts what
 * was written; one that does not fails, which is never a success either.
 *
 * `notes` are what the write says of the records it wrote, as a result's
 * notes are (`DataSync.write`): a record type set aside, a lookup dropped.
 * When a cancel carried the outcomes alone, the records it let into the org
 * went without a word of what they were written without. `lookupsLeftOut`
 * says the records it wrote without lookups they held, as a result does, and
 * `writtenWithoutFields` those written again without the fields the target
 * refused them on. `lookupsToSet` names, of the records it wrote, the
 * lookups each was to be given once the records they name were written —
 * at a row of the same write, or of an object a cycle writes after it —:
 * an insert's run keeps them owed with the pairs of those records
 * (`owedLookups`), or the next run left them unset for good. `notSent` counts
 * the records after them, once the write that was handed them all says it:
 * counted alone, those sent read as the whole object.
 *
 * It lives in a module of its own, importing nothing at run time, for the
 * reason `SyncRunFailure` does: the writer that throws it and the
 * orchestrators and handlers that catch it import each other's neighbours.
 */
export class WriteCancelledError extends Error {
  constructor(
    readonly objectApiName: string,
    readonly written: OperationOutcome[] = [],
    readonly notes: string[] = [],
    readonly lookupsLeftOut: SyncLookupsLeftOut[] = [],
    readonly writtenWithoutFields?: SyncWrittenWithoutFields,
    readonly lookupsToSet: PendingLookup[] = [],
    readonly notSent = 0,
  ) {
    super(
      written.length === 0
        ? `The write of ${objectApiName} was cancelled before any of its records was written.`
        : `The write of ${objectApiName} was cancelled after ${written.length} of its records were sent.`,
    );
    this.name = 'WriteCancelledError';
  }
}
