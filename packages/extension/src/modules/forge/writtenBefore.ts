/**
 * Which of the rows a retry reads again the run it retries wrote already.
 */

import { isDirectRelation } from '../../core/common/directRelations.js';

/** The rows the run a retry follows wrote, by their source ids. */
interface WrittenBefore {
  readonly writtenBefore: { has(sourceId: string): boolean };
}

/** Whether a row read is one the run this one retries wrote: it is in the target already. */
export function wasWrittenBefore(
  config: WrittenBefore,
  row: Readonly<Record<string, unknown>>,
): boolean {
  const id = row['Id'];
  return typeof id === 'string' && config.writtenBefore.has(id);
}

/**
 * Whether nothing of a row is left to a retry. The relation of a contact with
 * its own account is linked again all the same, for what the target refused
 * to give it.
 */
export function isDoneBefore(
  config: WrittenBefore,
  row: Readonly<Record<string, unknown>>,
): boolean {
  return wasWrittenBefore(config, row) && !isDirectRelation(row);
}
