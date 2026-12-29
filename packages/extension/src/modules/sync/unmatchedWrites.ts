/**
 * What a Bulk API job wrote that no row it was sent could be matched to.
 *
 * The org answers a job with the records it wrote in no order, and each is
 * matched to its row by the values it echoes. One it echoes otherwise is
 * matched to none: its row is answered without a result, and the record is in
 * the org all the same. Told to a run's journal with the rows alone, it was
 * named in the log and nowhere else, and the run's removal left it behind.
 */

import type { BulkOperation } from '../../core/engine/BulkApiExecutor.js';

/** See the module's comment. */
export interface UnmatchedWrites {
  /** The job that wrote them, by the id the org gave it, when it gave one. */
  job?: string;
  /** Every record of the job no row was matched to, by its id. */
  ids: readonly string[];
  /** Of those, the ones the job created. */
  created: readonly string[];
}

/**
 * What a job of `operation` wrote that no row was matched to; undefined when
 * every record it wrote has its row. An insert created them all. Of an upsert,
 * only those the org says it created: one it does not say is left out, never
 * guessed into what the run created, as `createdIds` does with a row's.
 */
export function unmatchedWritesOf(
  operation: BulkOperation,
  result: { unmatchedIds?: readonly string[]; unmatchedCreatedIds?: readonly string[] },
  job?: string,
): UnmatchedWrites | undefined {
  const ids = result.unmatchedIds ?? [];
  if (ids.length === 0) return undefined;
  const created =
    operation === 'insert' ? ids : operation === 'upsert' ? (result.unmatchedCreatedIds ?? []) : [];
  return { ...(job ? { job } : {}), ids, created };
}
