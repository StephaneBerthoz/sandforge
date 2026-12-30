/**
 * The rows of a snapshot as a rewind writes them back to the org: what it
 * gives back in place, and what it makes again.
 */

import type { BackupReader } from '../sync/SyncRunRestore.js';
import { rowToWriteBack } from './checkpointFields.js';
import type { OrgRow } from './compositeQueries.js';

/** A record by its first fifteen characters. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/**
 * A reader of a chunk of the snapshot, each row as a rewind writes it back:
 * its id and the fields of `fields` it holds, less what its kind of account
 * cannot hold — a person account's name, which the org computes, would be
 * sent, refused, and sent again without — and only the rows `rows` keeps.
 */
export function writtenBack(
  reader: BackupReader,
  objectApiName: string,
  fields: readonly string[],
  rows?: (row: OrgRow) => boolean,
  left?: ReadonlyMap<string, ReadonlySet<string>>,
): BackupReader {
  return {
    batches: async (operationId, object, size) => {
      const batches = await reader.batches(operationId, object, size);
      if (!batches) return null;
      return {
        async *[Symbol.asyncIterator]() {
          for await (const batch of batches) {
            const written = batch
              .filter((row) => rows?.(row) ?? true)
              .map((row) =>
                withoutLeft(
                  rowToWriteBack(objectApiName, row, fields),
                  typeof row.Id === 'string' ? left?.get(keyOf(row.Id)) : undefined,
                ),
              );
            if (written.length > 0) yield written;
          }
        },
      };
    },
  };
}

/**
 * `row` without the fields `left` names, in lower case: a record's lookups a
 * rewind of some objects leaves, as they name a record it leaves deleted.
 */
export function withoutLeft<T extends Record<string, unknown>>(
  row: T,
  left: ReadonlySet<string> | undefined,
): T {
  if (left === undefined) return row;
  for (const field of Object.keys(row)) {
    if (field !== 'Id' && left.has(field.toLowerCase())) delete row[field];
  }
  return row;
}
